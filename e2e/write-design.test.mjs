import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRestorePlan, RESTORE_BUNDLE_SCHEMA, RESTORE_PLAN_SCHEMA } from 'figma-adapter/restore';
import { build } from './writer-oracle/builder.mjs';
import { resolveDesign } from 'figma-adapter/translator/resolve';
import { translateUI } from '../shell/recipes/ugui.mjs';
import { writeDesign, writeDesignResult } from '../shell/recipes/write-design.mjs';

const point = (x, y) => ({ x, y });
const move = (m02, m12) => ({ m00: 1, m01: 0, m02, m10: 0, m11: 1, m12 });
const frame = { id: 'parent', name: 'Panel', type: 'FRAME', size: point(64, 40), transform: move(22, -17) };
const text = { ...frame, id: 'label', type: 'TEXT', name: 'Label', fontSize: 15, textData: { characters: 'Play 🏀' } };

function localPlan(design) {
  const result = createRestorePlan({
    schema: RESTORE_BUNDLE_SCHEMA, sources: [{ fileKey: 'offline', name: design.name, designDoc: structuredClone(design) }],
  }, { targetFileKey: 'local-test', pageName: design.document.children[0].name });
  assert.equal(result.ok, true);
  return result.plan;
}

test('a reverse translation saved as design.json can be resolved and planned by the installed adapter CLI', async t => {
  const rect = { m_AnchorMin: point(0, 1), m_AnchorMax: point(0, 1), m_Pivot: point(0, 1) };
  const { roots } = translateUI('unity-to-figma', { nodes: [
    { id: '999999999999999991', parent: '100', attrs: { name: 'Score', active: false }, parts: {
      RectTransform: { ...rect, m_AnchoredPosition: point(-2, -10), m_SizeDelta: point(48, 12) },
      TMP: { m_text: '001\n得分', m_fontSize: 10 },
    } },
    { id: '100', attrs: { name: 'Details' }, parts: {
      RectTransform: { ...rect, m_AnchoredPosition: point(33, -5), m_SizeDelta: point(190, 40) },
    } },
  ] });
  const options = { name: 'Prefab UI', pageName: 'Components', fontName: { family: 'Example', style: 'Regular' } };
  const before = structuredClone({ roots, options });
  const result = writeDesignResult(roots, options);
  assert.deepEqual(Object.keys(result).sort(), ['adjustments', 'design', 'omitted', 'validation']);
  const { design, validation, adjustments, omitted } = result;
  assert.deepEqual({ roots, options }, before);
  assert.deepEqual(adjustments, []);
  assert.ok(omitted.some(s => s.includes('default black')));
  assert.equal(JSON.stringify(writeDesign(roots, options)), JSON.stringify(design));
  assert.deepEqual(validation, { sources: 1, roots: 1, dependencies: 0, images: 0 });
  const dir = mkdtempSync(join(tmpdir(), 'fur-design-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const save = (file, data) => writeFileSync(join(dir, file), JSON.stringify(data, null, 2) + '\n', { flag: 'wx' });
  const load = file => JSON.parse(readFileSync(join(dir, file), 'utf8'));
  save('design.json', design);
  save('manifest.json', { schema: RESTORE_BUNDLE_SCHEMA,
    sources: [{ fileKey: 'offline', name: design.name, designPath: 'design.json' }] });
  const cli = fileURLToPath(import.meta.resolve('figma-adapter/restore/cli'));
  const child = spawnSync(process.execPath,
    [cli, 'create-plan', dir, 'local-test', join(dir, 'result.json'), '--page', options.pageName], { encoding: 'utf8' });
  assert.equal(child.status, 0, child.stderr);
  const restored = load('result.json');
  assert.equal(restored.schema, RESTORE_PLAN_SCHEMA);
  assert.deepEqual(restored.summary, validation);
  assert.deepEqual(restored, localPlan(design));
  const canonical = resolveDesign(load('design.json'));
  assert.deepEqual(canonical._resolve.unresolved, []);
  const root = canonical.document.children[0].children[0];
  assert.equal(root.id, '1:1');
  assert.equal(root.children[0].id, '1:2');
  assert.deepEqual(root.children[0].absoluteTransform, move(31, 15));
  const { nodes: [panel], fonts } = await build(restored);
  assert.equal(panel.clipsContent, false);
  assert.deepEqual(panel.size, point(190, 40));
  const [label] = panel.children;
  assert.deepEqual(fonts, [options.fontName]);
  assert.equal(label.characters, '001\n得分');
  assert.equal(label.fontSize, 10);
  assert.equal(label.textAutoResize, 'NONE');
  assert.equal(label.fills.length, 1);
  assert.equal(label.visible, false);
  assert.deepEqual(point(label.x, label.y), point(-2, 10));
  assert.deepEqual(label.size, point(48, 12));
});

test('TEXT containers need explicit wrapping to keep both the text and original ordered children', async () => {
  const input = { ...text, visible: false, opacity: .75,
    textAlignHorizontal: 'RIGHT', textAlignVertical: 'BOTTOM', fontName: { family: 'Example', style: 'Bold' },
    fillPaints: [{ type: 'SOLID', opacity: .5, color: { r: 1, g: .25, b: 0, a: .5 } }],
    children: [frame, { ...frame, id: 'another', name: 'Next', transform: move(0, 4) }] };
  assert.throws(() => writeDesign([input]), /TEXT has children.*label.*wrap/);
  const opts = { textChildren: 'wrap' };
  const result = writeDesignResult([input], opts);
  assert.deepEqual(result.adjustments, [{ kind: 'wrap-text', sourceId: 'label', nodeId: '1:1', textId: '1:2' }]);
  assert.equal(JSON.stringify(result), JSON.stringify(writeDesignResult([input], opts)));
  const { nodes: [wrapper] } = await build(localPlan(result.design));
  assert.equal(wrapper.visible, false);
  assert.deepEqual(point(wrapper.x, wrapper.y), point(22, -17));
  assert.deepEqual(wrapper.children.map(c => c.name), ['Label', 'Panel', 'Next']);
  const [glyphs, first, second] = wrapper.children;
  assert.deepEqual(point(glyphs.x, glyphs.y), point(0, 0));
  assert.deepEqual(point(first.x, first.y), point(22, -17));
  assert.deepEqual(point(second.x, second.y), point(0, 4));
  assert.equal(glyphs.characters, text.textData.characters);
  assert.equal(glyphs.fontName.style, 'Bold');
  assert.equal(glyphs.textAlignHorizontal, 'RIGHT');
  assert.equal(glyphs.textAlignVertical, 'BOTTOM');
  assert.equal(glyphs.opacity, .75);
  assert.equal(glyphs.fills[0].color.g, .25);
  assert.equal(glyphs.fills[0].opacity, .25);
});

test('minimum sizes are per builder type, record old geometry, and leave the other axis untouched', async () => {
  const small = { ...frame, size: point(0, 12.5) }, inverted = { ...text, size: point(-20, .5) };
  assert.throws(() => writeDesign([small]), /0x12.5.*0.01.*parent.*minimum/);
  assert.throws(() => writeDesign([inverted]), /-20x0.5.*label/);
  const { design, adjustments } = writeDesignResult([small, inverted], { smallSize: 'minimum' });
  assert.deepEqual(adjustments, [
    { kind: 'minimum-size', sourceId: 'parent', nodeId: '1:1', from: point(0, 12.5), to: point(.01, 12.5) },
    { kind: 'minimum-size', sourceId: 'label', nodeId: '1:2', from: point(-20, .5), to: point(1, 1) },
  ]);
  const { nodes } = await build(localPlan(design));
  assert.equal(nodes.length, 2);
  assert.deepEqual(nodes.map(n => n.size), adjustments.map(a => a.to));
  assert.deepEqual(small.size, point(0, 12.5));
  assert.deepEqual(inverted.size, point(-20, .5));
  assert.equal(design.document.children[0].children[0].size.x, .01);
});

test('invalid or unresolved data cannot become a partially usable restore plan', () => {
  const options = { smallSize: 'minimum', textChildren: 'wrap' };
  const refuse = (fields, pattern) => assert.throws(() => writeDesignResult([{ ...text, ...fields }], options), pattern);
  assert.throws(() => writeDesign([]), /roots/);
  assert.throws(() => writeDesign([frame, frame]), /duplicate/);
  assert.throws(() => writeDesign([frame, , text]), /node/);
  assert.throws(() => writeDesign([frame], { smallSize: 'force' }), /smallSize/);
  refuse({ children: [text] }, /duplicate/);
  refuse({ children: Array(1) }, /node/);
  refuse({ type: 'INSTANCE' }, /type/);
  refuse({ size: point(NaN, 0) }, /size/);
  refuse({ transform: undefined }, /viewport/);
  refuse({ transform: { ...move(1, 1), m00: -1 } }, /non-translation/);
  refuse({ textData: {} }, /characters/);
  refuse({ fontSize: 0 }, /fontSize/);
  refuse({ fontName: {} }, /family/);
  refuse({ opacity: -1 }, /opacity/);
  refuse({ fillPaints: [{ type: 'IMAGE' }] }, /SOLID/);
  refuse({ textAlignVertical: 'LEFT' }, /textAlignVertical/);
});
