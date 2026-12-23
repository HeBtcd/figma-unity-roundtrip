import test from 'node:test';
import assert from 'node:assert/strict';
import { check, fragmentsOf, node, ref, translate, translateFragments } from 'figma-unity-roundtrip/kernel';
import { compose, planFragments, translate as legacy } from 'figma-unity-roundtrip/core';
import { translateUI, toUnity } from 'figma-unity-roundtrip/ugui';

const mapping = (s, { policy, loss }) => {
  loss.push('segments');
  return node('root', 'Box', { view: { links: [{ label: ref('z') }], literal: 'z' } }, [
    node('z', 'Same', { text: { value: s.join(policy.separator) } }),
    node('a', 'Same', { view: { enabled: true } }),
  ]);
};
const fixture = { source: ['one', 'two'], direction: 'forward', policy: { separator: '-' } };
const run = extra => translate(mapping, { ...fixture, ...extra });
const previous = () => [
  { key: 'a', id: 'A', parts: { view: { enabled: false } }, parent: 'R' },
  { key: 'z', id: 'Z', parts: { text: { value: '' } }, parent: 'R' },
  { key: 'root', id: 'R', parent: null, parts: {} },
  { key: 'manual/pin', id: 'P', parent: 'Z', parts: { custom: { count: 0 } } },
];

test('a reusable rule emits stable preorder, not alphabetical order, and rebinds only references', () => {
  const old = previous(), before = structuredClone(old);
  const { nodes, loss } = run({ old });
  assert.deepEqual(nodes.map(n => [n.id, n.parent]), [['R', null], ['Z', 'R'], ['A', 'R'], ['P', 'Z']]);
  assert.deepEqual(nodes[0].parts.view, { links: [{ label: 'Z' }], literal: 'z' });
  assert.equal(nodes[1].parts.text.value, 'one-two');
  assert.deepEqual(loss, ['segments']);
  assert.deepEqual(old, before);
  assert.deepEqual(run({ old: nodes }), { nodes, loss });
});

test('claims precede arbitration and preserve falsy values; lower priority ties are provisional', () => {
  const edit = (rank, value) => ({ key: 'z', field: 'text.value', rank, value });
  const overrides = [edit(2, 'first'), edit(2, 'second')];
  const claims = [{ key: 'z', field: 'text.value' }, { key: 'a', field: 'view.enabled' }];
  assert.deepEqual(run({ overrides }), { error: 'CONFLICT' });
  const { nodes } = run({ old: previous(), claims, overrides });
  assert.equal(nodes[1].parts.text.value, '');
  assert.equal(nodes[2].parts.view.enabled, false);
  overrides.push(edit(1, 'winner'));
  assert.equal(run({ overrides }).nodes[1].parts.text.value, 'winner');
  assert.deepEqual(run({ overrides }), run({ overrides: overrides.toReversed() }));
  assert.deepEqual(run({ claims }), { error: 'ORPHAN' });
  assert.deepEqual(run({ overrides: [{ ...edit(1, 'bad'), key: 'root', field: 'view.links' }] }), { error: 'TARGET' });
});

test('duplicate logical keys, actual IDs and reuse of a removed ID are blocked', () => {
  const old = previous();
  old[0].id = 'Z';
  assert.deepEqual(run({ old }), { error: 'IDENTITY' });
  assert.deepEqual(run({ old: [{ key: 'removed', id: 'a' }] }), { error: 'IDENTITY' });
  assert.deepEqual(translate(() => node('x', '', {}, [node('x', '', {})]), fixture), { error: 'IDENTITY' });
});

test('unattached and cyclic manual children fail, with configurable ownership', () => {
  const old = previous();
  old[3].parent = 'missing';
  assert.deepEqual(run({ old }), { error: 'ORPHAN' });
  old[3].parent = 'P';
  assert.deepEqual(run({ old }), { error: 'ORPHAN' });
  old[3].key = 'custom';
  old[3].parent = 'R';
  assert.deepEqual(run({ old, isManual: row => row.key === 'custom' }).nodes.at(-1), old[3]);
});

test('missing nested refs and undeclared components fail instead of fabricating an ID', () => {
  for (const link of [ref('ghost'), ref('x', 'missing')]) {
    assert.deepEqual(translate(() => node('x', 'X', { self: { value: [link] } }), fixture), { error: 'LINK' });
  }
});

test('the same raw tree feeds physical planning before resolving component references', () => {
  const spec = node('x', 'X', { box: { link: ref('y', 'txt') } }, [node('y', 'Y', { txt: { value: 5 } })]);
  const raw = fragmentsOf(spec);
  assert.deepEqual(compose(raw).tree.nodes[0].parts.box.link, ref('y', 'txt'));
  const target = { nodes: [{ id: 'X', parts: { box: 'BX' } }, { id: 'Y', parent: 'X', parts: { txt: 'TY' } }] };
  const { plan, faults } = planFragments(raw, target, { records: [['x', 'X'], ['y', 'Y']] });
  assert.deepEqual(faults, []);
  assert.deepEqual(plan.puts.find(p => p.attr === 'link').v, { $ref: { node: 'TY' } });
});

test('independent reverse input validates the owner even when values coincide', () => {
  const source = [{ id: 'a', parts: {} }, { id: 'b', parts: {} },
    { id: 'x', parent: 'a', parts: { title: { value: 1 } } },
    { id: 'y', parent: 'b', parts: { title: { value: 1 } } }];
  const reverse = (_, { policy, read }) => {
    const t = read(policy, 'title', 'a');
    return node('a', 'A', {}, [node(t.id, 'Text', { value: t.parts.title.value })]);
  };
  const from = policy => translate(reverse, { source, direction: 'reverse', policy });
  assert.deepEqual(from('x').tree, { name: 'A', children: [{ name: 'Text', value: 1 }] });
  assert.deepEqual(from('y'), { error: 'LINK' });
  source.push(source[0]);
  assert.deepEqual(from('x'), { error: 'IDENTITY' });
});

test('only explicit rejections become data; mapping defects propagate', () => {
  assert.deepEqual(translate(() => check(false, 'BAD_INPUT'), fixture), { error: 'BAD_INPUT' });
  assert.throws(() => translate(() => { throw new Error('defect'); }, fixture), /defect/);
});

test('built-in and legacy fragment APIs share composition, sibling order and missing data diagnostics', () => {
  assert.equal(legacy, translateFragments);
  const source = { id: 'r', type: 'FRAME', children: [
    { id: 'z', type: 'FRAME', children: [{ id: 'c', type: 'TEXT' }] },
    { id: 'a', type: 'FRAME' },
  ] };
  const fragments = toUnity(source);
  assert.deepEqual(fragments.map(f => f.nodes[0].order), [0, 0, 0, 1]);
  const { tree, needs } = translateUI('figma-to-unity', source);
  assert.equal(tree, null);
  assert.deepEqual(needs, ['c.characters']);
});
