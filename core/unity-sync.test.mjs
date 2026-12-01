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

// ---- sync regressions --------------------------------------------------------------------------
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

// Runs an engine through the editor's needs -> objects rounds; `store` answers object requests.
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
      [['awaits-create', 'U2;1:1;3:1'], ['underived', 'U2;1:1;3:0']]);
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
    // 7:2 has no counterpart (κ plans a create); its reference row names an explicit target.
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
  // Figma: Outer wraps an instance of Inner. Unity: Outer.prefab's root IS the Inner instance (one level fewer).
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
    assert.deepEqual(k.faults.filter(f => f.kind === 'underived').map(f => f.source), ['N2;1:1;4:1']);
  } finally { w.done(); }
});

// ---- ρ: an instance member is source + modifications − removed + added ---------------------------
// Unity names a member of a nested instance by its folded fileID; a host adds objects under a member
// through a stripped stand-in, and removes members in the instance's modification.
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
    // The member Badge (3:2) has no counterpart in Src.prefab; an earlier apply created 600 under the instance.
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
  // Leaf.prefab ← instanced by Mid.prefab (which adds Badge under the Leaf root) ← instanced by Host.prefab.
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
    // Figma's innermost master is the Leaf's; Unity's members are copies of Mid's copies of the Leaf's (δ⁺, two steps).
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

// ---- add through κ ----------------------------------------------------------------------------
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
    // A generated record looks like this: the component is known by its instance inside Host.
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

// ---- tree through κ ---------------------------------------------------------------------------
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

// An instance root derives like a member (Ax4).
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

// ---- fields through κ -------------------------------------------------------------------------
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

// ---- preview through κ ------------------------------------------------------------------------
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
