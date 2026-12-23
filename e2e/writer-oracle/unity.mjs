// Independent Editor import of writer output. See README.md for prerequisites.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { readPrefab } from '../../shell/recipes/read-prefab.mjs';
import { translateUI } from '../../shell/recipes/ugui.mjs';
import { writePrefabResult } from '../../shell/recipes/write-prefab.mjs';

const { values: args } = parseArgs({ options: {
  editor: { type: 'string' }, version: { type: 'string', default: '2022.3.54f1' }, out: { type: 'string' },
  design: { type: 'string' }, node: { type: 'string', multiple: true, default: [] },
  'all-frames': { type: 'boolean' }, raw: { type: 'boolean' }, appearance: { type: 'string', default: 'solid' },
} });
if (!args.editor || !args.out || !/^2022\.3\.\d+f\d+$/.test(args.version) || !['none', 'solid'].includes(args.appearance))
  throw new Error('Expected --editor <Unity executable> --out <new.json> [--design <file> --node <id> ...]');
if (existsSync(args.out)) throw new Error('Use a new report path');
if (!args.design && (args.node.length || args['all-frames'])) throw new Error('Please supply --design');
const editor = realpathSync(args.editor);
const read = path => readFileSync(path, 'utf8').replace(/^\uFEFF/, '');
const put = (path, data) => writeFileSync(path, data, { flag: 'wx' });
const sha = data => createHash('sha256').update(data).digest('hex');
const flat = n => [n, ...(n.children ?? []).flatMap(flat)];

async function selections() {
  if (!args.design) return [];
  const { readDesign, selectDesignNode } = await import('../../shell/recipes/read-design.mjs');
  const doc = args.raw ? JSON.parse(read(args.design)) : readDesign(args.design);
  const ids = new Set(args.node);
  if (args['all-frames']) for (const n of flat(doc.document ?? doc)) if (n.type === 'FRAME') ids.add(n.id);
  if (!ids.size && !args['all-frames']) return [selectDesignNode(doc)];
  if (!ids.size) throw new Error('No selected frames');
  return [...ids].map(id => selectDesignNode(doc, id));
}

function run(project, program, argv) {
  const result = spawnSync(program, argv, { cwd: dirname(project), windowsHide: true, encoding: 'utf8' });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(program + ' exited ' + result.status + ' ' + result.stderr);
  return result.stdout;
}

function batch(project, method) {
  const log = join(project, method + '.log');
  try {
    if (process.platform === 'win32')
      run(project, 'pwsh', ['-NoProfile', '-NonInteractive', '-File', fileURLToPath(new URL('./batch.ps1', import.meta.url)),
        '-Editor', editor, '-Project', project, '-Method', method]);
    else run(project, editor, ['-batchmode', '-nographics', '-projectPath', project, '-executeMethod',
      'WriterProbe.' + method, '-quit', '-logFile', log]);
  } catch (error) {
    if (existsSync(log)) console.error(read(log).split(/\r?\n/).filter(l => /error CS|Exception:|executeMethod method/.test(l)).slice(-10));
    throw error;
  }
}

function prepare(project) {
  for (const dir of ['Assets/Editor', 'Packages', 'ProjectSettings']) mkdirSync(join(project, dir), { recursive: true });
  const dependencies = {
    'com.unity.textmeshpro': '3.0.9', 'com.unity.ugui': '1.0.0',
    ...Object.fromEntries(['imageconversion', 'imgui', 'jsonserialize', 'screencapture', 'ui', 'uielements']
      .map(k => ['com.unity.modules.' + k, '1.0.0'])),
  };
  put(join(project, 'Packages/manifest.json'), JSON.stringify({ dependencies }));
  put(join(project, 'ProjectSettings/ProjectVersion.txt'), 'm_EditorVersion: ' + args.version + '\n');
  copyFileSync(new URL('./WriterProbe.cs', import.meta.url), join(project, 'Assets/Editor/WriterProbe.cs'));
  batch(project, 'Prepare');
  const { editor: version, tmp, archive, sprite } = JSON.parse(read(join(project, 'resources.json')));
  assert.equal(version, args.version);
  assert.equal(tmp, dependencies['com.unity.textmeshpro']);

  // ImportPackage is asynchronous and can lose a race with -quit. Stage the
  // installed package's data and metadata before the second Editor process.
  const entries = run(project, 'tar', ['-tf', archive]).trimEnd().split(/\r?\n/);
  if (!entries.every(e => /^[a-f0-9]{32}\/(asset|asset\.meta|preview\.png|pathname)?$/.test(e)))
    throw new Error('Unexpected TMP Essential Resources package format');
  const unpack = join(project, 'Unpacked');
  mkdirSync(unpack);
  run(project, 'tar', ['-xf', archive, '-C', unpack]);
  for (const entry of readdirSync(unpack)) {
    const folder = join(unpack, entry), rel = read(join(folder, 'pathname')).trim();
    if (!/^Assets\/TextMesh Pro(\/|$)/.test(rel) || /\\|:|\.\./.test(rel)) throw new Error('Unexpected TMP asset path');
    const target = join(project, rel), file = join(folder, 'asset');
    mkdirSync(existsSync(file) ? dirname(target) : target, { recursive: true });
    if (existsSync(file)) copyFileSync(file, target);
    copyFileSync(file + '.meta', target + '.meta');
  }
  const font = join(project, 'Assets/TextMesh Pro/Resources/Fonts & Materials/LiberationSans SDF.asset');
  const guid = /^guid: ([a-f0-9]{32})/m.exec(read(font + '.meta'))[1];
  const fontYaml = read(font);
  const [spriteGuid, spriteId] = sprite.split(':');
  return { version, tmp,
    fontAsset: { guid, fileID: /^--- !u!114 &(-?\d+)/m.exec(fontYaml)[1], type: 2 },
    sharedMaterial: { guid, fileID: /^  material: \{fileID: (-?\d+)\}/m.exec(fontYaml)[1], type: 2 },
    sprite: { guid: spriteGuid, fileID: spriteId, type: 3 },
  };
}

// Deliberately cover a resolved subasset, an absent subasset of a valid
// texture, no explicit binding, disabled graphics and non-opaque colors.
function probes(assets) {
  const RectTransform = { m_SizeDelta: { x: 40.125, y: 32 }, m_AnchoredPosition: { x: -3, y: 5.5 } };
  const image = { m_Sprite: assets.sprite, m_Color: { r: .1, g: .2, b: .35, a: .4 }, m_PreserveAspect: true };
  const text = { m_text: '001 "🏀"\r\n中文 <b> \\n\u0085\u2028\u2029', m_fontSize: 16.5,
    m_fontColor: { r: 1, g: 0, b: .5, a: .25 }, m_HorizontalAlignment: 4, m_VerticalAlignment: 1024,
    m_fontStyle: 3, m_enableWordWrapping: false };
  return { nodes: [
    { id: 'root', parts: { RectTransform, Image: image } },
    { id: '001', parent: 'root', attrs: { active: false }, parts: { RectTransform, TMP: text } },
    { id: 'missing', parent: 'root', order: 1, parts: { RectTransform,
      Image: { m_Sprite: { ...assets.sprite, fileID: '-1' }, m_Enabled: false } } },
    { id: 'unassigned', parent: 'root', order: 2, parts: { RectTransform,
      TMP: { m_text: '', m_fontSize: 14, m_fontAsset: null } } },
  ] };
}

const layer = { size: { x: 80, y: 20 }, transform: { m02: 10, m12: -4 } };
const fill = { type: 'SOLID', color: { r: .125, g: .25, b: .5, a: .5 }, opacity: .5 };
const paintProbe = {
  ...layer, id: 'paint', type: 'FRAME', fillPaints: [fill], opacity: .25, children: [
    { ...layer, id: 'painted', type: 'TEXT', characters: 'text', fontSize: 12, opacity: .5,
      fillPaints: [fill], textAlignHorizontal: 'RIGHT', textAlignVertical: 'BOTTOM' },
    { ...layer, id: 'transparent', type: 'TEXT', characters: 'text', fontSize: 12, fillPaints: [] },
  ],
};

const ref = a => a?.guid ? a.guid + ':' + a.fileID : '';
const scalar = (a, b) => assert.ok(Number.isFinite(a) && Number.isFinite(b) && Math.fround(a) === Math.fround(b), a + ' vs ' + b);
const vector = (a, b) => { for (const k of Object.keys(b)) scalar(a[k], b[k]); };
const white = { r: 1, g: 1, b: 1, a: 1 };

function compare(project, job, result, assets) {
  const { path, yaml, tree, source, report } = job;
  assert.equal(result.path, path);
  assert.equal(result.error, '');
  assert.equal(result.type, 'Regular');
  assert.equal(sha(readFileSync(join(project, path))), report.sha256);
  const guid = /^guid: ([a-f0-9]{32})/m.exec(read(join(project, path + '.meta')))[1];
  const offline = readPrefab(yaml).nodes;
  const index = new Map(offline.map((n, i) => [n.id, i]));
  const original = source ? flat(source) : tree.nodes;
  assert.equal(result.nodes.length, original.length);
  assert.equal(offline.length, original.length);
  const targets = new Map(tree.nodes.map(n => [n.id, n]));
  for (const [i, a] of result.nodes.entries()) {
    const n = offline[i], s = original[i], { parts, attrs } = targets.get(s.id);
    const parent = source ? original.findIndex(p => p.children?.includes(s)) : s.parent ? 0 : -1;
    assert.equal(a.parent, parent);
    assert.equal(a.parent, n.parent === null ? -1 : index.get(n.parent));
    assert.equal(a.order, parent < 0 ? 0 : source ? original[parent].children.indexOf(s) : s.order ?? 0);
    const name = source ? s.name ?? s.id : attrs?.name ?? s.id;
    assert.equal(n.attrs.name, name);
    assert.equal(a.name, parent < 0 ? basename(path, '.prefab') : name);
    if (a.name !== name) report.rootRenamed = true;
    assert.equal(a.active, source ? s.visible !== false : attrs?.active !== false);
    assert.equal(a.layer, 5);
    assert.equal(a.id, guid + ':' + n.id);
    assert.deepEqual(a.componentIds, Object.values(n.parts).map(p => guid + ':' + p.$fileID));
    assert.ok(a.owners.every(owner => owner === a.id));
    const { RectTransform: r, TMP: t, Image: im } = parts;
    const type = t ? 'TextMeshProUGUI' : im ? 'Image' : null;
    assert.deepEqual(a.components, type ? ['RectTransform', 'CanvasRenderer', type] : ['RectTransform']);
    if (source) assert.equal(!!t, s.type === 'TEXT');
    const corner = { x: 0, y: 1 };
    for (const key of ['lo', 'hi', 'pivot']) vector(a[key], corner);
    vector(a.size, source ? s.size : r.m_SizeDelta);
    vector(a.position, source ? { x: s.transform.m02, y: -s.transform.m12 } : r.m_AnchoredPosition);
    if (type) {
      assert.equal(a.script, ref((n.parts.TMP ?? n.parts.Image).m_Script));
      assert.equal(a.enabled, (t ?? im).m_Enabled !== false);
      vector(a.color, t ? t.m_fontColor ?? white : im.m_Color ?? white);
    }
    // Also compare with the design itself, independently of the intermediate tree.
    if (source && args.appearance === 'solid') {
      const paints = s.fillPaints?.filter(p => p?.visible !== false);
      const paint = paints?.length === 1 && paints[0].type === 'SOLID' ? paints[0] : null;
      if (['FRAME', 'COMPONENT', 'INSTANCE', 'RECTANGLE'].includes(s.type)) {
        assert.equal(!!im, !!paint);
        if (im) assert.equal(a.raycast, false);
      }
      if (type && paint) {
        const { r, g, b, a: alpha = 1 } = paint.color;
        vector(a.color, { r, g, b, a: alpha * (paint.opacity ?? 1) * (s.opacity ?? 1) });
        report.colors++;
      }
      if (t) {
        if (paints?.length === 0) scalar(a.color.a, 0);
        assert.equal(a.horizontal, { CENTER: 2, RIGHT: 4, JUSTIFIED: 8 }[s.textAlignHorizontal] ?? 1);
        assert.equal(a.vertical, { CENTER: 512, BOTTOM: 1024 }[s.textAlignVertical] ?? 256);
      }
    }
    if (t) {
      assert.equal(a.text, source ? s.textData?.characters ?? s.characters : t.m_text);
      scalar(a.fontSize, source ? s.fontSize : t.m_fontSize);
      scalar(a.fontSizeBase, a.fontSize);
      assert.equal(a.rich, false);
      assert.equal(a.wrap, t.m_enableWordWrapping !== false);
      assert.equal(a.horizontal, t.m_HorizontalAlignment ?? 1);
      assert.equal(a.vertical, t.m_VerticalAlignment ?? 256);
      assert.equal(a.style, t.m_fontStyle ?? 0);
      assert.equal(a.font, t.m_fontAsset === null ? '' : ref(assets.fontAsset));
      assert.equal(a.material, t.m_fontAsset === null ? '' : ref(assets.sharedMaterial));
      report.texts++;
    }
    if (im) {
      if (im.m_Sprite) assert.equal(ref(n.parts.Image.m_Sprite), ref(im.m_Sprite));
      assert.equal(a.sprite, !source && s.id === 'missing' ? '' : ref(im.m_Sprite));
      assert.equal(a.aspect, im.m_PreserveAspect === true);
      report.images++;
    }
    report.nodes++;
    report.components += a.components.length;
  }
}

const inputs = await selections();
const base = realpathSync.native(tmpdir()), project = mkdtempSync(join(base, 'fur-writer-'));
const records = [], summary = { selected: inputs.length, probes: 2, rejected: 0, matched: 0, mismatched: 0 };
try {
  const assets = prepare(project);
  const jobs = [];
  for (const source of [null, paintProbe, ...inputs]) {
    const report = { id: source?.id ?? null, nodes: 0, components: 0, texts: 0, images: 0, colors: 0 };
    records.push(report);
    try {
      const tree = source ? translateUI('figma-to-unity', source, { appearance: args.appearance }).tree : probes(assets);
      const { yaml, omitted } = writePrefabResult(tree, assets);
      assert.equal(writePrefabResult({ nodes: tree.nodes.toReversed() }, assets).yaml, yaml);
      const path = 'Assets/Check' + jobs.length + '.prefab';
      put(join(project, path), yaml);
      Object.assign(report, { path, sha256: sha(yaml), omitted });
      jobs.push({ path, source, tree, yaml, report });
    } catch (error) {
      if (!source || source === paintProbe || error.code) throw error;
      report.reason = error.message;
      summary.rejected++;
    }
  }
  put(join(project, 'paths.txt'), jobs.map(j => j.path).join('\n') + '\n');
  batch(project, 'Capture');
  const observed = read(join(project, 'readback.jsonl')).trimEnd().split(/\r?\n/).map(JSON.parse);
  assert.equal(observed.length, jobs.length);
  for (const [i, job] of jobs.entries()) {
    try {
      compare(project, job, observed[i], assets);
      summary.matched++;
    } catch (error) {
      job.report.difference = error.message;
      summary.mismatched++;
    }
  }
  for (const k of ['nodes', 'components', 'texts', 'images', 'colors'])
    summary[k] = records.reduce((sum, r) => sum + r[k], 0);
  summary.renamedRoots = records.filter(r => r.rootRenamed).length;
  put(resolve(args.out), JSON.stringify({ editor: assets.version, tmp: assets.tmp, appearance: args.appearance, summary, records }, null, 2) + '\n');
  console.log(JSON.stringify(summary));
  if (summary.mismatched || summary.rejected) process.exitCode = 1;
} finally {
  if (dirname(realpathSync.native(project)) !== base) throw new Error('Unexpected temporary path');
  // Unity's helper processes can briefly hold the project directory after
  // the Editor exits on Windows. The asynchronous API retries EBUSY.
  await rm(project, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
}
