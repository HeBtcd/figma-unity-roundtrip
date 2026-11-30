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

// κ path (engine: 'reconcile') against the legacy kernel on a nested prefab instance.
const runBoth = (f, extraRows, made) => {
  const pairs = [[['DOC1;10:0', '', f.hostRoot, ''], ['DOC1;10:1', '', f.anchor, ''], ['btn', '', `GlobalObjectId_V1-1-${SRC}-1021-0`, ''],
    ['btn/3:1', '', `GlobalObjectId_V1-1-${SRC}-2710-0`, ''], ...extraRows], f.def];
  const run = engine => dispatch({ command: 'sync', project: f.proj, work: f.work, docs: [f.doc], pairs, made, refresh: true, engine });
  const key = l => JSON.stringify([l.at, l.pair, l.value, l.box ?? null]);
  const a = run('legacy'), b = run('reconcile');
  assert.equal(a.ok && b.ok, true, a.error ?? b.error);
  return { legacy: a.leaves.map(key).sort(), kappa: b.leaves.map(key).sort(), b };
};

test('κ sync: a generated prefab instance member derives its counterpart and lands the same leaves as legacy', () => {
  const f = fixture();
  try {
    const { legacy, kappa, b } = runBoth(f, [], [f.anchor, f.hostRoot]);
    assert.ok(kappa.length > 10, 'vacuous fixture');
    assert.deepEqual(kappa, legacy);
    assert.deepEqual(b.pairs.find(p => p[0] === 'DOC1;10:1;3:1')?.[2], 'derived');
  } finally { fs.rmSync(f.dir, { recursive: true, force: true }); }
});

test('κ sync: nothing lands on a brownfield (unowned) instance through type rows', () => {
  const f = fixture();
  try {
    const { legacy, kappa } = runBoth(f, [], []);
    assert.deepEqual(kappa, legacy);
    assert.deepEqual(kappa, []);
  } finally { fs.rmSync(f.dir, { recursive: true, force: true }); }
});

test('κ sync (Ax7): one leaf per slot, from the best-ranked row; legacy emitted one per matching row', () => {
  const f = fixture();
  try {
    const { legacy, kappa } = runBoth(f, [['btn/3:1', 'textData.characters', `GlobalObjectId_V1-1-${SRC}-1818-0`, 'm_text']], [f.anchor, f.hostRoot]);
    const only = (xs, ys) => xs.filter(x => !ys.includes(x));
    assert.deepEqual(only(kappa, legacy), []);
    const dropped = only(legacy, kappa).map(x => JSON.parse(x));
    assert.equal(dropped.length, 1);
    assert.equal(dropped[0][1][0], 'TEXT', 'the type row lost to the component-member row at the same slot');
    assert.ok(kappa.some(x => JSON.parse(x)[1][0] === 'btn/3:1' && JSON.parse(x)[1][2] === dropped[0][1][2]));
  } finally { fs.rmSync(f.dir, { recursive: true, force: true }); }
});
