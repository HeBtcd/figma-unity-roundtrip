import test from 'node:test';
import assert from 'node:assert/strict';
import { compose, translate } from './reconcile.mjs';

const declaration = { nodes: [{ id: 'root' }] };
const put = (set, rest = {}) => ({ id: 'root', attr: 'a', set, ...rest });
const clear = { id: 'root', attr: 'a', unset: true };
const rejected = (fragments, kind) => {
  const out = compose(fragments);
  assert.equal(out.tree, null);
  assert.ok(out.faults.some(f => f.kind === kind), JSON.stringify(out.faults));
  return out;
};

// No existing target or ownership. Instance and role provide identity. The
// characters, scale and contributing node ids can change independently.
function buttons(source, { scale }) {
  return source.flatMap(({ id, order, name, width, texts }) => {
    const body = id + '/body', label = id + '/label';
    return [
      { nodes: [{ id: body, order, parts: ['button'] }, { id: label, parent: body, parts: ['text'] }] },
      { nodes: [{ id: body, order, parts: ['box'] }], writes: [
        { id: body, attr: 'name', set: name },
        { id: body, part: 'button', attr: 'caption', set: { links: [{ $ref: { id: label, part: 'text' } }] } },
        { id: body, part: 'box', attr: 'width', set: width * scale, origins: [[id, 'width'], ['env', 'scale']] },
        { id: label, part: 'text', attr: 'value', set: texts.map(t => t.chars).join(' '),
          origins: texts.map(t => [t.id, 'chars']) },
      ] },
    ];
  });
}

test('One recipe splits roles, joins source text and keeps references scoped to each instance', () => {
  const first = { id: 'z', name: 'Button', order: 1, width: 30,
    texts: [{ id: 'L', chars: 'Play' }, { id: 'R', chars: 'now' }] };
  const second = { ...first, id: 'a', order: 2, texts: [{ id: 'T', chars: 'Close' }] };
  const out = translate([first, second], buttons, { scale: 2 });
  assert.deepEqual(out.faults, []);
  const nodes = out.tree.nodes;
  assert.equal(nodes.length, 4);
  assert.deepEqual(nodes.filter(n => n.parent === null).map(n => n.id), ['z/body', 'a/body']);
  for (const [id, value] of [['z', 'Play now'], ['a', 'Close']]) {
    const body = nodes.find(n => n.id === id + '/body');
    const label = nodes.find(n => n.id === id + '/label');
    assert.equal(body.attrs.name, 'Button');
    assert.equal(body.parts.box.width, 60);
    assert.deepEqual(body.parts.button.caption, { links: [{ $ref: { id: label.id, part: 'text' } }] });
    assert.equal(label.parent, body.id);
    assert.equal(label.parts.text.value, value);
  }
  assert.deepEqual(out.puts.find(p => p.v === 'Play now').by, [['L', 'chars'], ['R', 'chars']]);
  const changed = translate([{ ...first, texts: second.texts }], buttons, { scale: 0.5 });
  assert.equal(changed.tree.nodes.find(n => n.id === 'z/body').parts.box.width, 15);
  assert.equal(changed.tree.nodes.find(n => n.id === 'z/label').parts.text.value, 'Close');
});

test('Two independent recipes preserve visible content while losing source segmentation', () => {
  const textTree = strings => ({ nodes: strings.map((characters, order) => ({
    id: 't' + order, order, parent: null, attrs: { characters }, parts: {},
  })) });
  const forward = ({ nodes }) => [{
    nodes: [{ id: 'caption', parts: ['text'] }],
    writes: [{ id: 'caption', part: 'text', attr: 'value',
      set: nodes.map(n => n.attrs.characters).join(' '), origins: nodes.map(n => [n.id, 'characters']) }],
  }];
  const reverse = ({ nodes }) => [{
    nodes: [{ id: 't0' }],
    writes: [{ id: 't0', attr: 'characters', set: nodes[0].parts.text.value }],
  }];
  const single = textTree(['Play now']), split = textTree(['Play', 'now']);
  const target = translate(split, forward).tree;
  assert.deepEqual(target, translate(single, forward).tree);
  assert.equal(target.nodes[0].parts.text.value, 'Play now');
  // Only the serialized target tree crosses the boundary. No source or plan metadata.
  const restored = translate(JSON.parse(JSON.stringify(target)), reverse).tree;
  assert.deepEqual(restored, single);
  assert.notDeepEqual(restored, split);
  assert.deepEqual(translate(restored, forward).tree, target);
});

test('Partitions, explicit sibling order, forward and mutual references survive reordering', () => {
  const fs = [
    { writes: [put({ $ref: { id: 'child' } }), { id: 'child', attr: 'other', set: { $ref: { id: 'root' } } }] },
    { nodes: [{ id: 'child', parent: 'root', order: 3 }, { id: 'sibling', parent: 'root', order: 1 }] },
    declaration,
  ];
  const before = structuredClone(fs);
  const out = compose(fs);
  assert.deepEqual(out.tree.nodes.map(n => n.id), ['root', 'sibling', 'child']);
  assert.deepEqual(compose(fs.toReversed()), out);
  assert.deepEqual(compose([{ nodes: [...fs[1].nodes.toReversed(), ...declaration.nodes], writes: fs[0].writes.toReversed() }]), out);
  assert.deepEqual(fs, before);
});

test('Checking parents globally detects cycles, disagreement and missing parents', () => {
  const child = (id, parent) => ({ nodes: [{ id, parent }] });
  const cycle = [child('a', 'b'), child('b', 'c'), child('c', 'a')];
  const out = rejected([declaration, ...cycle], 'unreachable');
  assert.deepEqual(out.faults.map(f => f.node).sort(), ['a', 'b', 'c']);
  const conflict = [{ nodes: [{ id: 'a' }, { id: 'b' }] }, child('c', 'a'), child('c', 'b')];
  assert.deepEqual(rejected(conflict, 'conflict'), compose(conflict.toReversed()));
  rejected([declaration, { nodes: [{ id: 'root', order: 9 }] }], 'conflict');
  rejected([declaration, child('x', 'absent')], 'dangling');
});

test('Incomplete input or a failed rule blocks the tree even if another rule succeeds', () => {
  const ok = [declaration, { writes: [put(1)] }];
  const out = compose([...ok, { needs: ['z', 'a'] }, { needs: ['a'] }]);
  assert.equal(out.tree, null);
  assert.deepEqual(out.needs, ['a', 'z']);
  assert.deepEqual(out.faults, []);
  rejected([...ok, { faults: [{ kind: 'missing-asset' }] }], 'missing-asset');
  rejected([...ok, { writes: [put(1, { id: 'missing' })] }], 'dangling');
  rejected([...ok, { writes: [put(1, { part: 'missing' })] }], 'dangling');
  for (const addr of [{ id: 'missing' }, { id: 'root', part: 'missing' }]) {
    rejected([...ok, { writes: [put({ list: [{ $ref: addr }] })] }], 'unpaired-ref');
  }
});

test('Clear, null, omission and conflicting intent stay distinct', () => {
  const out = compose([declaration, { writes: [put(1, { rank: [1, 0] }), clear, put(null, { attr: 'nullable' })] }]);
  assert.deepEqual(out.tree.nodes[0].attrs, { nullable: null });
  assert.deepEqual(out.clears, [{ target: { seed: 'root' }, attr: 'a', by: [['root', 'a']] }]);
  assert.deepEqual(compose([declaration]).clears, []);
  rejected([declaration, { writes: [put(null), clear] }], 'conflict');
  const local = { writes: [put(1, { rank: [1, 0] }), put(2, { rank: [1, 0] })] };
  rejected([declaration, local], 'conflict');
  assert.equal(compose([declaration, local, { writes: [put(3)] }]).tree.nodes[0].attrs.a, 3);
});

test('Equivalent JSON effects produce a stable representative and preserve origins', () => {
  const writes = [put({ y: [-0], x: 1 }), put({ x: 1, y: [0] })];
  const a = compose([declaration, { writes }]);
  const b = compose([{ writes: writes.toReversed() }, declaration]);
  assert.deepEqual(a.tree.nodes[0].attrs.a, { x: 1, y: [0] });
  assert.deepEqual(a.puts[0].by, [['root', 'a'], ['root', 'a']]);
  assert.deepEqual(a, b);
  assert.equal(JSON.stringify(a), JSON.stringify(b));
});

test('Bad declarations, malformed writes and non-JSON values cannot become a valid tree', () => {
  assert.throws(() => compose({}), TypeError);
  assert.throws(() => compose([{ writes: {} }]), TypeError);
  for (const node of [null, { id: '' }, { id: 'x', parts: Array(1) }, { id: 'x', order: NaN }]) {
    rejected([{ nodes: [node] }], 'malformed');
  }
  for (const w of [null, { id: 'root', attr: 'a' }, put(1, { unset: true }), put(1, { unset: 'false' }),
    put(undefined), put({ nested: [Infinity] }), put(Array(1)), put(new Date(0)),
    put(1, { rank: Array(2) }), put(1, { rank: [0, NaN] }), put(1, { origins: [] }),
    put(1, { origins: Array(1) }), put(1, { origins: [Array(2)] })]) {
    rejected([declaration, { writes: [w] }], 'malformed');
  }
});
