import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createPrefabResolver, readPrefab } from '../shell/recipes/read-prefab.mjs';
import { childrenOf, fileModel } from '../backend/unity/unityfile.mjs';
import { expandNested, parsePrefab } from '../backend/unity/view.mjs';

const A = 'a'.repeat(32), B = 'b'.repeat(32), C = 'c'.repeat(32), script = 'd'.repeat(32);
const fieldTypes = { [script]: { packed: 'int[]' } };
const ref = id => `{fileID: ${id}}`;
const asset = (id, guid) => `{fileID: ${id}, guid: ${guid}, type: 3}`;
const go = (id, rt, parent, children = [], parts = []) => `--- !u!1 &${id}
GameObject:
  m_Name: Node${id}
  m_IsActive: 1
  m_Component:
${[rt, ...parts].map(i => '  - component: ' + ref(i)).join('\n')}
--- !u!224 &${rt}
RectTransform:
  m_GameObject: ${ref(id)}
  m_Father: ${ref(parent)}
  m_Children:${children.length ? '\n' + children.map(i => '  - ' + ref(i)).join('\n') : ' []'}
  m_AnchoredPosition: {x: -2, y: 5}
  m_SizeDelta: {x: 40, y: 10}
`;

const base = go(10, 11, 0, [21, 31], [12, 13, 14]) + go(20, 21, 11, [41]) + go(30, 31, 11) + go(40, 41, 21)
  + `--- !u!114 &12
MonoBehaviour:
  m_GameObject: ${ref(10)}
  m_Script: ${asset(11500000, 'f4688fdb7df04437aeb418b961361dc5')}
  m_text: 001
  m_fontSize: 18
--- !u!114 &13
MonoBehaviour:
  m_GameObject: ${ref(10)}
  m_Script: ${asset(11500000, script)}
  packed: 0000000001000000
  colorSource: ${asset(123, C)}
  peer: ${ref(12)}
  grandchild: ${ref(40)}
  empty: []
  rows:
  - name: One
    target: ${ref(11)}
--- !u!95 &14
Animator:
  m_GameObject: ${ref(10)}
  m_Enabled: 1
`;
function instance(id, guid, parent, mods = [], records = '') {
  const overrides = mods.map(([target, path, value, object = ref(0), src = guid]) =>
    `    - target: ${asset(target, src)}
      propertyPath: ${path}
      value: ${value}
      objectReference: ${object}`);
  return `--- !u!1001 &${id}
PrefabInstance:
  serializedVersion: 2
  m_Modification:
    serializedVersion: 3
    m_TransformParent: ${ref(parent)}
    m_Modifications:${overrides.length ? '\n' + overrides.join('\n') : ' []'}
${records}  m_SourcePrefab: ${asset(100100000, guid)}
`;
}
const stripped = (id, pi, type, target, guid = A) => `--- !u!${type} &${id} stripped
${{ 1: 'GameObject', 224: 'RectTransform', 114: 'MonoBehaviour' }[type]}:
  m_CorrespondingSourceObject: ${asset(target, guid)}
  m_PrefabInstance: ${ref(pi)}
`;
const resolvePrefab = guid => guid === A ? base : undefined;
const read = (text, options) => readPrefab(text, { resolvePrefab, fieldTypes, ...options });
const custom = node => node.parts['MonoBehaviour:' + script];
const childNames = (host, transform = host.rootTransform) =>
  host.objects.get(transform).members.m_Children.map(({ $ref }) => {
    const go = host.objects.get($ref).members.m_GameObject.$ref;
    return host.objects.get(go).members.m_Name;
  });
const placement = (id, index, parent = 11) => [
  '    - targetCorrespondingSourceObject: ' + asset(parent, A),
  '      insertIndex: ' + index, '      addedObject: ' + ref(id), '',
].join('\n');

test('two instances have separate IDs, values and reference namespaces, in parent child order', () => {
  const text = go(1, 2, 0, [778, 888])
    + instance(1000, A, 2, [[10, 'm_IsActive', 0], [10, 'm_Name', '007'], [11, 'm_AnchoredPosition.y', -6],
      [12, 'm_text', '0001'], [12, 'm_fontSize', '22.5'], [13, 'colorSource', ''], [13, 'peer', '', ref(777)]])
    + stripped(888, 1000, 224, 11)
    + instance(2000, A, 2, [[13, 'colorSource', '', asset(456, B)]])
    + stripped(777, 2000, 1, 10) + stripped(778, 2000, 224, 11);
  let calls = 0;
  const { nodes } = read(text, { resolvePrefab: guid => { calls++; return resolvePrefab(guid); } });
  assert.equal(calls, 1);
  // Expected IDs are explicit stand-ins, or the 63-bit XOR when absent.
  assert.deepEqual(nodes.map(n => [n.id, n.parent, n.order]), [
    ['1', null, 0], ['777', '1', 0], ['1988', '777', 0], ['2040', '1988', 0], ['1998', '777', 1],
    ['994', '1', 1], ['1020', '994', 0], ['960', '1020', 0], ['1014', '994', 1],
  ]);
  const [, first, , , , second] = nodes;
  assert.equal(first.parts.TMP.m_text, '001');
  assert.equal(first.parts.TMP.m_fontSize, 18);
  assert.equal(first.attrs.active, true);
  assert.equal(first.parts.TMP.m_GameObject.fileID, '777');
  assert.equal(custom(first).peer.fileID, first.parts.TMP.$fileID);
  assert.deepEqual(custom(first).colorSource, { fileID: '456', guid: B, type: 3 });
  assert.equal(second.attrs.name, '007');
  assert.equal(second.attrs.active, false);
  assert.equal(second.parts.TMP.m_text, '0001');
  assert.equal(second.parts.TMP.m_fontSize, 22.5);
  assert.deepEqual(second.parts.RectTransform.m_AnchoredPosition, { x: -2, y: -6 });
  assert.equal(second.parts.RectTransform.m_Father.fileID, '2');
  assert.deepEqual(custom(second).colorSource, { fileID: '0' });
  assert.equal(custom(second).peer.fileID, '777');
  assert.equal(custom(second).rows[0].target.fileID, '888');
  assert.equal(custom(first).rows[0].target.fileID, '778');
  assert.equal(JSON.stringify(read(text).nodes), JSON.stringify(nodes));
});

test('a variant can override a nested source by scoped origin, derived ID or explicit alias', () => {
  const mid = instance(1000, A, 0, [[12, 'm_text', 'first'], [10, 'm_Name', 'variant']])
    + stripped(777, 1000, 1, 10);
  const top = instance(3000, B, 0, [[777, 'm_Name', 'final'], [12, 'm_text', 'false', ref(0), A],
    [996, 'm_fontSize', 29]]);
  const options = { resolvePrefab: id => id === B ? mid : resolvePrefab(id) };
  const [root] = read(top, options).nodes;
  assert.equal(root.id, '2225');
  assert.equal(root.attrs.name, 'final');
  assert.equal(root.parts.TMP.m_text, 'false');
  assert.equal(root.parts.TMP.m_fontSize, 29);
  assert.equal(root.parts.TMP.m_GameObject.fileID, root.id);
  const named = read(top, { ...options, assetName: 'Renamed' }).nodes[0];
  assert.equal(named.attrs.name, 'Renamed');
  assert.equal(named.attrs.m_Name, 'final');
  const pair = go(1, 2, 0, [888, 889]) + instance(1000, A, 2) + instance(2000, A, 2)
    + stripped(888, 1000, 224, 11) + stripped(889, 2000, 224, 11);
  assert.throws(() => read(instance(3000, B, 0, [[12, 'm_text', 'bad', ref(0), A]]),
    { resolvePrefab: id => id === B ? pair : resolvePrefab(id), onUnusedOverride: () => {} }), /ambiguous m_text/);
});

test('nested readers agree on source targets and redirects while preserving host identity and scalar types', () => {
  const middle = instance(1000, A, 0, [[13, 'peer', '', ref(777)]]) + stripped(777, 1000, 1, 10);
  const top = instance(3000, B, 0, [
    [10, 'm_Name', '007', ref(0), A], [12, 'm_fontSize', 27, ref(0), A],
    [13, 'rows.Array.data[0].target', '', ref(778), A],
  ], '    m_RemovedComponents:\n    - ' + asset(14, A) + '\n') + stripped(778, 3000, 1, 10, A);
  const [root] = read(top, { resolvePrefab: id => id === B ? middle : resolvePrefab(id) }).nodes;
  const mid = expandNested(parsePrefab(middle), id => id === A && parsePrefab(base));
  const host = expandNested(parsePrefab(top), id => id === B && mid);
  const member = id => host.objects.get(host.originMap.get(A + ':' + id))?.members;
  assert.equal(root.id, '778');
  assert.equal(host.rootGameObject, String(3000 ^ 1000 ^ 10));
  assert.equal(root.attrs.name, '007');
  assert.equal(member(10).m_Name, 7);
  assert.equal(root.parts.TMP.$fileID, host.originMap.get(A + ':12'));
  assert.equal(root.parts.TMP.m_fontSize, 27);
  assert.equal(member(12).m_fontSize, 27);
  assert.equal(root.parts.Animator, undefined);
  assert.equal(member(14), undefined);
  assert.equal(host.provenance.removed[0].targetFid, String(3000 ^ 1000 ^ 14));
  assert.equal(custom(root).peer.fileID, root.id);
  assert.equal(member(13).peer.$ref, host.rootGameObject);
  assert.equal(custom(root).rows[0].target.fileID, root.id);
  assert.equal(member(13).rows[0].target.$ref, host.rootGameObject);
  assert.equal(custom(root).colorSource.guid, C);
  assert.equal(member(13).colorSource.guid, C);
});

test('nested removals stay on the declaring sibling in either serialization order', () => {
  const middle = instance(1000, A, 0);
  const mid = expandNested(parsePrefab(middle), id => id === A && parsePrefab(base));
  const records = '    m_RemovedComponents:\n    - ' + asset(14, A)
    + '\n    m_RemovedGameObjects:\n    - ' + asset(20, A) + '\n';
  const first = instance(5000, B, 2, [], records) + stripped(778, 5000, 224, 11, A);
  const second = instance(6000, B, 2) + stripped(779, 6000, 224, 11, A);
  for (const siblings of [first + second, second + first]) {
    const top = go(1, 2, 0, [778, 779]) + siblings;
    const host = expandNested(parsePrefab(top), id => id === B && mid);
    assert.deepEqual(host.provenance.removed.map(r => [r.instance, r.targetFid]), [['5000', '4206'], ['5000', '4212']]);
    assert.equal(host.objects.has('4206'), false);
    assert.equal(host.objects.has('4212'), false);
    assert.equal(host.objects.get('5270').members.m_GameObject.$ref, '5266');
    assert.equal(host.objects.get('5260').members.m_Name, 'Node20');
    const { nodes } = read(top, { resolvePrefab: id => id === B ? middle : resolvePrefab(id) });
    assert.deepEqual(nodes.filter(n => n.parent === '1').map(n => [n.id, n.parts.Animator?.$fileID]),
      [['4202', undefined], ['5266', '5270']]);
    assert.deepEqual(nodes.filter(n => n.attrs.name === 'Node20').map(n => [n.id, n.parent]), [['5260', '5266']]);
  }
});

test('a missing source leaves an unresolved project instance but rejects offline materialization', () => {
  const text = instance(1000, B, 0);
  const host = expandNested(parsePrefab(text), () => undefined);
  assert.equal(host.objects.get('1000').members.m_SourcePrefab.guid, B);
  assert.equal(host.rootGameObject, '');
  assert.throws(() => read(text), /missing prefab dependency/);
});

test('remove a subtree and a component, insert local records, null removed references and replace one Animator', () => {
  const records = `    m_RemovedComponents:
    - ${asset(12, A)}
    m_RemovedGameObjects:
    - ${asset(20, A)}
    m_AddedGameObjects:
    - targetCorrespondingSourceObject: ${asset(11, A)}
      insertIndex: 0
      addedObject: ${ref(62)}
    m_AddedComponents:
    - targetCorrespondingSourceObject: ${asset(10, A)}
      insertIndex: -1
      addedObject: ${ref(63)}
`;
  const text = instance(1000, A, 0, [[12, 'm_text', 'removed']], records)
    + stripped(888, 1000, 224, 11) + stripped(889, 1000, 1, 10) + go(61, 62, 888)
    + `--- !u!95 &63
Animator:
  m_GameObject: ${ref(889)}
  m_Enabled: 0
`;
  const { nodes } = read(text);
  assert.deepEqual(nodes.map(n => [n.id, n.parent, n.order]), [
    ['889', null, 0], ['61', '889', 0], ['1014', '889', 1],
  ]);
  const root = nodes[0];
  assert.equal(root.parts.TMP, undefined);
  assert.equal(root.parts.Animator.$fileID, '63');
  assert.equal(root.attrs.m_Component.length, 3);
  assert.deepEqual(root.parts.RectTransform.m_Children.map(c => c.fileID), ['62', '1015']);
  assert.equal(custom(root).peer.fileID, '0');
  assert.equal(custom(root).grandchild.fileID, '0');
  assert.throws(() => read(text.replace('insertIndex: 0', 'insertIndex: 7')), /insertIndex/);
  assert.throws(() => read(text.replace('addedObject: {fileID: 62}', 'addedObject: {fileID: 63}')), /inconsistent m_Added/);
});

test('an added nested instance can precede an inherited child even when serialized first', () => {
  const text = instance(2000, A, 888) + stripped(777, 2000, 224, 11)
    + instance(1000, A, 0, [], `    m_AddedGameObjects:
    - targetCorrespondingSourceObject: ${asset(11, A)}
      insertIndex: 1
      addedObject: ${ref(777)}
`) + stripped(888, 1000, 224, 11);
  const { nodes } = read(text);
  assert.deepEqual(nodes.filter(n => n.parent === '994').map(n => [n.id, n.order]),
    [['1020', 0], ['2010', 1], ['1014', 2]]);
});

test('sync and expanded prefabs honor added child records across local and nested objects', () => {
  const prefab = parsePrefab(base, 'Base.prefab');
  const sourceOf = guid => guid === A ? prefab : undefined;
  // Same source and two append operations, deliberately opposite file order.
  const extra = instance(2000, A, 888, [[10, 'm_Name', 'Second']]) + stripped(777, 2000, 224, 11)
    + go(61, 62, 888) + instance(3000, A, 888, [[10, 'm_Name', 'First']]) + stripped(779, 3000, 224, 11);
  const additions = '    m_AddedGameObjects:\n' + placement(779, -1) + placement(62, 1) + placement(777, -1);
  for (const removed of [false, true]) {
    const records = (removed ? '    m_RemovedGameObjects:\n    - ' + asset(20, A) + '\n' : '') + additions;
    const text = extra + instance(1000, A, 0, [], records) + stripped(888, 1000, 224, 11);
    const expected = removed ? ['Node30', 'Node61', 'First', 'Second'] : ['Node20', 'Node61', 'Node30', 'First', 'Second'];
    const snapshot = read(text).nodes;
    assert.deepEqual(snapshot.filter(n => n.parent === snapshot[0].id).map(n => n.attrs.name), expected);
    const model = fileModel(text);
    const query = () => childrenOf(model, { object: '10', prefab: '1000' }, sourceOf).map(x => x.name);
    assert.deepEqual(query(), expected);
    assert.deepEqual(query(), expected, 'cached additions must survive another read');
    const expanded = expandNested(parsePrefab(text, 'Host.prefab'), sourceOf);
    assert.deepEqual(childNames(expanded), expected);
    const variant = expandNested(parsePrefab(instance(9000, B, 0), 'Variant.prefab'), guid => guid === B ? expanded : undefined);
    assert.deepEqual(childNames(variant), expected);
  }
});

test('added children stay scoped to their parent and unlisted children keep file order', () => {
  const prefab = parsePrefab(base, 'Base.prefab');
  const sourceOf = guid => guid === A ? prefab : undefined;
  const records = '    m_AddedGameObjects:\n' + placement(72, 0, 21) + placement(62, 1);
  const text = instance(1000, A, 0, [], records) + stripped(888, 1000, 224, 11) + stripped(889, 1000, 224, 21)
    + go(91, 92, 888) + go(71, 72, 889) + go(81, 82, 888) + go(61, 62, 888);
  const model = fileModel(text);
  const expanded = expandNested(parsePrefab(text, 'Host.prefab'), sourceOf);
  const check = (object, transform, expected) => {
    const sync = childrenOf(model, { object, prefab: '1000' }, sourceOf);
    assert.deepEqual(sync.map(x => x.name), expected);
    assert.deepEqual(childNames(expanded, transform), expected);
  };
  check('10', expanded.rootTransform, ['Node20', 'Node61', 'Node30', 'Node91', 'Node81']);
  check('20', expanded.objects.get(expanded.rootTransform).members.m_Children[0].$ref, ['Node71', 'Node40']);
});

test('preserve quoted Unity escapes, folded whitespace and blank lines in instance values', () => {
  for (const [value, expected] of [
    ['"\\u4E2D\\xB7\\U0001F600"', '中·😀'], ['"\\\\x42"', '\\x42'],
    ["'abc\n\n'", 'abc\n'], ['"a    \n        b"', 'a     b'], ['"a\\\n        b"', 'ab'],
    ['null', 'null'], ['1e3', '1e3'], ['', ''],
  ]) {
    const text = instance(1000, A, 0, [[12, 'm_text', value]])
      .replace('guid: ' + A + ', type: 3}', 'guid: ' + A + ',\n        type: 3}');
    assert.equal(read(text.replaceAll('\n', '\r\n')).nodes[0].parts.TMP.m_text, expected);
  }
});

test('array overrides keep explicit values and support only configured packed int fields', () => {
  const text = instance(1000, A, 0, [
    [13, 'packed.Array.data[0]', -2], [13, 'rows.Array.size', 2],
    [13, 'rows.Array.data[1].name', '0007'], [13, 'rows.Array.data[1].target', '', ref(994)],
    [13, 'empty.Array.size', 1], [13, 'empty.Array.data[0].title', 'Title'],
    [13, 'empty.Array.data[0].target', '', ref(994)],
  ]);
  const data = custom(read(text).nodes[0]);
  assert.equal(data.packed, 'feffffff01000000');
  assert.deepEqual(data.rows, [{ name: 'One', target: { fileID: '995' } }, { name: '0007', target: { fileID: '994' } }]);
  assert.deepEqual(data.empty, [{ title: 'Title', target: { fileID: '994' } }]);
  assert.throws(() => readPrefab(text, { resolvePrefab }), /fieldTypes/);
  assert.throws(() => read(instance(1000, A, 0, [[13, 'rows.Array.size', 3]])), /array size/);
  assert.throws(() => read(instance(1000, A, 0, [[13, 'empty.Array.size', 1]])), /uninitialized/);
  assert.throws(() => read(instance(1000, A, 0, [[13, 'rows.Array.data[1].name', 'x']])), /out of bounds/);
});

test('source errors, collisions, orphan strips and dangling links fail with context', () => {
  const text = instance(1000, A, 0);
  assert.throws(() => readPrefab(text), /resolvePrefab/);
  assert.throws(() => read(text, { resolvePrefab: () => undefined }), new RegExp('instance 1000 source ' + A + '.*missing prefab'));
  assert.throws(() => read(text, { guid: B, resolvePrefab: () => instance(2000, B, 0) }), /1000.*2000.*cyclic prefab/);
  assert.throws(() => read(instance(10, A, 0)), /collision 0/);
  assert.throws(() => read(text + stripped(100, 1000, 1, 11)), /inconsistent stripped/);
  assert.throws(() => read(text + stripped(100, 999, 1, 10)), /orphan stripped/);
  assert.throws(() => read(text + stripped(100, 1000, 1, 10) + stripped(101, 1000, 1, 10)), /repeated stripped/);
  assert.throws(() => read(instance(1000, A, 0, [[13, 'peer', '', ref(555)]])), /dangling local reference 555/);
  assert.throws(() => read(instance(1000, A, 0, [[11, 'm_Father', '', ref(1)]])), /structural override/);
  assert.throws(() => read(instance(1000, A, 0, [[13, '__proto__.test', 'oops']])), /invalid override/);
});

test('only an explicit diagnostic callback permits stale overrides and it cannot hide missing sources', () => {
  const text = instance(1000, A, 0, [[999, 'm_text', 'old'], [13, 'obsolete', 'x']],
    `    m_RemovedComponents:
    - ${asset(989, A)}
`);
  assert.throws(() => read(text), /removed component.*989/);
  const diagnostics = [];
  const opts = { onUnusedOverride: d => diagnostics.push(d) };
  const { nodes } = read(text, opts);
  assert.deepEqual(diagnostics.map(d => [d.instance, d.sourceGuid, d.target.fileID, d.propertyPath]), [
    ['1000', A, '989', 'm_RemovedComponents'], ['1000', A, '999', 'm_text'], ['1000', A, '13', 'obsolete'],
  ]);
  assert.equal(nodes[0].parts.TMP.m_text, '001');
  assert.equal(custom(nodes[0]).obsolete, undefined);
  assert.throws(() => read(instance(1000, B, 0), opts), /missing prefab dependency/);
  assert.throws(() => read(instance(1000, A, 0) + stripped(500, 1000, 1, 999), opts), /unresolved stripped/);
});

test('a reusable resolver indexes only explicit roots and never serves stale YAML or picks a duplicate', t => {
  const root = mkdtempSync(join(tmpdir(), 'fur-prefabs-'));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
  const lib = join(root, 'library');
  mkdirSync(lib);
  const file = join(lib, 'Base.prefab');
  writeFileSync(file, base);
  writeFileSync(file + '.meta', 'fileFormatVersion: 2\r\nguid: ' + A + '\r\n');
  const resolver = createPrefabResolver([root, lib]);
  assert.equal(resolver(B), undefined);
  assert.equal(resolver(A.toUpperCase()), base);
  const text = instance(1000, A, 0);
  const first = read(text, { resolvePrefab: resolver });
  writeFileSync(file, base.replace('m_text: 001', 'm_text: changed'));
  assert.equal(first.nodes[0].parts.TMP.m_text, '001');
  assert.equal(read(text, { resolvePrefab: resolver }).nodes[0].parts.TMP.m_text, 'changed');
  writeFileSync(join(root, 'Duplicate.prefab.meta'), 'guid: ' + A + '\n');
  assert.throws(() => createPrefabResolver(root), /duplicate prefab GUID/);
});
