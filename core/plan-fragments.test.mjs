import test from 'node:test';
import assert from 'node:assert/strict';
import { compose, planFragments, reconcile } from './reconcile.mjs';

test('Insertion policy retains the marked path only. The legacy default still seals it', () => {
  const node = (id, extra) => ({ id, names: [{key:id,reach:'spec'}], ...extra });
  const nodes = [node('m'), node('mw',{parent:'m'}), node('ml',{parent:'mw'}),
    node('i',{proto:'m'}), node('wrapper',{parent:'i',from:'mw'}),
    node('leaf',{parent:'wrapper',from:'ml',inserted:true}),
    node('other',{parent:'i',from:'mw',order:2})];
  const args = [{ nodes }, {nodes:[{id:'U'},{id:'M'}]}, [[['m','','=M',''],['i','','^U','']]], {}];
  const original = reconcile(...args);
  assert.deepEqual(original.plan.creates.map(c=>c.seed).sort(), ['i','ml','mw']);
  const expanded = reconcile(...args,{insertions:true});
  assert.deepEqual(expanded.plan.creates.map(c=>c.seed).sort(), ['i','leaf','ml','mw','wrapper']);
  assert.ok(expanded.plan.absorbed.includes('other'));
  assert.deepEqual(original, reconcile(...args));
});

const mount = { id: 'mount' };
const U = { id: 'U', parent: 'mount', parts: { graphic: 'image' } };
const V = { id: 'V', parent: 'U', parts: { text: 'tmp' } };
const existing = { nodes: [mount, U, V] };
const ownership = { records: [['root', 'U'], ['label', 'V']] };
const fragment = {
  nodes: [{ id: 'root', parts: ['graphic'] }, { id: 'label', parent: 'root', parts: ['text'] }],
  writes: [
    { id: 'root', part: 'graphic', attr: 'link', set: { $ref: { id: 'label', part: 'text' } } },
    { id: 'label', part: 'text', attr: 'value', set: 'Play now', origins: [['L','chars'], ['R','chars']] },
  ],
};

test('One fragment can be built fresh, placed or updated without losing input identities', () => {
  const before = structuredClone(fragment);
  const fresh = compose([fragment]);
  assert.equal(fresh.tree.nodes.find(n => n.id === 'label').parts.text.value, 'Play now');
  const placed = planFragments([fragment], { nodes: [mount] }, {}, { root: 'mount' });
  assert.deepEqual(placed.faults, []);
  assert.equal(placed.plan.creates.length, 2);
  assert.deepEqual(placed.plan.puts.find(p => p.attr === 'link').v, { $ref: { seed: 'label', part: 'text' } });
  const update = planFragments([fragment], existing, ownership);
  assert.deepEqual(update.faults, []);
  assert.deepEqual(update.plan.creates, []);
  assert.deepEqual(update.plan.puts.find(p => p.attr === 'link').v, { $ref: { node: 'tmp' } });
  assert.deepEqual(update.plan.puts.find(p => p.attr === 'value').by, [['L', 'chars'], ['R', 'chars']]);
  assert.deepEqual(fragment, before);
});

test('Protection and unknown bindings remain distinct from clearing', () => {
  const claim = { ...ownership, claims: [['tmp', 'value']] };
  const held = planFragments([fragment], existing, claim);
  assert.deepEqual(held.plan.puts.map(p => p.attr), ['link']);
  assert.deepEqual(held.suppressed.map(s => [s.kind, s.source, s.attr]).sort(), [['claimed','L','chars'], ['claimed','R','chars']]);
  const wait = planFragments([fragment], { nodes: [mount,U,{ ...V,parts:null }], complete:false }, ownership);
  assert.deepEqual(wait.needs, ['V']);
  assert.equal(wait.plan, null);
  const clear = planFragments([{ nodes: fragment.nodes, writes: [{ id: 'label', part: 'text', attr: 'value', unset: true }] }], existing, ownership);
  assert.deepEqual(clear.plan.clears[0].target,{node:'tmp'});
});

test('Resolve aliases before ranking. Distinct logical slots can collapse onto one physical field', () => {
  const data = { nodes: [{id:'a'}, {id:'b'}], writes: [
    {id:'a',attr:'property',set:1}, {id:'b',attr:'property',set:2},
  ] };
  assert.equal(compose([data]).puts.length, 2);
  const owner = {records:[['a','U'],['b','U']]};
  const blocked = planFragments([data], existing, owner);
  assert.equal(blocked.plan, null);
  assert.deepEqual(blocked.faults,[{kind:'conflict',slot:{target:{node:'U'},attr:'property'}}]);
  data.writes[0].rank = [1,0];
  const winner = planFragments([data], existing, owner);
  assert.deepEqual(winner.plan.puts,[{target:{node:'U'},attr:'property',v:2,by:[['b','property']]}]);
  assert.equal(winner.suppressed[0].source,'a');
  assert.deepEqual(winner,planFragments([{...data,writes:data.writes.toReversed()}],existing,owner));
  data.writes = ['a','b'].map(id => ({id,attr:'property',set:{$ref:{id}}}));
  const alias = planFragments([data],existing,owner);
  assert.deepEqual(alias.plan.puts[0].v,{$ref:{node:'U'}});
  assert.equal(alias.plan.puts[0].by.length,2);
});

const anchors = result => {
  assert.deepEqual(result.faults, []);
  assert.deepEqual(result.needs, []);
  return Object.fromEntries(result.plan.creates.map(c => [c.seed, c.after]));
};

test('Roots sharing a mount follow the declared order and only use siblings at that mount', () => {
  const nodes = ['z', 'other', 'a', 'paired', 'last'].map((id, order) => ({ id, order }));
  const mounts = { z: 'mount', other: 'U', a: 'mount', last: 'mount' };
  const owned = { records: [['paired', 'U']] };
  const out = planFragments([{ nodes }], existing, owned, mounts);
  assert.deepEqual(anchors(out), { z: null, other: null, a: { seed: 'z' }, last: { node: 'U' } });
  assert.deepEqual(out, planFragments(nodes.toReversed().map(n => ({ nodes: [n] })), existing, owned, mounts));
  const moved = planFragments([{ nodes }], existing, owned, { ...mounts, paired: 'elsewhere' });
  assert.deepEqual(anchors(moved).last, { seed: 'a' });
});

test('Children can name a mount below the bound parent and follow siblings at the same physical mount', () => {
  const nodes = [{ id: 'root' }, ...['label', 'new', 'direct', 'next'].map((id, order) => ({ id, parent: 'root', order }))];
  const owned = { records: [['root', 'mount'], ['label', 'V']] };
  const mounts = { label: 'U', new: 'U', next: 'U' };
  const result = planFragments([{ nodes }], existing, owned, mounts);
  assert.deepEqual(anchors(result), { new: { node: 'V' }, direct: null, next: { seed: 'new' } });
  assert.deepEqual(Object.fromEntries(result.plan.creates.map(c => [c.seed, c.parent])), {
    new: { node: 'U' }, direct: { node: 'mount' }, next: { node: 'U' },
  });
});

test('Child mounts require a bound parent and a live target in its subtree', () => {
  const nodes = [{ id: 'root' }, { id: 'child', parent: 'root' }];
  const plan = (child, target = existing, owner = { records: [['root', 'U']] }) =>
    planFragments([{ nodes }], target, owner, { root: 'mount', child });
  const outside = plan('mount'), unresolved = plan('V', existing, {}), dead = plan('gone');
  const wait = plan('gone', { ...existing, complete: false });
  assert.deepEqual(outside.faults, [{ kind: 'conflict', source: 'child', targets: ['U', 'mount'] }]);
  assert.deepEqual(unresolved.faults, [{ kind: 'unplaced', source: 'child' }]);
  assert.deepEqual(dead.faults, [{ kind: 'dead-target', source: 'child', target: 'gone' }]);
  assert.deepEqual(wait.needs, ['gone']);
  for (const blocked of [outside, unresolved, dead, wait]) assert.equal(blocked.plan, null);
});

test('An existing child moved elsewhere cannot anchor an insertion, even under a fresh parent', () => {
  const nodes = [{ id: 'root' }, ...['first', 'label', 'next'].map((id, order) => ({ id, parent: 'root', order }))];
  const moved = { nodes: [mount, U, { ...V, parent: 'mount' }] };
  const expected = { first: null, next: { seed: 'first' } };
  assert.deepEqual(anchors(planFragments([{ nodes }], moved, ownership)), expected);
  const out = planFragments([{ nodes }], moved, { records: [['label', 'V']] }, { root: 'mount' });
  assert.deepEqual(anchors(out), { ...expected, root: null });
  assert.deepEqual(out.plan.pairs, [['label', 'V', 'record']]);
});

test('Aliases and reordered existing siblings cannot rewind insertion order', () => {
  const target = { nodes: [mount, { id: 'A', parent: 'mount', order: 0 }, { id: 'B', parent: 'mount', order: 1 }] };
  const nodes = ['b', 'x', 'alias', 'y', 'a', 'z'].map((id, order) => ({ id, order }));
  const owned = { records: [['a', 'A'], ['b', 'B'], ['alias', 'B']] };
  const mounts = { x: 'mount', y: 'mount', z: 'mount' };
  assert.deepEqual(anchors(planFragments([{ nodes }], target, owned, mounts)), {
    x: { node: 'B' }, y: { seed: 'x' }, z: { seed: 'y' },
  });
});

test('All two-mount partitions of a forest give the same sibling chains as fresh composition', () => {
  const nodes = [{ id: 'z', order: -1 }, { id: 'b' }, { id: 'a' }, { id: 'c', order: 2 },
    { id: 'inner', parent: 'z' }, { id: 'another', parent: 'z' }];
  const fresh = compose([{ nodes }]).tree.nodes;
  // The existing object "z" and the new logical root "z" are separate parents.
  const target = { nodes: [mount, { id: 'z' }] };
  for (let mask = 0; mask < 16; mask++) {
    const mounts = Object.fromEntries(nodes.slice(0, 4).map(({ id }, i) => [id, mask & (1 << i) ? 'mount' : 'z']));
    const out = planFragments([{ nodes }], target, {}, mounts);
    const after = anchors(out);
    for (const [parent, selected] of [
      [{ node: 'mount' }, fresh.filter(n => mounts[n.id] === 'mount')],
      [{ node: 'z' }, fresh.filter(n => mounts[n.id] === 'z')],
      [{ seed: 'z' }, fresh.filter(n => n.parent === 'z')],
    ]) {
      for (const [i, n] of selected.entries()) {
        assert.deepEqual(out.plan.creates.find(c => c.seed === n.id).parent, parent);
        assert.deepEqual(after[n.id], i ? { seed: selected[i - 1].id } : null);
      }
    }
    assert.deepEqual(out, planFragments([{ nodes: nodes.toReversed() }], target, {}, mounts));
  }
});

test('A declared part without writes is still required on an existing object', () => {
  const data = [{ nodes: [{ id: 'root', parts: ['graphic'] }] }];
  const owned = { records: [['root', 'U']] };
  const missing = planFragments(data, { nodes: [{ id: 'U', parts: {} }] }, owned);
  assert.equal(missing.plan, null);
  assert.deepEqual(missing.faults, [{ kind: 'missing-part', source: 'root', target: 'U', part: 'graphic' }]);
  const unknown = planFragments(data, { nodes: [{ id: 'U', parts: null }], complete: false }, owned);
  assert.equal(unknown.plan, null);
  assert.deepEqual(unknown.needs, ['U']);
  assert.deepEqual(unknown.faults, []);
  assert.ok(planFragments(data, existing, owned).plan);
});
