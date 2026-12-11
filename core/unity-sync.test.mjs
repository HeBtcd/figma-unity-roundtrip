import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { cellsOf } from '../frontend/figma/figma.mjs';
import { designJsonOf } from '../frontend/figma/session.mjs';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import { dispatch } from '../shell/cli.mjs';
import { fold } from '../backend/unity/ids.mjs';
const SRC = 'a'.repeat(32), HOST = 'b'.repeat(32), TMP = 'f4688fdb7df04437aeb418b961361dc5';
const fixture = () => {
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'f2u-ksync-'));
const proj = path.join(dir, 'proj'), work = path.join(dir, 'work'), doc = path.join(dir, 'design.json');
fs.mkdirSync(path.join(proj, 'Assets'), { recursive: true }); fs.mkdirSync(work, { recursive: true });
const Y = ['%YAML 1.1', '%TAG !u! tag:unity3d.com,2011:'];
fs.writeFileSync(path.join(proj, 'Assets', 'Src.prefab'), [...Y,
  '--- !u!1 &1021', 'GameObject:', '  m_Name: BtnSrc', '  m_Component:', '  - component: {fileID: 1022}',
  '--- !u!224 &1022', 'RectTransform:', '  m_GameObject: {fileID: 1021}', '  m_Father: {fileID: 0}', '  m_Children:', '  - {fileID: 2711}',
  '--- !u!1 &2710', 'GameObject:', '  m_Name: Label', '  m_Component:', '  - component: {fileID: 2711}', '  - component: {fileID: 1818}',
  '--- !u!224 &2711', 'RectTransform:', '  m_GameObject: {fileID: 2710}', '  m_Father: {fileID: 1022}', '  m_Children: []',
  '--- !u!114 &1818', 'MonoBehaviour:', '  m_GameObject: {fileID: 2710}', `  m_Script: {fileID: 11500000, guid: ${TMP}, type: 3}`, '  m_text: x',
].join('\n') + '\n');
fs.writeFileSync(path.join(proj, 'Assets', 'Src.prefab.meta'), `fileFormatVersion: 2\nguid: ${SRC}\n`);
fs.writeFileSync(path.join(proj, 'Assets', 'Host.prefab'), [...Y,
  '--- !u!1 &500', 'GameObject:', '  m_Name: Host', '  m_Component:', '  - component: {fileID: 501}',
  '--- !u!224 &501', 'RectTransform:', '  m_GameObject: {fileID: 500}', '  m_Father: {fileID: 0}', '  m_Children:', '  - {fileID: 556}',
  '--- !u!1001 &555', 'PrefabInstance:', `  m_SourcePrefab: {fileID: 100100000, guid: ${SRC}, type: 3}`,
  '  m_Modification:', '    m_TransformParent: {fileID: 501}', '    m_Modifications: []',
  '--- !u!224 &556 stripped', 'RectTransform:', `  m_CorrespondingSourceObject: {fileID: 1022, guid: ${SRC}, type: 3}`, '  m_PrefabInstance: {fileID: 555}',
].join('\n') + '\n');
fs.writeFileSync(path.join(proj, 'Assets', 'Host.prefab.meta'), `fileFormatVersion: 2\nguid: ${HOST}\n`);
const at = (x, y) => ({ m00: 1, m01: 0, m02: x, m10: 0, m11: 1, m12: y });
fs.writeFileSync(doc, JSON.stringify({ _origin: { fileKey: 'DOC1' }, document: { id: '0:0', type: 'DOCUMENT', name: 'Doc', children: [
  { id: '0:1', type: 'CANVAS', name: 'Page', children: [{ id: '10:0', type: 'FRAME', name: 'Host', size: { x: 300, y: 200 }, transform: at(0, 0), children: [
    { id: '10:1', type: 'INSTANCE', name: 'Btn', componentId: '20:0', size: { x: 200, y: 60 }, transform: at(5, 6), children: [
      { id: 'I10:1;3:1', type: 'TEXT', name: 'Label', textData: { characters: 'HELLO' }, fontSize: 20, size: { x: 100, y: 30 }, transform: at(1, 2), children: [] }] }] }] },
  { id: '0:dependencies', type: 'CANVAS', name: 'Dependencies', internalOnly: true, children: [
    { id: '20:0', type: 'COMPONENT', name: 'Btn', componentKey: 'btn', children: [
      { id: '3:1', type: 'TEXT', name: 'Label', textData: { characters: 'default' }, children: [] }] }] }] },
  components: { '20:0': { key: 'btn', name: 'Btn', remote: true } } }));
const anchor = `GlobalObjectId_V1-1-${HOST}-${fold(['555', '1021'])}-0`;
const hostRoot = `GlobalObjectId_V1-1-${HOST}-500-0`;
const def = JSON.parse(fs.readFileSync(new URL('../unity/Templates/default.json', import.meta.url), 'utf8')).pairs;
return { dir, proj, work, doc, anchor, hostRoot, def };
};

const runKappa = (f, extraRows, made) => {
  const pairs = [[['DOC1;10:0', '', f.hostRoot, ''], ['DOC1;10:1', '', f.anchor, ''], ['btn', '', `GlobalObjectId_V1-1-${SRC}-1021-0`, ''],
    ['btn/3:1', '', `GlobalObjectId_V1-1-${SRC}-2710-0`, ''], ...extraRows], f.def];
  const b = dispatch({ command: 'sync', project: f.proj, work: f.work, docs: [f.doc], pairs, made, refresh: true });
  assert.equal(b.ok, true, b.error);
  return b;
};

test('κ sync: a generated prefab instance member derives its counterpart and lands its writes', () => {
  const f = fixture();
  try {
    const b = runKappa(f, [], [f.anchor, f.hostRoot]);
    assert.ok(b.leaves.length > 10, 'vacuous fixture');
    assert.deepEqual(b.pairs.find(p => p[0] === 'DOC1;10:1;3:1')?.[2], 'derived');
    assert.ok(b.leaves.some(l => l.at === 'DOC1;10:1;3:1' && l.pair[3] === 'm_text'), 'the derived member received no text write');
  } finally { fs.rmSync(f.dir, { recursive: true, force: true }); }
});

test('κ sync: nothing lands on a brownfield (unowned) instance through type rows', () => {
  const f = fixture();
  try {
    const b = runKappa(f, [], []);
    assert.deepEqual(b.leaves, []);
  } finally { fs.rmSync(f.dir, { recursive: true, force: true }); }
});

test('κ sync (Ax7): one leaf per slot, from the best-ranked row', () => {
  const f = fixture();
  try {
    const b = runKappa(f, [['btn/3:1', 'textData.characters', `GlobalObjectId_V1-1-${SRC}-1818-0`, 'm_text']], [f.anchor, f.hostRoot]);
    const textRows = b.leaves.filter(l => l.pair[1] === 'textData.characters');
    assert.equal(textRows.length, 1, 'the type row and the component-member row both emitted a leaf');
    assert.equal(textRows[0].pair[0], 'btn/3:1', 'the component-member row lost to the type row at the same slot');
  } finally { fs.rmSync(f.dir, { recursive: true, force: true }); }
});

const TMPG = 'f4688fdb7df04437aeb418b961361dc5';
const Hx = n => n.toString(16).padStart(32, '0');
const gidX = (t, guid, obj, prefab = '0') => `GlobalObjectId_V1-${t}-${guid}-${obj}-${prefab}`;
const YH = ['%YAML 1.1', '%TAG !u! tag:unity3d.com,2011:'];
const goY = ({ id, name, rt, children = [], father = 0, comps = [] }) => [
  `--- !u!1 &${id}`, 'GameObject:', `  m_Name: ${name}`, '  m_Component:', `  - component: {fileID: ${rt}}`, ...comps.map(c => `  - component: {fileID: ${c}}`),
  `--- !u!224 &${rt}`, 'RectTransform:', `  m_GameObject: {fileID: ${id}}`, `  m_Father: {fileID: ${father}}`,
  ...(children.length ? ['  m_Children:', ...children.map(c => `  - {fileID: ${c}}`)] : ['  m_Children: []']),
  ...comps.flatMap(c => [`--- !u!114 &${c}`, 'MonoBehaviour:', `  m_GameObject: {fileID: ${id}}`, `  m_Script: {fileID: 11500000, guid: ${TMPG}, type: 3}`]),
].join('\n');
const instY = ({ id, src, parent, stripped, strippedSrc }) => [
  `--- !u!1001 &${id}`, 'PrefabInstance:', `  m_SourcePrefab: {fileID: 100100000, guid: ${src}, type: 3}`,
  '  m_Modification:', `    m_TransformParent: {fileID: ${parent}}`, '    m_Modifications: []',
  `--- !u!224 &${stripped} stripped`, 'RectTransform:', `  m_CorrespondingSourceObject: {fileID: ${strippedSrc}, guid: ${src}, type: 3}`, `  m_PrefabInstance: {fileID: ${id}}`,
].join('\n');
const nodeD = (id, type, name, extra = {}) => ({ id, type, name, size: { x: 50, y: 20 }, transform: { m00: 1, m01: 0, m02: 1, m10: 0, m11: 1, m12: 2 }, children: [], ...extra });
const textD = (id, chars, extra = {}) => nodeD(id, 'TEXT', 'Lbl', { textData: { characters: chars }, fontSize: 16, ...extra });

const world = ({ fileKey, page, deps = [], components = {}, files = {}, store = {} }) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'f2u-kreg-'));
  const proj = path.join(dir, 'proj'), work = path.join(dir, 'work'), doc = path.join(dir, 'design.json');
  fs.mkdirSync(path.join(proj, 'Assets'), { recursive: true }); fs.mkdirSync(work, { recursive: true });
  for (const [name, [guid, text]] of Object.entries(files)) {
    fs.writeFileSync(path.join(proj, 'Assets', name), [...YH, text].join('\n') + '\n');
    fs.writeFileSync(path.join(proj, 'Assets', `${name}.meta`), `fileFormatVersion: 2\nguid: ${guid}\n`);
  }
  fs.writeFileSync(doc, JSON.stringify({ _origin: { fileKey }, document: { id: '0:0', type: 'DOCUMENT', name: 'Doc', children: [
    { id: '0:1', type: 'CANVAS', name: 'Page', children: page },
    { id: '0:dependencies', type: 'CANVAS', name: 'Dependencies', internalOnly: true, children: deps }] }, components }));
  const run = (engine, pairs, made = []) => {
    const objects = {};
    const ask = () => dispatch({ command: 'sync', project: proj, work, docs: [doc], pairs, made, objects, refresh: true, engine });
    let a = ask();
    for (let round = 0; round < 4; round++) {
      const want = [...(a.needs ?? []), ...(a.leaves ?? []).map(l => l.pair[2])].filter(id => !(id in objects));
      if (!want.length) break;
      for (const id of want) objects[id] = store[id] ?? null;
      a = ask();
    }
    assert.equal(a.ok, true, a.error);
    return a;
  };
  const leaves = a => a.leaves.map(l => JSON.stringify([l.at, l.pair, l.value, l.box ?? null])).sort();
  const once = (engine, pairs, objects, made = []) => dispatch({ command: 'sync', project: proj, work, docs: [doc], pairs, made, objects, refresh: true, engine });
  return { proj, work, doc, run, once, leaves, done: () => fs.rmSync(dir, { recursive: true, force: true }) };
};

test('κ sync regression (corpus U1): a prefab rooted at a PrefabInstance (variant) contributes its members', () => {
  const BASE = Hx(0xf1), VAR = Hx(0xf2), HOST = Hx(0xf3);
  const varRoot = fold(['777', '1021']);
  const anchor = gidX(1, HOST, fold(['555', varRoot]));
  const w = world({ fileKey: 'V1',
    files: {
      'Base.prefab': [BASE, [goY({ id: 1021, name: 'Base', rt: 1022, children: [2711] }), goY({ id: 2710, name: 'Lbl', rt: 2711, father: 1022, comps: [1818] })].join('\n')],
      'Variant.prefab': [VAR, instY({ id: 777, src: BASE, parent: 0, stripped: 778, strippedSrc: 1022 })],
      'Host.prefab': [HOST, [goY({ id: 500, name: 'Screen', rt: 501, children: [556] }), instY({ id: 555, src: VAR, parent: 501, stripped: 556, strippedSrc: fold(['777', '1022']) })].join('\n')],
    },
    page: [nodeD('1:0', 'FRAME', 'Screen', { children: [nodeD('1:1', 'INSTANCE', 'Var', { componentId: '9:0', children: [textD('I1:1;3:1', 'VARIANT')] })] })],
    deps: [nodeD('9:0', 'COMPONENT', 'Var', { componentKey: 'var_k', children: [textD('3:1', 'def')] })],
    components: { '9:0': { key: 'var_k', name: 'Var', remote: true } } });
  try {
    const pairs = [[['V1;1:0', '', gidX(1, HOST, 500), ''], ['V1;1:1', '', anchor, ''], ['var_k', '', gidX(1, VAR, varRoot), ''],
      ['var_k/3:1', '', gidX(1, VAR, fold(['777', '2710'])), '']], [['TEXT', 'textData.characters', `type:114:${TMPG}`, 'm_text']]];
    const k = w.leaves(w.run('reconcile', pairs, [anchor]));
    assert.ok(k.some(x => x.includes('VARIANT')), 'the variant member received no write');
    assert.equal(k.length, 1, 'the variant member write was duplicated or missing');
  } finally { w.done(); }
});

test('κ sync regression (corpus U2): a write held back for a planned create is reported, not dropped silently', () => {
  const SRC = Hx(0x1a), HOST = Hx(0x2b);
  const anchor = gidX(1, HOST, fold(['555', '1021']));
  const w = world({ fileKey: 'U2',
    files: {
      'Src.prefab': [SRC, [goY({ id: 1021, name: 'Btn', rt: 1022, children: [2811] }), goY({ id: 2810, name: 'Wrap', rt: 2811, father: 1022, children: [2711] }),
        goY({ id: 2710, name: 'Lbl', rt: 2711, father: 2811, comps: [1818] })].join('\n')],
      'Host.prefab': [HOST, [goY({ id: 500, name: 'Screen', rt: 501, children: [556] }), instY({ id: 555, src: SRC, parent: 501, stripped: 556, strippedSrc: 1022 })].join('\n')],
    },
    page: [nodeD('1:0', 'FRAME', 'Screen', { children: [nodeD('1:1', 'INSTANCE', 'Btn', { componentId: '9:0', children: [
      nodeD('I1:1;3:0', 'FRAME', 'Wrap', { children: [textD('I1:1;3:1', 'DEEP')] })] })] })],
    deps: [nodeD('9:0', 'COMPONENT', 'Btn', { componentKey: 'btn_k', children: [nodeD('3:0', 'FRAME', 'Wrap', { children: [textD('3:1', 'def')] })] })],
    components: { '9:0': { key: 'btn_k', name: 'Btn', remote: true } } });
  try {
    const pairs = [[['U2;1:0', '', gidX(1, HOST, 500), ''], ['U2;1:1', '', anchor, ''], ['btn_k', '', gidX(1, SRC, 1021), ''],
      ['btn_k/3:1', '', gidX(1, SRC, 2710), ''], ['btn_k/3:1', 'textData.characters', gidX(1, SRC, 1818), 'm_text']]];
    const a = w.run('reconcile', pairs, [anchor]);
    assert.deepEqual(a.faults.filter(f => f.source?.startsWith('U2;1:1;')).map(f => [f.kind, f.source]).sort(),
      [['underived', 'U2;1:1;3:1']]);
    assert.ok(a.absorbed?.includes('U2;1:1;3:0'), 'unmapped 3:0 wrapper is absorbed by sealed prefab');
  } finally { w.done(); }
});

const MIRROR = 'f2a050fa4c3e4b199a7d6c8e1f2b3a40';
const mirrorW = (fileKey, extra) => world({ fileKey,
  store: { [gidX(2, 'c'.repeat(32), 400)]: { comps: [{ cls: 224, object: '401' }, { cls: 114, object: '402', script: MIRROR }] } },
  page: [nodeD('8:1', 'FRAME', 'Card', extra)] });
const mirrorRows = (key, fields) => [[key, '', gidX(2, 'c'.repeat(32), 400), ''], ...fields.map(x => [key, x, `type:114:${MIRROR}`, x])];
const byProp = k => Object.fromEntries(k.leaves.map(l => [l.pair[3], l.value]));

test('κ sync (FigmaSurface): any Figma field binds to FigmaSurface property of its name, and lands as Figma has it', () => {
  const zzFuture = { mode: 'SOMETHING_NEW', stops: [{ at: 0.5, color: { r: 1, g: 0, b: 0, a: 1 } }], nested: { flag: true } };
  const paint = { type: 'GRADIENT_LINEAR', visible: true, opacity: 0.5, blendMode: 'MULTIPLY', color: { r: 0, g: 0, b: 1, a: 1 } };
  const strokePaints = [paint];
  const AFFINE = { m00: 1, m01: 0, m02: 0, m10: 0, m11: 1, m12: 0 };
  const w = mirrorW('M1', { zzFuture, strokePaints, strokeWeight: 3, strokeAlign: 'OFFSET' });
  try {
    const k = w.run('reconcile', [mirrorRows('M1;8:1', ['zzFuture', 'strokePaints', 'strokeWeight', 'strokeAlign'])]);
    assert.deepEqual(k.faults.filter(x => x.kind === 'unencodable'), []);
    assert.deepEqual(byProp(k), { zzFuture, strokePaints: [{ ...paint, gradientStops: [], gradientTransform: AFFINE }], strokeWeight: 3, strokeAlign: 'OFFSET' });
    assert.ok(k.leaves.every(l => l.pair[2] === gidX(2, 'c'.repeat(32), 402)), 'every write lands on FigmaSurface');
  } finally { w.done(); }
});

test('κ sync (generic built-in): figma-graph.json above default.json cleanly shadows Image without conflict', () => {
  const table = name => JSON.parse(fs.readFileSync(new URL(`../unity/Templates/${name}.json`, import.meta.url), 'utf8')).pairs;
  const IMG = 'fe87c0e1cc204ed48ad3b37840f39efc', KEY = 'M3;8:1', GO = gidX(2, 'c'.repeat(32), 400);
  const at = rows => rows.filter(r => r[0] === 'RECTANGLE').map(r => [KEY, r[1], r[2], r[3]]);
  const w = world({ fileKey: 'M3',
    store: { [GO]: { comps: [{ cls: 224, object: '401' }, { cls: 114, object: '402', script: MIRROR }, { cls: 114, object: '403', script: IMG }] } },
    page: [nodeD('8:1', 'RECTANGLE', 'Card', { fillPaints: [], strokeWeight: 2,
      strokePaints: [{ type: 'SOLID', visible: true, opacity: 1, blendMode: 'NORMAL', color: { r: 1, g: 0, b: 0, a: 1 } }] })] });
  try {
    const kFg = w.run('reconcile', [[[KEY, '', GO, ''], ...at(table('figma-graph'))], at(table('default'))]);
    assert.deepEqual(kFg.faults, []);
    assert.equal(kFg.leaves.some(l => l.pair[2] === gidX(2, 'c'.repeat(32), 403)), false, 'shadowed Image receives zero writes');
    assert.equal(kFg.leaves.some(l => l.pair[3] === 'strokePaints' && l.pair[2] === gidX(2, 'c'.repeat(32), 402)), true);
    const kDef = w.run('reconcile', [[[KEY, '', GO, '']], at(table('default'))]);
    assert.deepEqual(kDef.leaves.filter(l => l.pair[3] === 'm_Enabled').map(l => l.declared[1]), ['fillPaints']);
  } finally { w.done(); }
});

test('κ generic × custom archetype replacement: figma-graph.json alone + custom spec component replaces FigmaSurface and inherits skeleton', () => {
  const table = name => JSON.parse(fs.readFileSync(new URL(`../unity/Templates/${name}.json`, import.meta.url), 'utf8')).pairs;
  const CUSTOM = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
  const holder = gidX(2, 'c'.repeat(32), 50);
  const cardGo = gidX(2, 'c'.repeat(32), 400);
  const w = world({
    fileKey: 'GC1',
    store: { [cardGo]: { comps: [{ cls: 224, object: '401' }, { cls: 114, object: '402', script: CUSTOM }] } },
    page: [
      nodeD('8:1', 'RECTANGLE', 'GenericRect'),
      nodeD('8:2', 'TEXT', 'GenericText', { textData: { characters: 'hello' } }),
      { id: '8:3', type: 'INSTANCE', name: 'GenericInst', componentId: '20:0', size: { x: 40, y: 20 }, transform: { m00: 1, m01: 0, m02: 0, m10: 0, m11: 1, m12: 0 }, children: [] },
      nodeD('8:4', 'RECTANGLE', 'CustomRect', { fillPaints: [{ type: 'SOLID', visible: true, opacity: 1, blendMode: 'NORMAL', color: { r: 1, g: 0, b: 0, a: 1 } }] }),
    ],
    deps: [nodeD('20:0', 'COMPONENT', 'Comp')],
    components: { '20:0': { key: 'inst_k', name: 'Comp', remote: true } },
  });
  try {
    const fg = table('figma-graph');
    const customRules = [
      ['GC1;8:4', '', `type:114:${CUSTOM}`, ''],
      ['GC1;8:4', 'fillPaints', `type:114:${CUSTOM}`, 'm_Tint'],
    ];

    const addRect = dispatch({ command: 'add', project: w.proj, work: w.work, docs: [w.doc], pairs: [fg], node: '8:1', into: holder, refresh: true });
    assert.equal(addRect.ok, true, addRect.error);
    assert.deepEqual(addRect.faults, []);
    assert.deepEqual(addRect.added[0].components, ['type:224', `type:114:${MIRROR}`]);

    const addText = dispatch({ command: 'add', project: w.proj, work: w.work, docs: [w.doc], pairs: [fg], node: '8:2', into: holder, refresh: true });
    assert.equal(addText.ok, true, addText.error);
    assert.deepEqual(addText.faults, []);
    assert.deepEqual(addText.added[0].components, ['type:224', `type:114:${TMPG}`]);

    const addInst = dispatch({ command: 'add', project: w.proj, work: w.work, docs: [w.doc], pairs: [fg], node: '8:3', into: holder, refresh: true });
    assert.equal(addInst.ok, true, addInst.error);
    assert.deepEqual(addInst.faults.map(f => f.kind).sort(), ['unplaced']);
    assert.deepEqual(addInst.added[0].components, ['type:224']);

    const addCustom = dispatch({ command: 'add', project: w.proj, work: w.work, docs: [w.doc], pairs: [customRules, fg], node: '8:4', into: holder, refresh: true });
    assert.equal(addCustom.ok, true, addCustom.error);
    assert.deepEqual(addCustom.faults, []);
    assert.deepEqual(addCustom.added[0].components, ['type:224', `type:114:${CUSTOM}`]);
    const rectFields = dispatch({ command: 'fields', project: w.proj, work: w.work, docs: [w.doc], pairs: [customRules, fg], node: '8:4', refresh: true });
    assert.equal(rectFields.ok, true, rectFields.error);
    assert.deepEqual(rectFields.components.rows.map(r => r[2]), [`type:114:${CUSTOM}`]);

    const syncPairedCustom = w.run('reconcile', [[['GC1;8:4', '', cardGo, ''], ...customRules], fg], [cardGo]);
    assert.equal(syncPairedCustom.faults.some(f => f.kind === 'missing-part'), false, 'custom paired prefab must not emit missing-part for superseded FigmaSurface');
    assert.ok(syncPairedCustom.leaves.some(l => l.pair[3] === 'm_SizeDelta.x'), 'skeleton inherited');
    assert.ok(syncPairedCustom.leaves.some(l => l.pair[3] === 'm_Tint'), 'custom write landed');
  } finally { w.done(); }
});

test('κ sync: a planned write μ cannot encode is an unencodable fault, not a silent skip', () => {
  const store = { [gidX(2, 'c'.repeat(32), 110)]: { comps: [{ cls: 224, object: '112' }, { cls: 114, object: '113', script: TMPG }] } };
  const w = world({ fileKey: 'F5', store, page: [textD('7:2', 'hi', { fontName: { family: 'Nowhere', style: 'Bold' } })] });
  try {
    const k = w.run('reconcile', [[['F5;7:2', '', gidX(2, 'c'.repeat(32), 110), ''], ['F5;7:2', 'fontName', `type:114:${TMPG}`, 'm_fontAsset']]]);
    assert.deepEqual(k.faults.filter(x => x.kind === 'unencodable').map(x => [x.source, x.field, x.property, x.missing]),
      [['F5;7:2', 'fontName', 'm_fontAsset', 'font:Nowhere/Bold']]);
    assert.ok(!k.leaves.some(l => l.declared[1] === 'fontName'));
  } finally { w.done(); }
});

const SCENE = 'c'.repeat(32);
const sceneW = (store, fileKey = 'S1') => world({ fileKey, store,
  page: [nodeD('7:1', 'FRAME', 'Panel', { children: [textD('7:2', 'hi')] })] });

test('κ sync regression (boundary U2): an unscripted MonoBehaviour is reached by a type:114 row', () => {
  const store = { [gidX(2, SCENE, 110)]: { comps: [{ cls: 224, object: '112' }, { cls: 114, object: '113' }] } };
  const w = sceneW(store);
  try {
    const pairs = [[['S1;7:2', '', gidX(2, SCENE, 110), ''], ['S1;7:2', 'textData.characters', 'type:114', 'm_text']]];
    const k = w.run('reconcile', pairs);
    assert.equal(k.leaves.length, 1);
    assert.ok(!k.faults.some(f => f.kind === 'missing-part'));
  } finally { w.done(); }
});

test('κ sync regression (boundary U3): an object whose components are unknown is asked for, not faulted', () => {
  const w = sceneW({});
  try {
    const pairs = [[['S1;7:2', '', gidX(2, SCENE, 110), ''], ['S1;7:2', 'textData.characters', `type:114:${TMPG}`, 'm_text']]];
    const objects = { [gidX(2, SCENE, 110)]: { parent: null } };
    const k = w.once('reconcile', pairs, objects);
    assert.equal(k.ok, true, k.error);
    assert.ok(k.needs.includes(gidX(2, SCENE, 110)), 'the object was not requested');
    assert.ok(!k.faults.some(f => f.kind === 'missing-part'));
  } finally { w.done(); }
});

test('κ sync regression (boundary U1): scene prefab-instance members take components from held facts', () => {
  const SRC = 'a'.repeat(32), PI = '900';
  const at = obj => gidX(2, SCENE, obj, PI);
  const store = { [at(1021)]: { parent: null, source: SRC, comps: [{ cls: 224, object: '1022' }] },
    [at(2710)]: { parent: at(1021), comps: [{ cls: 224, object: '2711' }, { cls: 114, object: '9999', script: TMPG }] } };
  const w = world({ fileKey: 'H1', store,
    files: { 'Src.prefab': [SRC, [goY({ id: 1021, name: 'Btn', rt: 1022, children: [2711] }), goY({ id: 2710, name: 'Lbl', rt: 2711, father: 1022, comps: [1818] })].join('\n')] },
    page: [nodeD('9:1', 'FRAME', 'Box', { children: [nodeD('9:2', 'INSTANCE', 'Btn', { componentId: '20:0', children: [textD('I9:2;3:1', 'HELLO')] })] })],
    deps: [nodeD('20:0', 'COMPONENT', 'Btn', { componentKey: 'btn', children: [textD('3:1', 'def')] })],
    components: { '20:0': { key: 'btn', name: 'Btn', remote: true } } });
  try {
    const pairs = [[['H1;9:2', '', at(1021), ''], ['btn', '', gidX(1, SRC, 1021), ''], ['btn/3:1', '', gidX(1, SRC, 2710), ''],
      ['H1;9:2;3:1', 'textData.characters', `type:114:${TMPG}`, 'm_text']]];
    const k = w.leaves(w.run('reconcile', pairs, [at(1021)]));
    assert.ok(k.some(x => x.includes(at(9999))), 'the held component override was ignored');
    assert.equal(k.length, 1, 'the held component write was duplicated or missing');
  } finally { w.done(); }
});

test('κ sync regression (fuzz F1): a reference row on a node without a counterpart emits no empty $ref', () => {
  const store = { [gidX(2, SCENE, 100)]: { comps: [] }, [gidX(2, SCENE, 300)]: { comps: [{ cls: 114, object: '301', script: TMPG }] } };
  const w = sceneW(store, 'F1');
  try {
    const pairs = [[['F1;7:1', '', gidX(2, SCENE, 100), ''], ['F1;7:2', '', gidX(2, SCENE, 300), 'm_Target']]];
    const k = w.run('reconcile', pairs);
    for (const l of k.leaves) assert.ok(!(l.value && typeof l.value === 'object' && '$ref' in l.value && l.value.$ref == null), JSON.stringify(l));
  } finally { w.done(); }
});

test('κ sync regression (fuzz #13): a target its prefab file lacks is a missing-target fault, not a need asked for ever', () => {
  const SRC = Hx(0x5c);
  const w = world({ fileKey: 'M1',
    files: { 'Src.prefab': [SRC, goY({ id: 1021, name: 'Root', rt: 1022 })] },
    page: [nodeD('7:1', 'FRAME', 'Panel', { children: [textD('7:2', 'hi')] })] });
  try {
    const ghost = gidX(1, SRC, 214);
    const pairs = [[['M1;7:2', 'name', ghost, 'm_Name']]];
    const k = w.run('reconcile', pairs);
    assert.ok(!k.needs.includes(ghost), 'κ still asks for an object the file does not have');
    assert.deepEqual(k.faults.filter(f => f.kind === 'missing-target').map(f => f.target), [ghost]);
    assert.ok(!k.leaves.some(l => l.pair[2] === ghost));
  } finally { w.done(); }
});

test('κ sync regression (corpus n2): a nested instance the target collapses into its parent is created with an underived fault', () => {
  const INNER = Hx(0xd1), OUTER = Hx(0xd2), HOST = Hx(0xd3);
  const outerRoot = fold(['777', '1021']);
  const anchor = gidX(1, HOST, fold(['555', outerRoot]));
  const w = world({ fileKey: 'N2',
    files: {
      'Inner.prefab': [INNER, [goY({ id: 1021, name: 'Inner', rt: 1022, children: [2711] }), goY({ id: 2710, name: 'Lbl', rt: 2711, father: 1022, comps: [1818] })].join('\n')],
      'Outer.prefab': [OUTER, instY({ id: 777, src: INNER, parent: 0, stripped: 778, strippedSrc: 1022 })],
      'Host.prefab': [HOST, [goY({ id: 500, name: 'Screen', rt: 501, children: [556] }), instY({ id: 555, src: OUTER, parent: 501, stripped: 556, strippedSrc: fold(['777', '1022']) })].join('\n')],
    },
    page: [nodeD('1:0', 'FRAME', 'Screen', { children: [nodeD('1:1', 'INSTANCE', 'Outer', { componentId: '9:0', children: [
      nodeD('I1:1;4:1', 'INSTANCE', 'Inner', { componentId: '9:1', children: [textD('I1:1;I4:1;3:1', 'DEEP')] })] })] })],
    deps: [nodeD('9:0', 'COMPONENT', 'Outer', { componentKey: 'outer_k', children: [nodeD('4:1', 'INSTANCE', 'Inner', { componentId: '9:1', children: [textD('I4:1;3:1', 'def')] })] }),
      nodeD('9:1', 'COMPONENT', 'Inner', { componentKey: 'inner_k', children: [textD('3:1', 'def')] })],
    components: { '9:0': { key: 'outer_k', name: 'Outer', remote: true }, '9:1': { key: 'inner_k', name: 'Inner', remote: true } } });
  try {
    const pairs = [[['N2;1:0', '', gidX(1, HOST, 500), ''], ['N2;1:1', '', anchor, ''], ['outer_k', '', gidX(1, OUTER, outerRoot), ''],
      ['inner_k', '', gidX(1, INNER, 1021), ''], ['inner_k/3:1', '', gidX(1, INNER, 2710), '']]];
    const k = w.run('reconcile', pairs, [anchor]);
    assert.deepEqual(k.faults.filter(f => f.kind === 'underived').map(f => f.source), ['N2;1:1;4:1;3:1']);
    assert.ok(k.absorbed?.includes('N2;1:1;4:1'), 'unexposed nested instance 4:1 is absorbed by outer sealed prefab');
  } finally { w.done(); }
});

const syncOnce = (w, pairs, records = [], made = []) => {
  const a = dispatch({ command: 'sync', project: w.proj, work: w.work, docs: [w.doc], pairs, records, made, objects: {}, refresh: true });
  assert.equal(a.ok, true, a.error);
  return a;
};
const addedWorld = (fileKey, { group = false, removes = () => [] } = {}) => {
  const SRC = Hx(0x3a), HOST = Hx(0x3b);
  const strip = fold(['555', '1022']);
  const badge = textD('I1:1;3:2', 'NEW');
  const w = world({ fileKey,
    files: {
      'Src.prefab': [SRC, [goY({ id: 1021, name: 'Btn', rt: 1022, children: [2711] }), goY({ id: 2710, name: 'Lbl', rt: 2711, father: 1022, comps: [1818] })].join('\n')],
      'Host.prefab': [HOST, [goY({ id: 500, name: 'Screen', rt: 501, children: [strip] }), instY({ id: 555, src: SRC, parent: 501, stripped: strip, strippedSrc: 1022 })
          .replace('    m_Modifications: []', ['    m_Modifications: []', ...removes(SRC)].join('\n')),
        goY({ id: 600, name: 'Badge', rt: 601, father: strip, comps: [602] })].join('\n')],
    },
    page: [nodeD('1:0', 'FRAME', 'Screen', { children: [nodeD('1:1', 'INSTANCE', 'Btn', { componentId: '9:0', children: [textD('I1:1;3:1', 'HI'),
      group ? nodeD('I1:1;3:5', 'FRAME', 'Group', { transform: { m00: 1, m01: 0, m02: 40, m10: 0, m11: 1, m12: 0 }, children: [badge] }) : badge] })] })],
    deps: [nodeD('9:0', 'COMPONENT', 'Btn', { componentKey: 'btn_k', children: [textD('3:1', 'def'),
      group ? nodeD('3:5', 'FRAME', 'Group', { children: [textD('3:2', 'def')] }) : textD('3:2', 'def')] })],
    components: { '9:0': { key: 'btn_k', name: 'Btn', remote: true } } });
  const anchor = gidX(1, HOST, fold(['555', '1021']));
  const pairs = [[[`${fileKey};1:0`, '', gidX(1, HOST, 500), ''], [`${fileKey};1:1`, '', anchor, ''], ['btn_k', '', gidX(1, SRC, 1021), ''], ['btn_k/3:1', '', gidX(1, SRC, 2710), '']],
    [['TEXT', 'textData.characters', `type:114:${TMPG}`, 'm_text']]];
  return { w, SRC, HOST, anchor, pairs, badge: gidX(1, HOST, 600) };
};

test('κ sync regression (ρ R1): an object the host adds under an instance member is seen, so its record pairs it again (Ax8)', () => {
  const { w, HOST, anchor, pairs, badge } = addedWorld('R1');
  try {
    const a = syncOnce(w, pairs, [['R1;1:1;3:2', '', badge, '']], [anchor, badge]);
    assert.deepEqual(a.faults, [], 'the added object was reported missing, so its node would be created again');
    assert.deepEqual(a.pairs.find(p => p[0] === 'R1;1:1;3:2'), ['R1;1:1;3:2', badge, 'record']);
    assert.ok(a.leaves.some(l => l.at === 'R1;1:1;3:2' && l.pair[2] === gidX(1, HOST, 602) && l.value?.characters === 'NEW'),
      'the component added with the object took no write');
  } finally { w.done(); }
});

test('κ sync regression (ρ R2): a node under an instance member composes the skipped Figma ancestors into its frame', () => {
  const { w, anchor, pairs, badge } = addedWorld('R2', { group: true });
  try {
    pairs[0].push(['R2;1:1;3:2', 'transform.m02', 'type:224', 'm_AnchoredPosition.x']);
    const a = syncOnce(w, pairs, [['R2;1:1;3:2', '', badge, '']], [anchor, badge]);
    const x = a.leaves.find(l => l.at === 'R2;1:1;3:2' && l.pair[3] === 'm_AnchoredPosition.x');
    assert.equal(x?.value, 41, 'the Group (no counterpart) offset of 40 was not folded into the frame of the instance root');
  } finally { w.done(); }
});

test('κ sync regression (ρ R3): a member the host removes is not there, so nothing derives to it', () => {
  const { w, anchor, pairs } = addedWorld('R3', { removes: SRC => ['    m_RemovedGameObjects:', `    - {fileID: 2710, guid: ${SRC}, type: 3}`] });
  try {
    const a = syncOnce(w, pairs, [], [anchor]);
    const lbl = a.pairs.find(p => p[0] === 'R3;1:1;3:1');
    assert.notEqual(lbl?.[2], 'derived', `derived to a removed member: ${JSON.stringify(lbl)}`);
    assert.ok(a.faults.some(f => f.kind === 'underived' && f.source === 'R3;1:1;3:1'), 'the removed member is not reported');
  } finally { w.done(); }
});

test('κ sync regression (ρ R4, Ax4 chain): members two levels down derive, and what a nested prefab adds is seen', () => {
  const LEAF = Hx(0x4a), MID = Hx(0x4b), HOST = Hx(0x4c);
  const I1 = '7000000001', I2 = '8000000002';
  const s1 = fold([I1, '1022']), s2 = fold([I2, '2022']);
  const w = world({ fileKey: 'R4',
    files: {
      'Leaf.prefab': [LEAF, [goY({ id: 1021, name: 'Leaf', rt: 1022, children: [1031] }), goY({ id: 1030, name: 'Lbl', rt: 1031, father: 1022, comps: [1818] })].join('\n')],
      'Mid.prefab': [MID, [goY({ id: 2021, name: 'Mid', rt: 2022, children: [s1] }), instY({ id: I1, src: LEAF, parent: 2022, stripped: s1, strippedSrc: 1022 }),
        goY({ id: 650, name: 'Badge', rt: 651, father: s1, comps: [652] })].join('\n')],
      'Host.prefab': [HOST, [goY({ id: 500, name: 'Screen', rt: 501, children: [s2] }), instY({ id: I2, src: MID, parent: 501, stripped: s2, strippedSrc: 2022 })].join('\n')],
    },
    page: [nodeD('1:0', 'FRAME', 'Screen', { children: [nodeD('1:1', 'INSTANCE', 'Mid', { componentId: '9:0', children: [
      nodeD('I1:1;4:1', 'INSTANCE', 'Leaf', { componentId: '9:1', children: [textD('I1:1;4:1;3:1', 'DEEP'), textD('I1:1;4:1;3:2', 'NEW')] })] })] })],
    deps: [nodeD('9:0', 'COMPONENT', 'Mid', { componentKey: 'mid_k', children: [nodeD('4:1', 'INSTANCE', 'Leaf', { componentId: '9:1', children: [textD('I4:1;3:1', 'def'), textD('I4:1;3:2', 'def')] })] }),
      nodeD('9:1', 'COMPONENT', 'Leaf', { componentKey: 'leaf_k', children: [textD('3:1', 'def'), textD('3:2', 'def')] })],
    components: { '9:0': { key: 'mid_k', name: 'Mid', remote: true }, '9:1': { key: 'leaf_k', name: 'Leaf', remote: true } } });
  try {
    const anchor = gidX(1, HOST, fold([I2, '2021']));
    const badge = gidX(1, HOST, fold([I2, '650']));
    const pairs = [[['R4;1:0', '', gidX(1, HOST, 500), ''], ['R4;1:1', '', anchor, ''], ['mid_k', '', gidX(1, MID, 2021), ''],
      ['leaf_k', '', gidX(1, LEAF, 1021), ''], ['leaf_k/3:1', '', gidX(1, LEAF, 1030), '']],
      [['TEXT', 'textData.characters', `type:114:${TMPG}`, 'm_text']]];
    const a = syncOnce(w, pairs, [['R4;1:1;4:1;3:2', '', badge, '']], [anchor, badge]);
    assert.deepEqual(a.faults.filter(f => f.kind === 'missing-target'), [], 'a second-level member or the object Mid adds was reported missing');
    assert.deepEqual(a.pairs.find(p => p[0] === 'R4;1:1;4:1;3:2')?.[2], 'record');
    assert.deepEqual(a.pairs.find(p => p[0] === 'R4;1:1;4:1'), ['R4;1:1;4:1', gidX(1, HOST, fold([I2, fold([I1, '1021'])])), 'derived']);
    assert.deepEqual(a.pairs.find(p => p[0] === 'R4;1:1;4:1;3:1'), ['R4;1:1;4:1;3:1', gidX(1, HOST, fold([I2, fold([I1, '1030'])])), 'derived']);
    assert.ok(a.leaves.some(l => l.at === 'R4;1:1;4:1;3:1' && l.value?.characters === 'DEEP'), 'the second-level member took no text write');
    assert.ok(a.leaves.some(l => l.pair[2] === gidX(1, HOST, fold([I2, '652'])) && l.value?.characters === 'NEW'));
  } finally { w.done(); }
});

test('κ sync regression (ρ R5): a member a nested prefab removes is not there one level up', () => {
  const LEAF = Hx(0x5a), MID = Hx(0x5b), HOST = Hx(0x5c);
  const I1 = '7000000001', I2 = '8000000002';
  const s1 = fold([I1, '1022']), s2 = fold([I2, '2022']);
  const w = world({ fileKey: 'R5',
    files: {
      'Leaf.prefab': [LEAF, [goY({ id: 1021, name: 'Leaf', rt: 1022, children: [1031] }), goY({ id: 1030, name: 'Lbl', rt: 1031, father: 1022, comps: [1818] })].join('\n')],
      'Mid.prefab': [MID, [goY({ id: 2021, name: 'Mid', rt: 2022, children: [s1] }), instY({ id: I1, src: LEAF, parent: 2022, stripped: s1, strippedSrc: 1022 })
        .replace('    m_Modifications: []', ['    m_Modifications: []', '    m_RemovedGameObjects:', `    - {fileID: 1030, guid: ${LEAF}, type: 3}`].join('\n'))].join('\n')],
      'Host.prefab': [HOST, [goY({ id: 500, name: 'Screen', rt: 501, children: [s2] }), instY({ id: I2, src: MID, parent: 501, stripped: s2, strippedSrc: 2022 })].join('\n')],
    },
    page: [nodeD('1:0', 'FRAME', 'Screen', { children: [textD('1:2', 'X')] })] });
  try {
    const kept = gidX(1, HOST, fold([I2, fold([I1, '1021'])])), gone = gidX(1, HOST, fold([I2, fold([I1, '1030'])]));
    const a = syncOnce(w, [[['R5;1:0', '', gidX(1, HOST, 500), ''], ['R5;1:2', 'name', kept, 'm_Name'], ['R5;1:2', 'name', gone, 'm_Name']]]);
    assert.deepEqual(a.faults.filter(f => f.kind === 'missing-target').map(f => f.target), [gone]);
  } finally { w.done(); }
});

const HOLDER = 'GlobalObjectId_V1-2-00000000000000000000000000000000-0-0';
const addOf = (w, engine, node, pairs, made = []) => {
  const a = w.add(engine, node, pairs, made);
  assert.equal(a.ok, true, a.error);
  return a;
};
const addWorld = opts => {
  const w = world(opts);
  w.add = (engine, node, pairs, made) => dispatch({ command: 'add', project: w.proj, work: w.work, docs: [w.doc], pairs, made, doc: 0, node, into: HOLDER, refresh: true, ...(engine ? { engine } : {}) });
  return w;
};

test('κ add: a plain tree plans the expected objects, components and records', () => {
  const TMP = 'f4688fdb7df04437aeb418b961361dc5', IMG = 'fe87c0e1cc204ed48ad3b37840f39efc';
  const w = addWorld({ fileKey: 'A1', page: [nodeD('1:0', 'FRAME', 'Screen', { children: [nodeD('1:1', 'FRAME', 'Box'), textD('1:2', 'hi')] })] });
  try {
    const pairs = [[['FRAME', '', `type:114:${IMG}`, ''], ['TEXT', '', `type:114:${TMP}`, ''], ['TEXT', 'textData.characters', `type:114:${TMP}`, 'm_text'],
      ['FRAME', 'size.x', 'type:224', 'm_SizeDelta.x']]];
    const k = addOf(w, undefined, '1:0', pairs);
    assert.deepEqual(k.added.map(x => x.key), ['A1;1:0', 'A1;1:1', 'A1;1:2'], 'parents before children, siblings in order');
    assert.ok(k.added.every(x => x.unity && x.parent), 'an added object has no Unity target or parent');
    assert.deepEqual(k.records.map(r => String(r).split(',')[0]), k.added.map(x => x.key));
    assert.ok(k.added.every(x => x.components.includes('type:224')), 'an added UI object has no RectTransform');
    assert.ok(k.added[2].components.includes(`type:114:${TMP}`), 'the text node did not receive its text component');
  } finally { w.done(); }
});

const instanceWorld = () => {
  const SRC = Hx(0x7a);
  const w = addWorld({ fileKey: 'A2',
    files: { 'Btn.prefab': [SRC, [goY({ id: 1021, name: 'Btn', rt: 1022, children: [2711] }), goY({ id: 2710, name: 'Lbl', rt: 2711, father: 1022, comps: [1818] })].join('\n')] },
    page: [nodeD('1:0', 'FRAME', 'Screen', { children: [nodeD('1:1', 'INSTANCE', 'Btn', { componentId: '9:0', children: [textD('I1:1;3:1', 'OK')] })] })],
    deps: [nodeD('9:0', 'COMPONENT', 'Btn', { componentKey: 'btn_k', children: [textD('3:1', 'def')] })],
    components: { '9:0': { key: 'btn_k', name: 'Btn', remote: true } } });
  return { w, SRC };
};

test('κ add: an instance of a component bound to a prefab is a template; its members come with it', () => {
  const { w, SRC } = instanceWorld();
  try {
    const pairs = [[['btn_k', '', gidX(1, SRC, 1021), ''], ['btn_k/3:1', '', gidX(1, SRC, 2710), '']]];
    const k = addOf(w, undefined, '1:0', pairs);
    assert.deepEqual(k.added.map(x => [x.key, x.template ?? null]), [['A2;1:0', null], ['A2;1:1', SRC]]);
    const root = k.added.find(x => x.key === 'A2;1:0');
    const inst = k.added.find(x => x.key === 'A2;1:1');
    assert.equal(inst.parent, root.unity);
    assert.equal(inst.template, SRC);
    assert.deepEqual(k.faults, []);
  } finally { w.done(); }
});

test('κ add (Ax4 chain): an instance of a two-level nested prefab is one template; its nested members come with it', () => {
  const LEAF = Hx(0x8a), MID = Hx(0x8b), I1 = '7000000001', s1 = fold([I1, '1022']);
  const w = addWorld({ fileKey: 'A4',
    files: {
      'Leaf.prefab': [LEAF, [goY({ id: 1021, name: 'Leaf', rt: 1022, children: [1031] }), goY({ id: 1030, name: 'Lbl', rt: 1031, father: 1022, comps: [1818] })].join('\n')],
      'Mid.prefab': [MID, [goY({ id: 2021, name: 'Mid', rt: 2022, children: [s1] }), instY({ id: I1, src: LEAF, parent: 2022, stripped: s1, strippedSrc: 1022 })].join('\n')],
    },
    page: [nodeD('1:0', 'FRAME', 'Screen', { children: [nodeD('1:1', 'INSTANCE', 'Mid', { componentId: '9:0', children: [
      nodeD('I1:1;4:1', 'INSTANCE', 'Leaf', { componentId: '9:1', children: [textD('I1:1;4:1;3:1', 'DEEP')] })] })] })],
    deps: [nodeD('9:0', 'COMPONENT', 'Mid', { componentKey: 'mid_k', children: [nodeD('4:1', 'INSTANCE', 'Leaf', { componentId: '9:1', children: [textD('I4:1;3:1', 'def')] })] }),
      nodeD('9:1', 'COMPONENT', 'Leaf', { componentKey: 'leaf_k', children: [textD('3:1', 'def')] })],
    components: { '9:0': { key: 'mid_k', name: 'Mid', remote: true }, '9:1': { key: 'leaf_k', name: 'Leaf', remote: true } } });
  try {
    const pairs = [[['mid_k', '', gidX(1, MID, 2021), ''], ['leaf_k', '', gidX(1, LEAF, 1021), ''], ['leaf_k/3:1', '', gidX(1, LEAF, 1030), '']]];
    const k = addOf(w, undefined, '1:0', pairs);
    assert.deepEqual(k.added.map(x => [x.key, x.template ?? null]), [['A4;1:0', null], ['A4;1:1', MID]], 'a nested member was planned as its own object');
    assert.deepEqual(k.faults.filter(x => x.kind === 'underived'), []);
  } finally { w.done(); }
});

test('κ add: a component bound to an instance inside another prefab instantiates that instance’s source', () => {
  const BTN = Hx(0x7b), HOST = Hx(0x7c);
  const w = addWorld({ fileKey: 'A3',
    files: {
      'Btn.prefab': [BTN, goY({ id: 1021, name: 'Btn', rt: 1022 })],
      'Host.prefab': [HOST, [goY({ id: 500, name: 'Host', rt: 501, children: [556] }), instY({ id: 555, src: BTN, parent: 501, stripped: 556, strippedSrc: 1022 })].join('\n')],
    },
    page: [nodeD('1:0', 'FRAME', 'Screen', { children: [nodeD('1:1', 'INSTANCE', 'Btn', { componentId: '9:0' })] })],
    deps: [nodeD('9:0', 'COMPONENT', 'Btn', { componentKey: 'btn_k' })],
    components: { '9:0': { key: 'btn_k', name: 'Btn', remote: true } } });
  try {
    const pairs = [[['btn_k', '', gidX(1, HOST, fold(['555', '1021'])), '']]];
    const k = addOf(w, 'reconcile', '1:0', pairs);
    assert.equal(k.added.find(x => x.key === 'A3;1:1')?.template, BTN, 'instantiated the host file instead of the button');
  } finally { w.done(); }
});

test('κ add: nothing is planned under an object that already exists', () => {
  const SRC = Hx(0x7d);
  const w = addWorld({ fileKey: 'A4',
    files: { 'Panel.prefab': [SRC, goY({ id: 1021, name: 'Panel', rt: 1022 })] },
    page: [nodeD('1:0', 'FRAME', 'Screen', { children: [nodeD('1:1', 'FRAME', 'Panel', { children: [nodeD('1:2', 'FRAME', 'New')] })] })] });
  try {
    const pairs = [[['A4;1:1', '', gidX(1, SRC, 1021), '']]];
    const k = addOf(w, 'reconcile', '1:0', pairs);
    assert.deepEqual(k.added.map(x => x.key), ['A4;1:0']);
  } finally { w.done(); }
});

const treeOf = (w, engine, pairs, records = []) => {
  const a = dispatch({ command: 'tree', project: w.proj, work: w.work, docs: [w.doc], pairs, records, doc: 0, refresh: true, engine });
  return new Map(a.nodes.map(n => [n.id, n]));
};

test('κ tree: a pair row pairs (and is the row to remove to unpair); a record pairs below every rule', () => {
  const A = `GlobalObjectId_V1-2-${Hx(0x21)}-5-0`, B = `GlobalObjectId_V1-2-${Hx(0x21)}-6-0`;
  const w = world({ fileKey: 'T1', page: [nodeD('1:0', 'FRAME', 'Screen', { children: [nodeD('1:1', 'FRAME', 'Box'), nodeD('1:2', 'FRAME', 'Card')] })] });
  try {
    const row = ['T1;1:1', '', A, ''], rec = ['T1;1:2', '', B, ''];
    const t = treeOf(w, 'reconcile', [[row]], [rec]);
    const at = id => JSON.parse(JSON.stringify([t.get(id).unity, t.get(id).pair]));
    assert.deepEqual(at('1:1'), [A, row]);
    assert.deepEqual(at('1:2'), [B, rec]);
    assert.equal(t.get('1:0').unity, null);
  } finally { w.done(); }
});

test('SPEC 5.4: tree wire is reverse-Z display order and carries authoritative reach', () => {
  const w = world({ fileKey: 'TZ', page: [nodeD('1:0', 'FRAME', 'Screen', { children: [nodeD('1:1', 'FRAME', 'Box'), nodeD('1:2', 'FRAME', 'Card')] })] });
  try {
    const a = dispatch({ command: 'tree', project: w.proj, work: w.work, docs: [w.doc], pairs: [], records: [], doc: 0, refresh: true });
    assert.equal(a.ok, true, a.error);
    assert.deepEqual(a.nodes.map(n => n.id), ['1:0', '1:2', '1:1']);
    const first = a.nodes[0];
    assert.equal(first.names[0].reach, 'spec');
    assert.ok(first.names.every(n => typeof n.reach === 'string' && (n.reach === 'spec' || n.reach === 'gen')));
    assert.equal(first.names.find(n => n.at === 'type')?.reach, 'gen');
    assert.equal(first.role, null);
  } finally { w.done(); }
});

test('κ tree: an instance under a paired prefab pairs by derivation (no row)', () => {
  const BTN = Hx(0x7e), HOST = Hx(0x7f);
  const w = world({ fileKey: 'T2',
    files: {
      'Btn.prefab': [BTN, goY({ id: 1021, name: 'Btn', rt: 1022 })],
      'Host.prefab': [HOST, [goY({ id: 500, name: 'Host', rt: 501, children: [556] }), instY({ id: 555, src: BTN, parent: 501, stripped: 556, strippedSrc: 1022 })].join('\n')],
    },
    page: [nodeD('1:0', 'FRAME', 'Host', { children: [nodeD('1:1', 'INSTANCE', 'Btn', { componentId: '9:0' })] })],
    deps: [nodeD('9:0', 'COMPONENT', 'Btn', { componentKey: 'btn_k' })],
    components: { '9:0': { key: 'btn_k', name: 'Btn', remote: true } } });
  try {
    const pairs = [[['T2;1:0', '', gidX(1, HOST, 500), ''], ['btn_k', '', gidX(1, BTN, 1021), '']]];
    const k = treeOf(w, 'reconcile', pairs).get('1:1');
    assert.equal(k.unity, gidX(1, HOST, fold(['555', '1021'])), 'κ did not derive the instance inside Host');
    assert.equal(k.pair, null, 'a derived pairing has no row to remove');
    assert.equal(k.role, 'instance', 'tree carries the authoritative instance role');
  } finally { w.done(); }
});

test('κ tree: none skips a node and its subtree only at a specific name (Ax5)', () => {
  const w = world({ fileKey: 'T3', page: [nodeD('1:0', 'FRAME', 'Screen', { children: [nodeD('1:1', 'FRAME', 'Box', { children: [textD('1:2', 'x')] }), textD('1:3', 'y')] })] });
  try {
    const t = treeOf(w, 'reconcile', [[['T3;1:1', '', 'none', ''], ['TEXT', '', 'none', '']]]);
    assert.equal(t.get('1:1').skip, 'T3;1:1');
    assert.equal(t.get('1:2').skip, 'T3;1:1', 'the subtree of an excluded node is excluded');
    assert.equal(t.get('1:3').skip, null, 'none through a generic (type) name excluded a node');
  } finally { w.done(); }
});

const fieldsOf = (w, engine, pairs, node) => {
  const a = dispatch({ command: 'fields', project: w.proj, work: w.work, docs: [w.doc], pairs, doc: 0, node, refresh: true, engine });
  assert.equal(a.ok ?? true, true, a.error);
  return Object.fromEntries(a.fields.map(f => [f.path, f.pairs]));
};

test('κ fields: per slot (D1), a lower table row for another slot is listed and resolved', () => {
  const SRC = Hx(0x31);
  const w = world({ fileKey: 'F1', files: { 'Box.prefab': [SRC, goY({ id: 1021, name: 'Box', rt: 1022 })] },
    page: [nodeD('1:0', 'FRAME', 'Box')] });
  try {
    const RT = gidX(1, SRC, 1022);
    const pairs = [[['F1;1:0', 'size.x', RT, 'm_SizeDelta.x']], [['F1;1:0', 'size.x', RT, 'm_AnchoredPosition.x']]];
    const k = fieldsOf(w, 'reconcile', pairs, '1:0')['size.x'];
    assert.deepEqual(k.map(p => p.property).sort(), ['m_AnchoredPosition.x', 'm_SizeDelta.x']);
    assert.ok(k.every(p => p.unity === RT && p.value !== undefined), JSON.stringify(k));
  } finally { w.done(); }
});

test('κ fields: a row naming an object its prefab lacks is listed without a value (#13)', () => {
  const SRC = Hx(0x32);
  const w = world({ fileKey: 'F2', files: { 'Box.prefab': [SRC, goY({ id: 1021, name: 'Box', rt: 1022 })] },
    page: [nodeD('1:0', 'FRAME', 'Box')] });
  try {
    const gone = gidX(1, SRC, 9999);
    const k = fieldsOf(w, 'reconcile', [[['F2;1:0', 'size.x', gone, 'm_SizeDelta.x']]], '1:0')['size.x'];
    assert.equal(k.length, 1);
    assert.equal(k[0].value, undefined, 'a value was planned for an object that does not exist');
  } finally { w.done(); }
});

test('κ sync regression: an explicit row to a component of a prefab object writes it (not missing-target)', () => {
  const SRC = Hx(0x33);
  const w = world({ fileKey: 'F3', files: { 'Box.prefab': [SRC, goY({ id: 1021, name: 'Box', rt: 1022 })] },
    page: [nodeD('1:0', 'FRAME', 'Box')] });
  try {
    const RT = gidX(1, SRC, 1022);
    const a = w.run('reconcile', [[['F3;1:0', 'size.x', RT, 'm_SizeDelta.x']]]);
    assert.deepEqual(a.faults.filter(x => x.kind === 'missing-target'), []);
    assert.deepEqual(a.leaves.map(l => l.pair[2]), [RT]);
  } finally { w.done(); }
});

const previewOf = (w, engine, pairs, node) => dispatch({ command: 'preview', project: w.proj, work: w.work, docs: [w.doc], pairs, doc: 0, node, refresh: true, engine });

test('κ preview: plans exactly what κ add generates, with per-slot writes (D1)', () => {
  const w = addWorld({ fileKey: 'P1', page: [nodeD('1:0', 'FRAME', 'Screen', { children: [nodeD('1:1', 'FRAME', 'Box')] })] });
  try {
    const pairs = [[['FRAME', 'size.x', 'type:224', 'm_SizeDelta.x']], [['FRAME', 'size.x', 'type:224', 'm_AnchoredPosition.x']]];
    const p = previewOf(w, 'reconcile', pairs, '1:0'), a = addOf(w, 'reconcile', '1:0', pairs);
    assert.deepEqual(p.added, a.added);
    const box = p.leaves.filter(l => p.added[l.index].key === 'P1;1:1').map(l => l.property).sort();
    assert.deepEqual(box, ['m_AnchoredPosition.x', 'm_SizeDelta.x'], 'the lower table row for another slot was hidden');
  } finally { w.done(); }
});

test('κ preview: a paired node shows its counterpart; an excluded one is skipped', () => {
  const A = `GlobalObjectId_V1-2-${Hx(0x41)}-5-0`;
  const w = addWorld({ fileKey: 'P2', page: [nodeD('1:0', 'FRAME', 'Screen'), nodeD('2:0', 'FRAME', 'Other')] });
  try {
    const pairs = [[['P2;1:0', '', A, ''], ['P2;2:0', '', 'none', '']]];
    assert.equal(previewOf(w, 'reconcile', pairs, '1:0').paired, A);
    assert.equal(previewOf(w, 'reconcile', pairs, '2:0').skipped, true);
  } finally { w.done(); }
});

const LIBP = 'a'.repeat(32), LIBH = 'b'.repeat(32);
const libWorld = ({ wrapper }) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'f2u-lib-'));
  const proj = path.join(dir, 'proj'), work = path.join(dir, 'work');
  fs.mkdirSync(path.join(proj, 'Assets'), { recursive: true }); fs.mkdirSync(work);
  const go = (id, name, father, kids) => goY({ id, name, rt: id + 1, father, children: kids });
  fs.writeFileSync(path.join(proj, 'Assets', 'Popup.prefab'), [...YH, ...(wrapper
    ? [go(100, 'Popup', 0, [111]), go(110, 'Button', 101, [121]), go(120, 'btn', 111, [])]
    : [go(100, 'Popup', 0, [121]), go(120, 'btn', 101, [])])].join('\n') + '\n');
  fs.writeFileSync(path.join(proj, 'Assets', 'Popup.prefab.meta'), `fileFormatVersion: 2\nguid: ${LIBP}\n`);
  const master = () => nodeD('20:0', 'COMPONENT', 'Size=M', { componentKey: 'popk', children: [nodeD('5:1', 'FRAME', 'btn', { children: [textD('5:2', 'ok')] })] });
  const consumer = path.join(dir, 'consumer.json'), library = path.join(dir, 'library.json');
  fs.writeFileSync(consumer, JSON.stringify({ _origin: { fileKey: 'CONS' }, document: { id: '0:0', type: 'DOCUMENT', name: 'C', children: [
    { id: '0:1', type: 'CANVAS', name: 'Page', children: [nodeD('1:0', 'FRAME', 'Screen', { children: [
      nodeD('1:1', 'INSTANCE', 'Popup', { componentId: '20:0', children: [nodeD('I1:1;5:1', 'FRAME', 'btn', { children: [textD('I1:1;5:2', 'ok')] })] })] })] },
    { id: '0:dependencies', type: 'CANVAS', name: 'Dependencies', internalOnly: true, children: [master()] }] },
    components: { '20:0': { key: 'popk', name: 'Size=M', remote: true, componentSetId: '19:0' } }, componentSets: { '19:0': { key: 'popset', name: 'Popup' } } }));
  fs.writeFileSync(library, JSON.stringify({ _origin: { fileKey: 'LIB' }, document: { id: '0:0', type: 'DOCUMENT', name: 'L', children: [
    { id: '0:1', type: 'CANVAS', name: 'Lib', children: [nodeD('19:0', 'COMPONENT_SET', 'Popup', { key: 'popset', children: [master()] })] }] } }));
  const root = gidX(1, LIBP, 100), btn = gidX(1, LIBP, 120);
  const ask = (command, docs, rows, extra = {}) => {
    const a = dispatch({ command, project: proj, work, docs, pairs: [rows], records: [], doc: 0, node: '1:0', refresh: true, ...extra });
    assert.equal(a.ok, true, a.error);
    return a;
  };
  const add = (docs, rows) => ask('add', docs, rows, { into: HOLDER_GID });
  return { dir, proj, work, consumer, library, root, btn, ask, add, done: () => fs.rmSync(dir, { recursive: true, force: true }) };
};
const HOLDER_GID = 'GlobalObjectId_V1-2-00000000000000000000000000000000-0-0';
const shape = a => a.added.map(x => [x.key, x.template ?? null]);
const kinds = a => a.faults.map(x => `${x.kind}:${x.source}`).sort();

test('κ add: an instance of a library component stays a template instance when the library document is loaded', () => {
  const w = libWorld({ wrapper: false });
  try {
    const rows = [['popk', '', w.root, '']];
    const alone = w.add([w.consumer], rows), both = w.add([w.consumer, w.library], rows);
    assert.equal(alone.added.find(x => x.key === 'CONS;1:1')?.template, LIBP);
    assert.deepEqual(shape(both), shape(alone));
    assert.deepEqual(kinds(both), kinds(alone));
  } finally { w.done(); }
});

test('κ add: unmapped master members inside a bound prefab are absorbed cleanly instead of duplicated, even when a target child has its name', () => {
  const w = libWorld({ wrapper: false });
  try {
    for (const docs of [[w.consumer], [w.consumer, w.library]]) {
      const a = w.add(docs, [['popk', '', w.root, '']]);
      assert.deepEqual(shape(a).map(x => x[0]), ['CONS;1:0', 'CONS;1:1'], 'btn is not paired by name and is absorbed inside the sealed prefab');
      assert.deepEqual(kinds(a), []);
      assert.ok(a.absorbed.includes('CONS;1:1;5:1') && a.absorbed.includes('CONS;1:1;5:2'));
      const p = w.ask('preview', docs, [['popk', '', w.root, '']]);
      assert.deepEqual(kinds(p), kinds(a), 'preview shows the faults add will have');
    }
  } finally { w.done(); }
});

test('κ add: a master-member row binds through a target wrapper; the member is then part of the template while unmapped members are absorbed', () => {
  const w = libWorld({ wrapper: true });
  try {
    for (const docs of [[w.consumer], [w.consumer, w.library]]) {
      const a = w.add(docs, [['popk', '', w.root, ''], ['popk/5:1', '', w.btn, '']]);
      assert.deepEqual(shape(a), [['CONS;1:0', null], ['CONS;1:1', LIBP]], 'btn is the template copy of Popup/Button/btn and 5:2 is absorbed');
      assert.deepEqual(kinds(a), []);
      assert.ok(a.absorbed.includes('CONS;1:1;5:2'));
      const inst = a.added.find(x => x.key === 'CONS;1:1');
      const btn = inst.places.find(p => p.key === 'CONS;1:1;5:1');
      assert.equal(btn?.source, w.btn, 'btn is found in the instance by the object it copies');
    }
  } finally { w.done(); }
});

test('κ sync: a record from an earlier fallback keeps its pairing; a member row added later reports the mismatch', () => {
  const w = libWorld({ wrapper: true });
  try {
    fs.writeFileSync(path.join(w.proj, 'Assets', 'Host.prefab'), [...YH,
      goY({ id: 500, name: 'Screen', rt: 501, children: [556] }), instY({ id: 555, src: LIBP, parent: 501, stripped: 556, strippedSrc: 101 }),
      goY({ id: 600, name: 'btn', rt: 601, father: 556 })].join('\n') + '\n');
    fs.writeFileSync(path.join(w.proj, 'Assets', 'Host.prefab.meta'), `fileFormatVersion: 2\nguid: ${LIBH}\n`);
    const records = [['CONS;1:0', '', gidX(1, LIBH, 500), ''], ['CONS;1:1', '', gidX(1, LIBH, fold(['555', '100'])), ''], ['CONS;1:1;5:1', '', gidX(1, LIBH, 600), '']];
    const sync = rows => {
      const a = dispatch({ command: 'sync', project: w.proj, work: w.work, docs: [w.consumer], pairs: [rows], records, made: [], refresh: true });
      assert.equal(a.ok, true, a.error);
      return a;
    };
    for (const rows of [[['popk', '', w.root, '']], [['popk', '', w.root, ''], ['popk/5:1', '', w.btn, '']]]) {
      const a = sync(rows);
      assert.deepEqual(a.pairs.find(p => p[0] === 'CONS;1:1;5:1'), ['CONS;1:1;5:1', gidX(1, LIBH, 600), 'record'], 'the record is not clobbered');
      assert.equal(a.faults.some(x => x.kind === 'mismatch' && x.source === 'CONS;1:1;5:1'), rows.length === 2);
    }
  } finally { w.done(); }
});

test('κ add: a create copying a prefab root is an instance of it; one copying an inner object is uninstantiable', () => {
  const w = libWorld({ wrapper: false });
  try {
    const O = 'c'.repeat(32);
    fs.writeFileSync(path.join(w.proj, 'Assets', 'Other.prefab'), [...YH, goY({ id: 300, name: 'Other', rt: 301, children: [311] }), goY({ id: 310, name: 'Inner', rt: 311, father: 301 })].join('\n') + '\n');
    fs.writeFileSync(path.join(w.proj, 'Assets', 'Other.prefab.meta'), `fileFormatVersion: 2\nguid: ${O}\n`);
    for (const docs of [[w.consumer], [w.consumer, w.library]]) {
      const root = w.add(docs, [['popk', '', w.root, ''], ['popk/5:1', '', gidX(1, O, 300), '']]);
      assert.equal(root.added.find(x => x.key === 'CONS;1:1;5:1')?.template, O, 'btn, bound to Other\'s root, is an instance of Other');
      assert.ok(!kinds(root).some(k => k.startsWith('uninstantiable')));
      const inner = w.add(docs, [['popk', '', w.root, ''], ['popk/5:1', '', gidX(1, O, 310), '']]);
      assert.equal(inner.added.find(x => x.key === 'CONS;1:1;5:1')?.template, undefined);
      assert.ok(kinds(inner).includes('uninstantiable:CONS;1:1;5:1'), 'an inner prefab object cannot be instantiated: reported, not silently plain');
    }
  } finally { w.done(); }
});

test('λ (Aλ2): a field the adapter omits at one value reads back as that value, and only where the node has it', async () => {
  const { cellsOf, PRINTED_UNLESS } = await import('../frontend/figma/figma.mjs');
  const candidates = [
    new URL('../node_modules/figma-adapter/plugin/src/export-doc.mjs', import.meta.url),
    new URL('../../figma-adapter/plugin/src/export-doc.mjs', import.meta.url),
  ];
  const srcPath = candidates.find(u => fs.existsSync(u));
  assert.ok(srcPath, 'export-doc.mjs not found in node_modules/figma-adapter or sibling ../figma-adapter');
  const src = fs.readFileSync(srcPath, 'utf8');
  const guarded = new Set([...src.matchAll(/d\.(\w+) = true;/g), ...src.matchAll(/\.length\) d\.(\w+) = /g)].map(m => m[1]));
  assert.ok(guarded.size >= 4, `vacuous: ${[...guarded]}`);
  const table = new Map(PRINTED_UNLESS.map(([k, v, g]) => [k, { v, g }]));
  for (const k of guarded) assert.ok(table.has(k), `${k} is printed only away from one value, but λ does not read its absence back`);
  const at = (node, k) => cellsOf({ id: '1:1', type: 'X', ...node }).find(c => c.path === k);
  for (const [k, { v, g }] of table) {
    assert.deepEqual(at({ [g]: 1 }, k)?.v, v, `${k} absent beside ${g}`);
    assert.deepEqual(at({ [g]: 1, [k]: 'given' }, k)?.v, 'given', `${k} given`);
    if (g !== 'name') assert.equal(at({}, k), undefined, `${k} invented on a node without ${g}`);
  }
});

test('λ (Aλ1): a component name reads back through its token, whatever the token holds', async () => {
  const { componentName, relOf } = await import('../shell/model.mjs');
  const tokens = ['k1', '~doc/20:1', '~a/b/c', 'set/x'], rels = ['', '30:1', '30:1;31:2', 'a/b'];
  for (const t of tokens) for (const r of rels) assert.equal(relOf({ key: componentName(t, r), token: t }), r, `${t} ${r}`);
  assert.equal(relOf({ key: 'other/30:1', token: 'k1' }), null, 'a name under another token is not this one\'s');
});

test('μ clear: a planned clear reverts an instance member\'s override, and is a fault on an object that inherits nothing', async () => {
  const { contextOf } = await import('../shell/context.mjs');
  const { planOf, leavesOf } = await import('../shell/unity-sync.mjs');
  const w = libWorld({ wrapper: true });
  try {
    fs.writeFileSync(path.join(w.proj, 'Assets', 'Host.prefab'), [...YH,
      goY({ id: 500, name: 'Screen', rt: 501, children: [556] }), instY({ id: 555, src: LIBP, parent: 501, stripped: 556, strippedSrc: 101 })].join('\n') + '\n');
    fs.writeFileSync(path.join(w.proj, 'Assets', 'Host.prefab.meta'), `fileFormatVersion: 2\nguid: ${LIBH}\n`);
    const screen = gidX(1, LIBH, 500), inst = gidX(1, LIBH, fold(['555', '100']));
    const records = [['CONS;1:0', '', screen, ''], ['CONS;1:1', '', inst, '']];
    const rows = [['popk', '', w.root, ''], ['CONS;1:0', 'name', screen, 'm_Name'], ['CONS;1:1', 'name', inst, 'm_Name']];
    const ctx = contextOf({ project: w.proj, work: w.work, docs: [w.consumer], pairs: [rows], records, made: [], refresh: true });
    const planned = planOf(ctx, null, true);
    const mine = planned.out.plan.puts.filter(p => p.attr === 'm_Name' && [screen, inst].includes(p.target.node));
    assert.equal(mine.length, 2, 'both writes are planned');
    planned.out.plan.puts = planned.out.plan.puts.filter(p => !mine.includes(p));
    planned.out.plan.clears.push(...mine.map(({ target, attr, by }) => ({ target, attr, by })));
    const l = leavesOf(ctx, true, planned);
    assert.deepEqual(l.leaves.filter(x => x.clear).map(x => x.pair[2]), [inst], 'the instance\'s override is cleared');
    assert.ok(l.unencodable.some(f => f.kind === 'unlowered-clear' && f.target === screen), 'Screen inherits nothing: a fault');
    assert.equal(l.ledger.leaf + l.ledger.awaits + l.ledger.fault, planned.out.plan.puts.length + planned.out.plan.clears.length, 'the ledger balances');
  } finally { w.done(); }
});

test('Wave 4 regressions: figma.mjs NORMAL blendMode, session missing zip, and figma-render zip input', () => {
  const cells = cellsOf({
    id: '1:1',
    type: 'RECTANGLE',
    fillPaints: [{ type: 'GRADIENT_LINEAR', transform: { m00: 0, m01: 1, m02: 2, m10: 3, m11: 4, m12: 5 }, gradientStops: [] }],
    effects: [{ type: 'DROP_SHADOW', radius: 4 }],
  });
  const fills = cells.find(c => c.path === 'fillPaints').v;
  assert.equal(fills[0].blendMode, 'NORMAL');
  assert.deepEqual(fills[0].gradientTransform, { m00: 0, m01: 1, m02: 2, m10: 3, m11: 4, m12: 5 });
  const effs = cells.find(c => c.path === 'effects').v;
  assert.equal(effs[0].blendMode, 'NORMAL');

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'f2u-w4-'));
  try {
    const docDir = path.join(tmp, 'doc');
    fs.mkdirSync(path.join(docDir, 'doc'), { recursive: true });
    fs.writeFileSync(path.join(docDir, 'doc', 'design.json'), '{"stale":true}');
    assert.throws(() => designJsonOf(path.join(tmp, 'missing.zip'), docDir));
    const renderCli = fileURLToPath(new URL('../render/figma-render.mjs', import.meta.url));
    const zipFixture = fileURLToPath(new URL('../unity/Templates/default.zip', import.meta.url));
    const zipOut = execFileSync(process.execPath, [renderCli, zipFixture], { encoding: 'utf8' });
    assert.equal(JSON.parse(zipOut).ir, 'figma-render/1');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Phase 1+2 lossless frontend/backend/shell: textData subfields, strokePaints.i/effects.i, Transform(4), originMap, unknown enum passthrough, ordinal, claims, writtenOverrides, pass, swap-prefab, preview overrides', async () => {
  const { parsePrefab, expandNested } = await import('../backend/unity/view.mjs');
  const { parseType } = await import('../backend/unity/unityfile.mjs');
  const { valueOf } = await import('../backend/unity/value.mjs');
  const { identity } = await import('../frontend/figma/identity.mjs');

  // 1. figma.mjs: textData.* extra subfields not swallowed, strokePaints.i & effects.i emitted, synthetic tagged
  const cAll = cellsOf({
    id: '1:1', type: 'TEXT', name: 'T',
    textData: { characters: 'abc', lines: [{ lineType: 'PLAIN' }], baselines: [12] },
    strokePaints: [{ type: 'SOLID', color: { r: 1, g: 0, b: 0, a: 1 } }],
    effects: [{ type: 'DROP_SHADOW', radius: 3 }],
  });
  assert.ok(cAll.some(c => c.path === 'textData.lines'), 'textData.lines was swallowed by done prefix bug');
  assert.ok(cAll.some(c => c.path === 'textData.baselines'), 'textData.baselines was swallowed');
  assert.ok(cAll.some(c => c.path === 'strokePaints.0' && c.decl === 'paints'), 'strokePaints.0 missing');
  assert.ok(cAll.some(c => c.path === 'effects.0' && c.decl === 'effects'), 'effects.0 missing');
  assert.equal(cAll.find(c => c.path === 'locked')?.synthetic, true, 'PRINTED_UNLESS default must be tagged synthetic');

  // 2. identity.mjs: bidirectional overrideKey + componentPropertyDefinitions
  const ident = identity({
    document: {
      id: '0:0', type: 'DOCUMENT', children: [{
        id: '0:1', type: 'CANVAS', children: [{
          id: '10:0', type: 'COMPONENT', name: 'Btn', componentKey: 'bk',
          componentPropertyDefinitions: { State: { type: 'VARIANT', variantOptions: ['On', 'Off'] } },
          children: [{ id: '10:1', type: 'TEXT', overrideKey: { sessionID: 99, localID: 7 } }],
        }],
      }],
    },
  }, 'FK');
  assert.equal(ident.overrideKeyOf('10:1'), '99:7');
  assert.deepEqual(ident.localIdsOf('99:7'), ['10:1']);
  assert.ok(ident.componentPropertyDefinitions('10:0')?.State);
  assert.ok(ident.variantAxes('10:0')?.State);

  // 3. backend/unity: Transform(4) rootTransform, originMap nested m.target.guid, parseType ordinal+builtin, value.mjs enum passthrough
  const p3d = parsePrefab([...YH,
    '--- !u!1 &10', 'GameObject:', '  m_Name: Cube', '  m_Component:', '  - component: {fileID: 11}',
    '--- !u!4 &11', 'Transform:', '  m_GameObject: {fileID: 10}', '  m_Father: {fileID: 0}', '  m_Children: []',
  ].join('\n'), 'Assets/Cube.prefab');
  assert.equal(p3d.rootTransform, '11');
  assert.equal(p3d.rootGameObject, '10');

  const G_LEAF = Hx(0xe1), G_MID = Hx(0xe2), G_TOP = Hx(0xe3);
  const leafP = parsePrefab([...YH, goY({ id: 100, name: 'Leaf', rt: 101 })].join('\n'), 'Leaf.prefab');
  const midP = expandNested(parsePrefab([...YH, instY({ id: 200, src: G_LEAF, parent: 0, stripped: 201, strippedSrc: 101 })].join('\n'), 'Mid.prefab'), g => (g === G_LEAF ? leafP : undefined));
  const topRaw = parsePrefab([...YH,
    '--- !u!1001 &300', 'PrefabInstance:', `  m_SourcePrefab: {fileID: 100100000, guid: ${G_MID}, type: 3}`,
    '  m_Modification:', '    m_TransformParent: {fileID: 0}',
    '    m_Modifications:',
    '    - target: {fileID: 100, guid: ' + G_LEAF + ', type: 3}',
    '      propertyPath: m_Name', '      value: DeepMod', '      objectReference: {fileID: 0}',
  ].join('\n'), 'Top.prefab');
  const topP = expandNested(topRaw, g => (g === G_MID ? midP : g === G_LEAF ? leafP : undefined));
  assert.equal(topP.objects.get(topP.rootGameObject)?.members?.m_Name, 'DeepMod', 'originMap fallback must apply deeper nested m.target.guid mod');
  assert.equal(topP.provenance.mods.length, 1);

  assert.deepEqual(parseType('type:114:' + TMPG + '#2'), { cls: 114, script: TMPG, builtin: null, ordinal: 2 });
  assert.deepEqual(parseType('type:builtin:UnityEngine.Animator#1'), { cls: 0, script: null, builtin: 'UnityEngine.Animator', ordinal: 1 });
  assert.deepEqual(valueOf('align.h', 'FUTURE_ALIGN', {}), { v: 'FUTURE_ALIGN' });

  // 4. shell: claims + writtenOverrides 1-shot revert-mod + multi-component ordinal + 1e-4 quantization + TargetOp[]
  const SCN = Hx(0xc1), BTN_A = Hx(0xc2), BTN_B = Hx(0xc3), DLG = Hx(0xc4);
  const OBJ_GO = gidX(2, SCN, 500), COMP0 = gidX(2, SCN, 501), COMP1 = gidX(2, SCN, 502), RT0 = gidX(2, SCN, 503);
  const wMulti = world({
    fileKey: 'P2',
    store: {
      [OBJ_GO]: {
        parent: null,
        comps: [
          { cls: 224, object: '503', ordinal: 0 },
          { cls: 114, object: '501', script: TMPG, ordinal: 0 },
          { cls: 114, object: '502', script: TMPG, ordinal: 1 },
        ],
        claims: [{ target: RT0, prop: 'm_SizeDelta.x', reason: 'HorizontalLayoutGroup' }],
      },
    },
    page: [textD('1:1', 'SECOND', { size: { x: 12.34567, y: 20 } })],
  });
  try {
    const res = wMulti.run('reconcile', [[
      ['P2;1:1', '', OBJ_GO, ''],
      ['P2;1:1', 'textData.characters', `type:114:${TMPG}#1`, 'm_text'],
      ['P2;1:1', 'size.x', 'type:224', 'm_SizeDelta.x'],
      ['P2;1:1', 'size.y', 'type:224', 'm_SizeDelta.y'],
    ]], [OBJ_GO]);
    const textOp = res.ops.find(o => o.kind === 'set-prop' && o.property === 'm_text');
    assert.equal(textOp?.target, COMP1, 'ordinal #1 must address second same-type component');
    const claimSupp = res.suppressed.find(s => s.kind === 'claimed' && s.tattr === 'm_SizeDelta.x');
    assert.equal(claimSupp?.reason, 'HorizontalLayoutGroup', 'Unity claim must suppress write and carry reason');
    const yOp = res.ops.find(o => o.kind === 'set-prop' && o.property === 'm_SizeDelta.y');
    assert.equal(yOp?.value, 20);
  } finally { wMulti.done(); }

  // 5. shell: writtenOverrides 1-shot clear + swap-prefab + pass wrapper + preview PrefabInstance overrides
  const I_OK = '7000001000', I_CAN = '7000002000';
  const sOk = '211', sCan = '221';
  const HOST2 = Hx(0xc5), I_DLG = '8000002001', sDlg = '556';
  const dlgAnchor = gidX(1, HOST2, fold([I_DLG, '301']));
  const okAnchor = gidX(1, HOST2, fold([I_DLG, fold([I_OK, '101'])]));
  const canLblTmp = gidX(1, HOST2, fold([I_DLG, fold([I_CAN, '105'])]));
  const wSwap = world({
    fileKey: 'SW',
    files: {
      'BtnA.prefab': [BTN_A, [goY({ id: 101, name: 'BtnA', rt: 102, children: [104] }), goY({ id: 103, name: 'Lbl', rt: 104, father: 102, comps: [105] })].join('\n')],
      'BtnB.prefab': [BTN_B, [goY({ id: 201, name: 'BtnB', rt: 202, children: [204] }), goY({ id: 203, name: 'Lbl', rt: 204, father: 202, comps: [205] })].join('\n')],
      'Dlg.prefab': [DLG, [
        goY({ id: 301, name: 'Dlg', rt: 302, children: [sOk, sCan] }),
        instY({ id: I_OK, src: BTN_A, parent: 302, stripped: sOk, strippedSrc: 102 }),
        instY({ id: I_CAN, src: BTN_A, parent: 302, stripped: sCan, strippedSrc: 102 }),
      ].join('\n')],
      'Host2.prefab': [HOST2, [
        goY({ id: 500, name: 'Screen', rt: 501, children: [sDlg] }),
        instY({ id: I_DLG, src: DLG, parent: 501, stripped: sDlg, strippedSrc: 302 }),
      ].join('\n')],
    },
    page: [nodeD('1:0', 'FRAME', 'Screen', {
      children: [nodeD('1:1', 'INSTANCE', 'Dlg', {
        componentId: '9:2',
        children: [
          nodeD('I1:1;8:1', 'INSTANCE', 'OK', {
            componentId: '9:1', wasComponentId: '9:0',
            children: [textD('I1:1;8:1;12:1', 'DANGER')],
          }),
          nodeD('I1:1;8:2', 'INSTANCE', 'Cancel', {
            componentId: '9:0',
            children: [textD('I1:1;8:2;11:1', 'defA')],
          }),
        ],
      })],
    })],
    deps: [
      nodeD('9:0', 'COMPONENT', 'BtnA', { componentKey: 'btnA', children: [textD('11:1', 'defA')] }),
      nodeD('9:1', 'COMPONENT', 'BtnB', { componentKey: 'btnB', children: [textD('12:1', 'defB')] }),
      nodeD('9:2', 'COMPONENT', 'Dlg', {
        componentKey: 'dlg',
        children: [
          nodeD('8:1', 'INSTANCE', 'OK', { componentId: '9:0', children: [textD('I8:1;11:1', 'defA')] }),
          nodeD('8:2', 'INSTANCE', 'Cancel', { componentId: '9:0', children: [textD('I8:2;11:1', 'defA')] }),
        ],
      }),
    ],
    components: {
      '9:0': { key: 'btnA', name: 'BtnA', remote: true },
      '9:1': { key: 'btnB', name: 'BtnB', remote: true },
      '9:2': { key: 'dlg', name: 'Dlg', remote: true },
    },
  });
  try {
    const pairs = [[
      ['SW;1:0', '', gidX(1, HOST2, 500), ''],
      ['SW;1:1', '', dlgAnchor, ''],
      ['dlg', '', gidX(1, DLG, 301), ''],
      ['dlg/8:1', '', gidX(1, DLG, fold([I_OK, '101'])), ''],
      ['dlg/8:2', '', gidX(1, DLG, fold([I_CAN, '101'])), ''],
      ['btnA', '', gidX(1, BTN_A, 101), ''],
      ['btnA/11:1', '', gidX(1, BTN_A, 103), ''],
      ['btnB', '', gidX(1, BTN_B, 201), ''],
      ['btnB/12:1', '', gidX(1, BTN_B, 203), ''],
    ], [['TEXT', 'textData.characters', `type:114:${TMPG}`, 'm_text']]];
    const sRes = dispatch({
      command: 'sync', project: wSwap.proj, work: wSwap.work, docs: [wSwap.doc], pairs,
      records: { pairs: [['SW;1:1', '', dlgAnchor, '']], writtenOverrides: [['SW;1:1;8:2;11:1', canLblTmp, 'm_text']] },
      made: [dlgAnchor], refresh: true,
    });
    assert.equal(sRes.ok, true, sRes.error);
    const swapOp = sRes.ops.find(o => o.kind === 'swap-prefab' && o.seed === 'SW;1:1;8:1' && o.target === okAnchor && o.toAssetGuid === BTN_B);
    assert.ok(swapOp, `nested INSTANCE_SWAP must emit swap-prefab op; got replaces=${JSON.stringify(sRes.replaces)} pairs=${JSON.stringify(sRes.pairs)} faults=${JSON.stringify(sRes.faults)}`);
    assert.ok(swapOp.keepOverrides.some(k => k.source === 'SW;1:1;8:1;12:1' && k.property === 'm_text' && k.value?.characters === 'DANGER'),
      `swap-prefab must carry child keepOverrides during sync; got ${JSON.stringify(swapOp.keepOverrides)}`);
    const tRes = dispatch({
      command: 'tree', project: wSwap.proj, work: wSwap.work, docs: [wSwap.doc], pairs,
      records: { pairs: [['SW;1:1', '', dlgAnchor, '']], writtenOverrides: [] },
      made: [dlgAnchor], doc: 0, refresh: true,
    });
    assert.equal(tRes.ok, true, tRes.error);
    const okTree = tRes.nodes.find(n => n.id === 'I1:1;8:1');
    assert.ok(okTree?.swap?.owned === true && okTree.swap.keepCount >= 1,
      `treeReconcile must expose swap keepCount; got ${JSON.stringify(okTree?.swap)}`);
    assert.ok(sRes.ops.some(o => o.kind === 'revert-mod' && o.target === canLblTmp && o.property === 'm_text'),
      'inherited fact in writtenOverrides must emit 1-shot revert-mod');

    // Preview on a fresh PrefabInstance must preserve PrefabInstance override leaves (no longer dropped!)
    const prev = dispatch({
      command: 'preview', project: wSwap.proj, work: wSwap.work, docs: [wSwap.doc],
      pairs: [[
        ['btnA', '', gidX(1, BTN_A, 101), ''],
        ['btnA/11:1', '', gidX(1, BTN_A, 103), ''],
        ['btnB', '', gidX(1, BTN_B, 201), ''],
        ['btnB/12:1', '', gidX(1, BTN_B, 203), ''],
        ['dlg', '', gidX(1, DLG, 301), ''],
        ['dlg/8:1', '', gidX(1, DLG, fold([I_OK, '101'])), ''],
        ['dlg/8:2', '', gidX(1, DLG, fold([I_CAN, '101'])), ''],
      ], [['TEXT', 'textData.characters', `type:114:${TMPG}`, 'm_text']]],
      doc: 0, node: '1:1', refresh: true,
    });
    assert.equal(prev.ok, true, prev.error);
    assert.ok(prev.leaves.some(l => l.property === 'm_text' && l.value?.characters === 'DANGER'),
      'previewReconcile must no longer drop PrefabInstance overrides');
  } finally { wSwap.done(); }
});

test('ref.component lowering uses asset: namespace orthogonal to node-level prefab pairing', () => {
  const EDIT_PREFAB = Hx(51), ICON_PREFAB = Hx(52), SPRITE_GUID = Hx(53), HOST_P = Hx(54);
  const outerAnchor = gidX(1, HOST_P, fold(['555', '10']));
  const editAnchor = gidX(1, HOST_P, fold(['666', '101']));
  const iconChildGo = gidX(1, ICON_PREFAB, 201);
  const iconImgComp = gidX(1, ICON_PREFAB, 202);
  const prefabGo = gidX(1, EDIT_PREFAB, 101);
  const spriteAsset = gidX(1, SPRITE_GUID, 21300000);
  const hostRoot = gidX(1, HOST_P, 500);
  const wOrth = world({
    fileKey: 'ORTH',
    files: {
      'BtnEdit.prefab': [EDIT_PREFAB, goY({ id: 101, name: 'BtnEdit', rt: 102 })],
      'IconBtn.prefab': [ICON_PREFAB, [
        goY({ id: 10, name: 'IconBtn', rt: 11, children: [203] }),
        `--- !u!1 &201`,
        'GameObject:',
        '  m_Name: Icon',
        '  m_Component:',
        '  - component: {fileID: 203}',
        '  - component: {fileID: 202}',
        '--- !u!224 &203',
        'RectTransform:',
        '  m_GameObject: {fileID: 201}',
        '  m_Father: {fileID: 11}',
        '  m_Children: []',
        `--- !u!114 &${202}`,
        'MonoBehaviour:',
        `  m_GameObject: {fileID: 201}`,
        `  m_Script: {fileID: 11500000, guid: fe87c0e1cc204ed48ad3b37840f39efc, type: 3}`,
        '  m_Sprite: {fileID: 0}',
      ].join('\n')],
      'Host.prefab': [HOST_P, [
        goY({ id: 500, name: 'Host', rt: 501, children: [556, 667] }),
        instY({ id: 555, src: ICON_PREFAB, parent: 501, stripped: 556, strippedSrc: 11 }),
        instY({ id: 666, src: EDIT_PREFAB, parent: 501, stripped: 667, strippedSrc: 102 }),
      ].join('\n')],
      'Btn_Icon_Edit.png': [SPRITE_GUID, 'TextureImporter:'],
    },
    page: [nodeD('1:0', 'FRAME', 'Host', {
      children: [
        nodeD('1:1', 'INSTANCE', 'OuterInst', {
          componentId: '20:0',
          children: [nodeD('I1:1;4:1', 'INSTANCE', 'Slot', { componentId: '30:1', wasComponentId: '30:2' })],
        }),
        nodeD('1:2', 'INSTANCE', 'StandaloneEdit', { componentId: '30:1' }),
      ],
    })],
    deps: [
      nodeD('20:0', 'COMPONENT', 'Outer', {
        componentKey: 'outer_k',
        children: [nodeD('4:1', 'INSTANCE', 'Slot', { componentId: '30:2' })],
      }),
      nodeD('30:0', 'COMPONENT_SET', 'Btn_Icon', {
        componentKey: 'btn_set_k',
        children: [
          nodeD('30:1', 'SYMBOL', 'name=Btn_Icon_Edit', { componentKey: 'comp_edit_k' }),
          nodeD('30:2', 'SYMBOL', 'name=Btn_Icon_Activity', { componentKey: 'comp_act_k' }),
        ],
      }),
    ],
    components: {
      '20:0': { key: 'outer_k', name: 'Outer', remote: true },
      '30:1': { key: 'comp_edit_k', name: 'name=Btn_Icon_Edit', componentSetId: '30:0', remote: true },
      '30:2': { key: 'comp_act_k', name: 'name=Btn_Icon_Activity', componentSetId: '30:0', remote: true },
    },
  });
  try {
    const basePairs = [
      ['ORTH;1:0', '', hostRoot, ''],
      ['ORTH;1:1', '', outerAnchor, ''],
      ['ORTH;1:2', '', editAnchor, ''],
      ['comp_edit_k', '', prefabGo, ''],
      ['outer_k', '', gidX(1, ICON_PREFAB, 10), ''],
      ['outer_k/4:1', '', iconChildGo, ''],
      ['outer_k/4:1', 'componentId', iconImgComp, 'm_Sprite'],
    ];

    // 1. Without asset:comp_edit_k, bare comp_edit_k (prefab) MUST NOT satisfy ref.component lowering
    const unmapped = dispatch({
      command: 'sync', project: wOrth.proj, work: wOrth.work, docs: [wOrth.doc],
      pairs: [basePairs], made: [outerAnchor, editAnchor, hostRoot], refresh: true,
    });
    assert.equal(unmapped.ok, true, unmapped.error);
    assert.ok(unmapped.pairs.some(p => p[0] === 'ORTH;1:2' && p[1] === editAnchor),
      `StandaloneEdit should pair to editAnchor; got ${JSON.stringify(unmapped.pairs)}`);
    const unmappedFault = unmapped.faults.find(f => f.source === 'ORTH;1:1;4:1' && f.property === 'm_Sprite');
    assert.ok(unmappedFault && unmappedFault.missing === 'asset:comp_edit_k',
      `expected missing asset:comp_edit_k fault instead of prefab aliasing; got ${JSON.stringify(unmapped.faults)}`);

    // 2. With BOTH bare comp_edit_k (prefab) AND asset:comp_edit_k (sprite), both Reduction & Lowering succeed independently
    const mappedPairs = [...basePairs, ['asset:comp_edit_k', '', spriteAsset, '']];
    const mapped = dispatch({
      command: 'sync', project: wOrth.proj, work: wOrth.work, docs: [wOrth.doc],
      pairs: [mappedPairs], made: [outerAnchor, editAnchor, hostRoot], refresh: true,
    });
    assert.equal(mapped.ok, true, mapped.error);
    assert.ok(mapped.pairs.some(p => p[0] === 'ORTH;1:2' && p[1] === editAnchor),
      'StandaloneEdit must keep its editAnchor pairing');
    const spriteLeaf = mapped.leaves.find(l => l.at === 'ORTH;1:1;4:1' && l.pair[3] === 'm_Sprite');
    assert.deepEqual(spriteLeaf?.value, { $ref: '21300000', guid: SPRITE_GUID, type: '3' },
      `expected Sprite asset write; got ${JSON.stringify(spriteLeaf)}`);

    // 3. fieldsOf exposes orthogonal Node-level components (prefabGo) AND Value-level asset: (spriteAsset) on 1:2, plus displayValue
    const standaloneFields = dispatch({
      command: 'fields', project: wOrth.proj, work: wOrth.work, docs: [wOrth.doc],
      pairs: [mappedPairs], node: '1:2', refresh: true,
    });
    assert.equal(standaloneFields.ok, true, standaloneFields.error);
    assert.equal(standaloneFields.components?.key, 'comp_edit_k');
    assert.equal(standaloneFields.components?.unity, prefabGo);
    const compField = standaloneFields.fields.find(f => f.path === 'componentId');
    assert.equal(compField?.displayValue, 'Btn_Icon (Btn_Icon_Edit)');
    assert.equal(compField?.refs?.[0]?.key, 'asset:comp_edit_k');
    assert.equal(compField?.refs?.[0]?.label, 'Btn_Icon (Btn_Icon_Edit)');
    assert.equal(compField?.refs?.[0]?.rows?.[0]?.[2], spriteAsset);
  } finally { wOrth.done(); }
});

const imageWorld = () => {
  const HOST = Hx(0x120), HASH = 'abcdef0123456789abcdef0123456789abcdef01';
  const IMG_SCRIPT = 'fe87c0e1cc204ed48ad3b37840f39efc';
  const root = gidX(1, HOST, 500), pic = gidX(1, HOST, 300), picImg = gidX(1, HOST, 302), otherPic = gidX(1, HOST, 400);
  const imageGo = (id, rt, comp, name, father) => [
    `--- !u!1 &${id}`, 'GameObject:', `  m_Name: ${name}`, '  m_Component:',
    `  - component: {fileID: ${rt}}`, `  - component: {fileID: ${comp}}`,
    `--- !u!224 &${rt}`, 'RectTransform:', `  m_GameObject: {fileID: ${id}}`, `  m_Father: {fileID: ${father}}`, '  m_Children: []',
    `--- !u!114 &${comp}`, 'MonoBehaviour:', `  m_GameObject: {fileID: ${id}}`,
    `  m_Script: {fileID: 11500000, guid: ${IMG_SCRIPT}, type: 3}`, '  m_Sprite: {fileID: 0}',
  ].join('\n');
  const yaml = [goY({ id: 500, name: 'Host', rt: 501, children: [301, 401] }), imageGo(300, 301, 302, 'Pic', 501), imageGo(400, 401, 402, 'OtherPic', 501)].join('\n');
  const w = world({
    fileKey: 'IMGD',
    files: { 'ImgHost.prefab': [HOST, yaml] },
    page: [nodeD('1:0', 'FRAME', 'Host', { children: [nodeD('1:1', 'RECTANGLE', 'Pic', {
      fillPaints: [{ type: 'IMAGE', scaleMode: 'FILL', image: { hash: HASH } }],
    })] })],
  });
  const design = JSON.parse(fs.readFileSync(w.doc, 'utf8'));
  design.images = { [HASH]: `images/${HASH}.png` };
  fs.writeFileSync(w.doc, JSON.stringify(design));
  const sourcePath = path.join(path.dirname(w.doc), 'images', `${HASH}.png`);
  fs.mkdirSync(path.dirname(sourcePath), { recursive: true });
  fs.writeFileSync(sourcePath, Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  const def = JSON.parse(fs.readFileSync(new URL('../unity/Templates/default.json', import.meta.url), 'utf8')).pairs;
  const baseRecords = [['IMGD;1:0', '', root, ''], ['IMGD;1:1', '', pic, '']];
  const tables = (rows = []) => [rows, def];
  const sync = (opts = {}) => {
    const a = dispatch({
      command: 'sync', project: w.proj, work: w.work, docs: [w.doc],
      pairs: opts.pairs ?? tables(), records: opts.records ?? baseRecords, made: [], refresh: true,
      ...(opts.generated ? { generated: opts.generated } : {}),
    });
    assert.equal(a.ok, true, a.error);
    return a;
  };
  const writeGenerated = (assetPath, guid, textureType, spriteMode = 1) => {
    const file = path.join(w.proj, assetPath);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    fs.writeFileSync(`${file}.meta`, `fileFormatVersion: 2\nguid: ${guid}\ntextureType: ${textureType}\nspriteMode: ${spriteMode}\n`);
  };
  const spriteOf = a => a.leaves.find(l => l.pair?.[3] === 'm_Sprite')?.value?.layers?.find(x => x.type === 'IMAGE')?.sprite;
  return { ...w, HASH, root, pic, picImg, otherPic, baseRecords, tables, sync, sourcePath, writeGenerated, spriteOf };
};

test('image defaults: owned image fills materialize once, bind explicitly, and never overwrite pre-existing assets', () => {
  {
    const w = imageWorld();
    try {
      const assetPath = `Assets/Roundtrip/Generated/Images/${w.HASH}.png`;
      const before = w.sync();
      assert.deepEqual(before.imageAssets, [{ hash: w.HASH, sourcePath: w.sourcePath, assetPath }]);
      assert.equal(before.imageAssets[0].kind, undefined);
      assert.ok(!before.ops.some(o => o.kind === 'write-image'));
      assert.equal(w.spriteOf(before), null);

      const custom = w.sync({ generated: 'Assets/CustomGen' });
      assert.equal(custom.imageAssets?.[0]?.assetPath, `Assets/CustomGen/Images/${w.HASH}.png`);

      const guid = Hx(0x121);
      w.writeGenerated(assetPath, guid, 8, 1);
      const after = w.sync();
      assert.ok(!after.imageAssets?.length);
      assert.deepEqual(w.spriteOf(after), { $ref: '21300000', guid, type: '3' });
    } finally { w.done(); }
  }

  {
    const w = imageWorld();
    try {
      const bound = Hx(0x122), boundRef = gidX(1, bound, 21300000);
      const a = w.sync({ pairs: w.tables([[`image:${w.HASH}`, '', boundRef, '']]) });
      assert.ok(!a.imageAssets?.length);
      assert.deepEqual(w.spriteOf(a), { $ref: '21300000', guid: bound, type: '3' });
    } finally { w.done(); }
  }

  {
    const w = imageWorld();
    try {
      const assetPath = `Assets/Roundtrip/Generated/Images/${w.HASH}.png`;
      w.writeGenerated(assetPath, Hx(0x123), 8, 1);
      const rows = [
        ['IMGD;1:0', '', w.root, ''],
        ['IMGD;1:1', '', w.pic, ''],
        ['IMGD;1:1', 'fillPaints', w.picImg, 'm_Sprite'],
      ];
      const a = w.sync({ pairs: w.tables(rows), records: [] });
      assert.ok(!a.imageAssets?.length);
      assert.equal(w.spriteOf(a), null);
    } finally { w.done(); }
  }

  {
    const w = imageWorld();
    try {
      const assetPath = `Assets/Roundtrip/Generated/Images/${w.HASH}.png`;
      w.writeGenerated(assetPath, Hx(0x124), 0, 1);
      const a = w.sync();
      assert.ok(!a.imageAssets?.length);
      assert.equal(w.spriteOf(a), null);
    } finally { w.done(); }
  }

  {
    const w = imageWorld();
    try {
      const rows = [
        ['IMGD;1:0', '', w.root, ''],
        ['IMGD;1:1', '', w.otherPic, ''],
        ['IMGD;1:1', 'fillPaints', w.picImg, 'm_Sprite'],
      ];
      const a = w.sync({ pairs: w.tables(rows) });
      assert.ok(!a.imageAssets?.length);
      assert.equal(w.spriteOf(a), null);
    } finally { w.done(); }
  }
});
