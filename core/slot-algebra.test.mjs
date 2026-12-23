import test from 'node:test';
import assert from 'node:assert/strict';
import { collect, finish, joinSlots, reconcile, resolveSlots } from './reconcile.mjs';

const target = { node: 't' };
const c = (id, intent, rank = [0, 0], fromInherited = false) =>
  ({ target, attr: 'x', rank, intent, by: [id, 'field'], fromInherited });

test('A slot is a bag. Check every pair of partitions against pairwise dominance', () => {
  const universe = [
    c('a', { set: 10 }, [1, 0]), c('b', { set: 20 }, [1, 0]),
    c('c', { set: 30 }, [0, 2]), c('d', 'unset', [0, 2]),
    c('e', 'unset', [0, 0], true),
  ];
  const subsets = Array.from({ length: 2 ** universe.length }, (_, mask) => universe.filter((_, i) => mask & (1 << i)));
  const better = (x, y) => x.fromInherited !== y.fromInherited ? !x.fromInherited :
    x.rank[0] !== y.rank[0] ? x.rank[0] < y.rank[0] : x.rank[1] < y.rank[1];
  assert.deepEqual(resolveSlots(joinSlots()), { puts: [], clears: [], faults: [], suppressed: [] });
  for (const xs of subsets) for (const ys of subsets) {
    const all = xs.concat(ys);
    const top = all.filter(x => !all.some(y => better(y, x)));
    const out = resolveSlots(joinSlots(xs, ys));
    assert.deepEqual(out, resolveSlots(joinSlots(ys, xs)));
    assert.equal(out.suppressed.length, all.length - top.length);
    const conflict = new Set(top.map(x => x.intent === 'unset' ? 'clear' : x.intent.set)).size > 1;
    assert.equal(out.faults.length, Number(conflict));
    if (conflict || !top.length) {
      assert.deepEqual([out.puts, out.clears], [[], []]);
    } else {
      const winner = { target, attr: 'x', by: top.map(x => x.by).sort() };
      const clear = top[0].intent === 'unset';
      assert.deepEqual(out.puts, clear ? [] : [{ ...winner, v: top[0].intent.set }]);
      assert.deepEqual(out.clears, clear ? [winner] : []);
    }
  }
});

test('Retain multiple origins, inheritance and shadow diagnostics across regrouping', () => {
  const origins = [['a', 'width'], ['b', 'factor']];
  const xs = [{ ...c('calc', { set: { x: 4, y: 5 } }), origins }];
  const ys = [c('c', { set: { y: 5, x: 4 } }), c('d', 'unset', [0, 0], true)];
  const zs = [{ ...c('alt', 'unset', [0, 1]), origins }];
  const out = resolveSlots(joinSlots(xs, joinSlots(ys, zs)));
  assert.deepEqual(out, resolveSlots(joinSlots(joinSlots(xs, ys), zs)));
  const by = [...origins, ['c', 'field']];
  assert.deepEqual(out.puts, [{ target, attr: 'x', v: { x: 4, y: 5 }, by }]);
  assert.equal(out.suppressed.length, 3);
  assert.deepEqual(out.suppressed.find(s => s.kind === 'inherited'),
    { kind: 'inherited', source: 'd', attr: 'field', target, tattr: 'x', rank: [0, 0] });
  for (const [source, attr] of origins) assert.deepEqual(out.suppressed.find(s => s.source === source),
    { kind: 'shadowed', source, attr, target, tattr: 'x', rank: [0, 1], winnerRank: [0, 0], by });
});

test('Claims precede collection. Full target effects can replace equal raw values before adjudication', () => {
  const source = { nodes: ['a', 'b'].map(id => ({
    id, names: [{ key: id, reach: 'spec' }], facts: { first: { set: 0 } },
  })) };
  const rows = source.nodes.flatMap(({ id }) => [[id, '', '=t', ''], [id, 'first', '.', 'x'], [id, 'first', '.', 'held']]);
  rows.push(['a', 'first', '.', 'x']);
  const args = [source, { nodes: [{ id: 't' }] }, [rows], { claims: [['t', 'held']] }];
  const batch = collect(...args);
  assert.equal(batch.candidates.length, 3);
  assert.equal(batch.suppressed.filter(s => s.kind === 'claimed').length, 2);
  const legacy = reconcile(...args);
  assert.deepEqual(legacy.plan.puts[0].by, [['a', 'first'], ['a', 'first'], ['b', 'first']]);
  const converted = finish({ ...batch, candidates: batch.candidates.map(x =>
    ({ ...x, intent: { set: [0, x.by[0] === 'a' ? 1 : -1] } })) });
  assert.deepEqual(converted.plan.puts, []);
  assert.deepEqual(converted.faults, [{ kind: 'conflict', slot: { target, attr: 'x' } }]);
  assert.deepEqual(finish(batch), legacy);
});
