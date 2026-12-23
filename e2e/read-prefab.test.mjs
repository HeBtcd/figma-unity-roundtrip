import test from 'node:test';
import assert from 'node:assert/strict';
import { readPrefab } from '../shell/recipes/read-prefab.mjs';

const yaml = String.raw`%YAML 1.1
%TAG !u! tag:unity3d.com,2011:
--- !u!1 &8000000000000000001
GameObject:
  m_Component:
  - component: {fileID: 21}
  - component: {fileID: 22}
  m_Name: 007
  m_IsActive: 0
--- !u!224 &21
RectTransform:
  m_GameObject: {fileID: 8000000000000000001}
  m_Children: []
  m_Father: {fileID: 11}
  m_SizeDelta: {x: 80, y: 20}
--- !u!114 &22
MonoBehaviour:
  m_GameObject: {fileID: 8000000000000000001}
  m_Script: {fileID: 11500000, guid: f4688fdb7df04437aeb418b961361dc5, type: 3}
  m_text: 001
  m_fontSize: 24
--- !u!1 &10
GameObject:
  m_Component:
  - component: {fileID: 11}
  m_Name: Root
  m_IsActive: 1
--- !u!224 &11
RectTransform:
  m_GameObject: {fileID: 10}
  m_Children:
  - {fileID: 31}
  - {fileID: 21}
  m_Father: {fileID: 0}
--- !u!1 &30
GameObject:
  m_Component:
  - component: {fileID: 31}
  - component: {fileID: 32}
  m_Name: Icon
  m_IsActive: 1
--- !u!224 &31
RectTransform:
  m_GameObject: {fileID: 30}
  m_Children: []
  m_Father: {fileID: 11}
--- !u!114 &32
MonoBehaviour:
  m_GameObject: {fileID: 30}
  m_Script: {fileID: 11500000, guid: fe87c0e1cc204ed48ad3b37840f39efc, type: 3}
  m_Color: {r: 1, g: 0.25, b: 0, a: 1}
`;

test('prefab reader keeps text, raw component fields, hierarchy and sibling order', () => {
  const { nodes } = readPrefab(yaml);
  assert.deepEqual(nodes.map(n => [n.id, n.parent, n.order, n.attrs.name, n.attrs.active]), [
    ['10', null, 0, 'Root', true],
    ['30', '10', 0, 'Icon', true],
    ['8000000000000000001', '10', 1, '007', false],
  ]);
  assert.equal(nodes[1].parts.Image.m_Color.g, 0.25);
  const { RectTransform, TMP } = nodes[2].parts;
  assert.equal(TMP.$fileID, '22');
  assert.equal(TMP.m_text, '001');
  assert.equal(TMP.m_fontSize, 24);
  assert.equal(TMP.m_GameObject.fileID, nodes[2].id);
  assert.deepEqual(RectTransform.m_SizeDelta, { x: 80, y: 20 });
  assert.deepEqual(readPrefab(yaml.replaceAll('\n', '\r\n')).nodes, nodes);
});

test('prefab reader decodes quoted Unicode and keeps string-like values', () => {
  for (const [field, expected] of [['"\\u6309\\u94AE"', '按钮'], ['false', 'false'], ['null', 'null'], ['1e3', '1e3'], ['', '']]) {
    assert.equal(readPrefab(yaml.replace('m_text: 001', 'm_text: ' + field)).nodes[2].parts.TMP.m_text, expected);
  }
});

test('prefab reader folds single quoted values and preserves blank lines before a flush closing quote', () => {
  for (const [raw, value] of [["'x\n\n'", 'x\n'], ["'don''t\n    stop\n\n    now'", "don't stop\nnow"]]) {
    const r = readPrefab(yaml.replace('m_text: 001', 'm_text: ' + raw));
    assert.equal(r.nodes[2].parts.TMP.m_text, value);
    assert.equal(r.nodes[2].parts.TMP.m_fontSize, 24);
  }
  assert.throws(() => readPrefab(yaml.replace('m_text: 001', "m_text: 'unfinished")), /unterminated/);
});

test('prefab reader rejects unexpanded instances and inconsistent documents', () => {
  assert.throws(() => readPrefab(yaml + '--- !u!1001 &42\nPrefabInstance:\n'), /template/);
  assert.throws(() => readPrefab(yaml.replace('&21', '&21 stripped')), /stripped/);
  assert.throws(() => readPrefab(yaml.replace('&21', '&31')), /duplicate/);
  assert.throws(() => readPrefab(yaml.replace('m_Father: {fileID: 11}', 'm_Father: {fileID: 42}')), /inconsistent child/);
  assert.throws(() => readPrefab(yaml.replace('component: {fileID: 21}', 'component: {fileID: 19}')), /dangling/);
  assert.throws(() => readPrefab(yaml.replace('m_text: 001', 'm_text: |-\n    a')), /block text/);
});

test('prefab reader preserves explicitly quoted custom MonoBehaviour string scalars', () => {
  const custom = yaml.replace(
    '  - component: {fileID: 32}',
    '  - component: {fileID: 32}\n  - component: {fileID: 99}',
  ) + String.raw`--- !u!114 &99
MonoBehaviour:
  m_GameObject: {fileID: 30}
  m_Script: {fileID: 11500000, guid: aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa, type: 3}
  code: "00123"
  flag: 'true'
  emptyNull: "null"
  rawCount: 42
  rawBool: true
`;
  const { nodes } = readPrefab(custom);
  const mb = nodes[1].parts['MonoBehaviour:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'];
  assert.equal(mb.code, '00123');
  assert.equal(mb.flag, 'true');
  assert.equal(mb.emptyNull, 'null');
  assert.equal(mb.rawCount, 42);
  assert.equal(mb.rawBool, true);
});
