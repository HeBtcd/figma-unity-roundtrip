// Batch check against the installed adapter's resolver, CLI and browser builder.
// The recording port observes its writes without opening a live Figma file.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, realpathSync, writeFileSync, existsSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { RESTORE_BUNDLE_SCHEMA } from 'figma-adapter/restore';
import { resolveDesign } from 'figma-adapter/translator/resolve';
import { readPrefab, createPrefabResolver } from '../../shell/recipes/read-prefab.mjs';
import { translateUI } from '../../shell/recipes/ugui.mjs';
import { writeDesignResult } from '../../shell/recipes/write-design.mjs';
import { build } from './builder.mjs';

const { values: args } = parseArgs({ options: {
  source: { type: 'string' }, out: { type: 'string' }, viewport: { type: 'string' },
  'field-types': { type: 'string' }, 'report-unused': { type: 'boolean' }, adjust: { type: 'boolean' },
} });
const [x, y, extra] = (args.viewport ?? '').split('x').map(Number);
if (!args.source || !args.out || extra !== undefined || ![x, y].every(v => Number.isFinite(v) && v > 0))
  throw new Error('Expected --source <prefab-dir> --viewport <width>x<height> --out <new.json>');
if (existsSync(args.out)) throw new Error('Use a new report path');
const read = file => readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
const save = (file, data) => writeFileSync(file, JSON.stringify(data, null, 2) + '\n', { flag: 'wx' });
const viewport = { x, y };
const source = realpathSync(args.source);
const resolvePrefab = createPrefabResolver(source);
const fieldTypes = args['field-types'] ? JSON.parse(read(args['field-types'])) : undefined;
const cli = fileURLToPath(import.meta.resolve('figma-adapter/restore/cli'));
const files = readdirSync(source, { recursive: true }).filter(f => /\.prefab$/i.test(f)).sort();
const summary = { files: files.length, readFailed: 0, withUnused: 0, direct: 0, adjusted: 0,
  rejected: 0, mismatched: 0, matched: 0, resized: 0, wrapped: 0, nodes: 0, texts: 0, colors: 0, alignments: 0 };
const records = [];
const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-6, a + ' vs ' + b);
const horizontal = { 1: 'LEFT', 2: 'CENTER', 4: 'RIGHT', 8: 'JUSTIFIED' };
const vertical = { 256: 'TOP', 512: 'CENTER', 1024: 'BOTTOM' };

function compare(root, input, adjustments) {
  const seen = new Map();
  const changes = new Set(adjustments.map(a => a.kind + '/' + a.sourceId));
  for (const n of input.nodes) {
    const parent = seen.get(n.parent);
    const node = parent ? parent.node.children[n.order + Number(parent.wrap)] : root;
    const { RectTransform: r, TMP: t, Image: image } = n.parts;
    const { m_SizeDelta: d, m_AnchorMin: lo, m_AnchorMax: hi, m_AnchoredPosition: p, m_Pivot: v } = r;
    const extent = parent?.size ?? viewport;
    const size = { x: d.x + (hi.x - lo.x) * extent.x, y: d.y + (hi.y - lo.y) * extent.y };
    const min = t ? 1 : .01, wrap = !!t && r.m_Children.length > 0;
    if (wrap) assert.ok(changes.delete('wrap-text/' + n.id));
    if (size.x < min || size.y < min) assert.ok(changes.delete('minimum-size/' + n.id));
    assert.equal(node.name, n.attrs.name);
    assert.equal(node.visible, n.attrs.active);
    assert.equal(node.type, t && !wrap ? 'TEXT' : 'FRAME');
    assert.equal(node.children?.length ?? 0, r.m_Children.length + Number(wrap));
    // Independent edge formula. A resized parent must not alter its children's
    // source-space anchors or local positions in the static snapshot.
    close(node.x, lo.x * extent.x + p.x - v.x * d.x);
    close(node.y, (1 - hi.y) * extent.y - p.y - (1 - v.y) * d.y);
    close(node.size.x, Math.max(min, size.x));
    close(node.size.y, Math.max(min, size.y));
    const graphic = wrap ? node.children[0] : node;
    if (wrap) {
      assert.deepEqual(graphic.size, node.size);
      assert.deepEqual([graphic.x, graphic.y, graphic.visible], [0, 0, true]);
    }
    if (t) {
      assert.equal(graphic.characters, t.m_text);
      close(graphic.fontSize, t.m_fontSize);
      assert.equal(graphic.textAlignHorizontal, horizontal[t.m_HorizontalAlignment]);
      assert.equal(graphic.textAlignVertical, vertical[t.m_VerticalAlignment]);
      if (graphic.textAlignHorizontal || graphic.textAlignVertical) summary.alignments++;
      summary.texts++;
    }
    const color = t ? t.m_fontColor : image?.m_Color;
    if (color) {
      const [paint] = graphic.fills;
      assert.equal(paint.type, 'SOLID');
      for (const key of ['r', 'g', 'b']) close(paint.color[key], color[key]);
      close(paint.opacity * graphic.opacity, color.a ?? 1);
      assert.equal(paint.visible, ![0, false].includes((t ?? image).m_Enabled));
      summary.colors++;
    }
    summary.nodes++;
    seen.set(n.id, { node, size, wrap });
  }
  assert.equal(changes.size, 0);
}

async function verifyBatch(batch) {
  const base = realpathSync.native(tmpdir()), dir = mkdtempSync(join(base, 'fur-adapter-'));
  try {
    const jobs = new Map(), sources = [];
    for (const file of batch) {
      const rec = { file, unused: 0 }, path = join(source, file);
      records.push(rec);
      let input;
      try {
        input = readPrefab(read(path), {
          resolvePrefab, fieldTypes, assetName: basename(file, '.prefab'),
          onUnusedOverride: args['report-unused'] ? () => rec.unused++ : undefined,
        });
      } catch (error) {
        rec.readError = error.message;
        summary.readFailed++;
        continue;
      }
      if (rec.unused) summary.withUnused++;
      const { roots } = translateUI('unity-to-figma', input, { viewport, appearance: 'solid' });
      let result, options;
      try {
        result = writeDesignResult(roots);
        summary.direct++;
      } catch (error) {
        rec.strictError = error.message;
        if (!args.adjust) { summary.rejected++; continue; }
        options = { smallSize: 'minimum', textChildren: 'wrap' };
        try { result = writeDesignResult(roots, options); }
        catch (error) { rec.writeError = error.message; summary.rejected++; continue; }
        summary.adjusted++;
      }
      const { design, adjustments } = result;
      assert.equal('plan' in result, false);
      assert.deepEqual(result.validation, { sources: 1, roots: 1, dependencies: 0, images: 0 });
      assert.equal(JSON.stringify(result), JSON.stringify(writeDesignResult(roots, options)));
      rec.resized = adjustments.filter(a => a.kind === 'minimum-size').length;
      rec.wrapped = adjustments.filter(a => a.kind === 'wrap-text').length;
      summary.resized += rec.resized;
      summary.wrapped += rec.wrapped;
      const fileKey = 'source' + jobs.size;
      const designPath = fileKey + '.design.json';
      save(join(dir, designPath), design);
      const canonical = resolveDesign(JSON.parse(read(join(dir, designPath))));
      assert.deepEqual(canonical._resolve.unresolved, []);
      sources.push({ fileKey, name: design.name, designPath });
      jobs.set(fileKey, { rec, input, adjustments });
    }
    if (!jobs.size) return;
    save(join(dir, 'manifest.json'), { schema: RESTORE_BUNDLE_SCHEMA, sources });
    const output = join(dir, 'plan.json');
    const child = spawnSync(process.execPath, [cli, 'create-plan', dir, 'local-test', output], { encoding: 'utf8' });
    assert.equal(child.status, 0, child.stderr);
    const plan = JSON.parse(read(output));
    assert.equal(plan.summary.roots, jobs.size);
    const { nodes } = await build(plan);
    for (const [i, source] of plan.sources.entries()) {
      const { rec, input, adjustments } = jobs.get(source.fileKey);
      try {
        compare(nodes[i], input, adjustments);
        summary.matched++;
      } catch (error) {
        rec.difference = error.message;
        summary.mismatched++;
      }
    }
  } finally {
    if (dirname(realpathSync.native(dir)) !== base) throw new Error('Unexpected temporary path');
    await rm(dir, { recursive: true, force: true, maxRetries: 4 });
  }
}

for (let i = 0; i < files.length; i += 32) await verifyBatch(files.slice(i, i + 32));
save(args.out, { viewport, summary, records });
console.log(JSON.stringify(summary));
if (!summary.matched || summary.mismatched || summary.rejected) process.exitCode = 1;
