// Laws of the reconciliation kernel κ (AGENTS.md "Reconciliation algebra", Ax2–Ax9).
// Domain-free: every world here is generated from opaque labels. Each law names its axiom,
// runs on seeded random worlds, and counts the cases that make it non-vacuous.
// This file is a guard: change it only in a guard-only commit (AGENTS.md "Hard constraints").
import test from 'node:test';
import assert from 'node:assert/strict';
import { reconcile, canon } from './reconcile.mjs';

const TRIALS = 300;

// ---- seeded generation ---------------------------------------------------------------------

const rng = seed => () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const int = (r, n) => Math.floor(r() * n);
const pick = (r, xs) => xs[int(r, xs.length)];
const chance = (r, p) => r() < p;
const shuffle = (r, xs) => { const a = [...xs]; for (let i = a.length - 1; i > 0; i--) { const j = int(r, i + 1); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const forAll = (name, seed, body) => { for (let i = 0; i < TRIALS; i++) { try { body(rng(seed * 7919 + i), i); } catch (e) { e.message = `${name}, trial ${i} (seed ${seed}): ${e.message}`; throw e; } } };

const ATTRS = ['a1', 'a2', 'a3'];
const TATTRS = ['b1', 'b2'];
const PARTS = ['pa', 'pb'];
const TYPES = ['A', 'B', 'C'];

// A brownfield world. Target: master trees (assets), a scene holding copies of masters and
// hand-built nodes. Source: masters mirroring the target masters, a scene with instances
// (derived members) and plain nodes. Derivation is realistic: masters hold no instances, and
// each master member appears once per instance.
function world(r) {
  const T = [], S = [];
  const tNode = (id, parent, order, from = null) => { const n = { id, parent, order, from, parts: {} }; T.push(n); return n; };
  const withParts = n => { for (const p of PARTS) if (chance(r, 0.4)) n.parts[p] = `${n.id}#${p}`; return n; };
  const masters = [];
  for (let i = 0, nm = 1 + int(r, 3); i < nm; i++) {
    const members = [withParts(tNode(`tm${i}`, null, 0))];
    for (let j = 0, nk = 1 + int(r, 3); j < nk; j++) members.push(withParts(tNode(`tm${i}.${j}`, pick(r, members).id, j + 1)));
    masters.push(members);
  }
  tNode('tscene', null, 0);
  const tInstances = masters.map(() => []);
  let order = 1;
  for (let i = 0; i < masters.length; i++) for (let k = 0, n = int(r, 3); k < n; k++) {
    const id = `ti${i}.${k}`;
    const map = new Map();
    for (const m of masters[i]) {
      const cid = m.id === `tm${i}` ? id : `${id}/${m.id}`;
      map.set(m.id, cid);
      const c = tNode(cid, m.parent === null ? 'tscene' : map.get(m.parent), m.parent === null ? order++ : m.order, m.id);
      for (const p of Object.keys(m.parts)) c.parts[p] = `${cid}#${p}`;
    }
    tInstances[i].push(id);
  }
  for (let k = 0, n = 1 + int(r, 3); k < n; k++) withParts(tNode(`tx${k}`, chance(r, 0.3) && k ? `tx${k - 1}` : 'tscene', order++));
  if (tInstances.flat().length && chance(r, 0.3)) tNode('tadd', `${pick(r, tInstances.flat())}`, 99); // artist-added child

  const sNode = (id, parent, order, from = null) => { const n = { id, parent, order, from, names: [{ key: `k:${id}`, reach: 'spec' }], facts: {} }; S.push(n); return n; };
  const rows = [[], [], []];
  const pairRow = (s, t) => rows[0].push([`k:${s}`, '', `=${t}`, '']);
  for (let i = 0; i < masters.length; i++) {
    const map = new Map();
    for (const m of masters[i]) {
      const id = m.id.replace(/^tm/, 'sm');
      map.set(m.id, id);
      sNode(id, m.parent === null ? null : map.get(m.parent), m.order);
      if (m.parent === null || chance(r, 0.85)) pairRow(id, m.parent !== null && chance(r, 0.2) ? pick(r, masters[i].slice(1)).id : m.id); // some members mismatched
    }
    if (chance(r, 0.3)) sNode(`sm${i}.x`, `sm${i}`, 9); // a master member with no target counterpart
  }
  sNode('sscene', null, 0);
  pairRow('sscene', 'tscene');
  order = 1;
  for (let i = 0; i < masters.length; i++) for (let k = 0, n = int(r, 4); k < n; k++) {
    const id = `si${i}.${k}`;
    const members = S.filter(n => n.id === `sm${i}` || n.id.startsWith(`sm${i}.`));
    const map = new Map();
    for (const m of members) {
      const cid = m.id === `sm${i}` ? id : `${id}/${m.id}`;
      map.set(m.id, cid);
      const c = sNode(cid, m.parent === null ? 'sscene' : map.get(m.parent), m.parent === null ? order++ : m.order, m.id);
      c.names.push({ key: `c:${m.id}`, reach: 'gen' });
    }
    if (tInstances[i].length && chance(r, 0.5)) pairRow(id, pick(r, tInstances[i]));
  }
  const plain = ['sscene'];
  for (let k = 0, n = 1 + int(r, 4); k < n; k++) {
    const id = `sx${k}`;
    sNode(id, pick(r, plain), order++);
    plain.push(id);
    if (chance(r, 0.5)) pairRow(id, pick(r, T.filter(t => t.id.startsWith('tx'))).id);
  }
  for (const s of S) s.names.push({ key: `ty:${pick(r, TYPES)}`, reach: 'gen' });

  const sIds = S.map(s => s.id);
  const tIds = T.flatMap(t => [t.id, ...Object.values(t.parts)]);
  const value = () => pick(r, ['v1', 'v2', 7, 8, { $ref: pick(r, sIds) }, ['v1', { $ref: pick(r, sIds) }]]);
  for (const s of S) for (const a of ATTRS) {
    const x = r();
    if (x < 0.45) s.facts[a] = { set: value() };
    else if (x < 0.6) s.facts[a] = { unset: true };
  }
  const keys = [...new Set(S.flatMap(s => s.names.map(n => n.key)))];
  for (let n = 0, m = 6 + int(r, 10); n < m; n++)
    rows[int(r, 3)].push([pick(r, keys), pick(r, ATTRS), pick(r, ['.', '.', './pa', './pb', `=${pick(r, tIds)}`]), pick(r, TATTRS)]);
  for (let n = 0, m = int(r, 3); n < m; n++) rows[int(r, 3)].push([`k:${pick(r, sIds)}`, '', 'none', '']);
  for (let n = 0, m = int(r, 3); n < m; n++) rows[int(r, 3)].push([pick(r, keys), '', `./${pick(r, PARTS)}`, '']); // part declarations
  const generic = keys.filter(k => !k.startsWith('k:'));
  for (let n = 0, m = int(r, 2); n < m; n++) rows[int(r, 3)].push([pick(r, generic), '', `=${pick(r, T).id}`, '']); // pair rows on shared names

  const records = [];
  for (let n = 0, m = int(r, 3); n < m; n++) records.push([pick(r, sIds), chance(r, 0.3) ? 'tgone' : pick(r, T).id]);
  const claims = [];
  for (let n = 0, m = int(r, 4); n < m; n++) claims.push([pick(r, tIds), pick(r, TATTRS)]);

  return { S: { nodes: S }, T: { nodes: T, complete: true }, rules: rows, own: { records, claims } };
}

const run = w => reconcile(w.S, w.T, w.rules, w.own);
const clone = x => JSON.parse(JSON.stringify(x));

// ---- identity backend: μ and apply over an in-memory target ---------------------------------
// The target is { nodes, values, records }. Minted ids are '+seed'; a copied member of x is 'x~member'.
// An implied create binds only to a copied member: a node whose derivation lies inside its
// parent's derivation. Nodes added under a copy (even copies themselves) are not members.

const backendOf = w => ({ nodes: new Map(w.T.nodes.map(n => [n.id, clone(n)])), values: new Map(), records: clone(w.own.records) });
const targetIR = B => ({ nodes: [...B.nodes.values()].map(clone), complete: true });
const subtree = (nodes, id, enter = () => true) => { const out = []; const stack = [id]; while (stack.length) { const x = stack.pop(); for (const n of nodes.values()) if (n.parent === x && enter(n)) { out.push(n.id); stack.push(n.id); } } return out; };
const member = (nodes, n) => {
  const pf = nodes.get(n.parent)?.from;
  if (!n.from || !pf) return false;
  for (let x = nodes.get(n.from)?.parent; x != null; x = nodes.get(x)?.parent) if (x === pf) return true;
  return false;
};
const resolverOf = (nodes, ids) => {
  const node = ref => (ref.node !== undefined ? ref.node : ids.get(ref.seed));
  const at = ref => (ref.part !== undefined ? nodes.get(node(ref))?.parts[ref.part] : node(ref));
  const value = v => Array.isArray(v) ? v.map(value)
    : v && typeof v === 'object' ? (Object.keys(v).length === 1 && v.$ref ? { $ref: { node: at(v.$ref) } } : Object.fromEntries(Object.entries(v).map(([k, x]) => [k, value(x)])))
      : v;
  return { node, at, value };
};

function apply(B, plan) {
  const nodes = new Map([...B.nodes].map(([k, n]) => [k, clone(n)]));
  const values = new Map(B.values);
  const records = clone(B.records);
  const ids = new Map();
  const { node, at, value } = resolverOf(nodes, ids);
  const addParts = (id, parts) => { for (const p of parts) nodes.get(id).parts[p] ??= `${id}#${p}`; };
  const copy = (src, id, parent, order) => {
    const inside = subtree(nodes, src);
    const map = new Map([[src, id]]);
    const make = (from, nid, par, ord) => nodes.set(nid, { id: nid, parent: par, order: ord, from, parts: Object.fromEntries(Object.keys(nodes.get(from).parts).map(p => [p, `${nid}#${p}`])) });
    make(src, id, parent, order);
    for (const d of inside) { const n = nodes.get(d); map.set(d, `${id}~${d}`); make(d, `${id}~${d}`, map.get(n.parent), n.order); }
  };
  let pending = [...plan.creates];
  while (pending.length) {
    const later = [];
    for (const c of pending) {
      const parent = node(c.parent);
      if (parent === undefined || (c.after && node(c.after) === undefined)) { later.push(c); continue; }
      if (c.implied) {
        const hits = subtree(nodes, parent, n => member(nodes, n)).filter(d => nodes.get(d).from === c.from);
        assert.equal(hits.length, 1, `implied create ${c.seed} must find exactly one copied counterpart, found ${hits.length}`);
        ids.set(c.seed, hits[0]);
        addParts(hits[0], c.parts);
      } else {
        const id = `+${c.seed}`;
        const order = c.after ? nodes.get(node(c.after)).order + 0.5 : -1;
        if (c.from) copy(c.from, id, parent, order); else nodes.set(id, { id, parent, order, from: null, parts: {} });
        addParts(id, c.parts);
        ids.set(c.seed, id);
        records.push([c.seed, id]);
      }
    }
    assert.ok(later.length < pending.length, 'creates reference parents that are never created');
    pending = later;
  }
  for (const p of plan.puts) values.set(canon([at(p.target), p.attr]), value(p.v));
  for (const c of plan.clears) values.delete(canon([at(c.target), c.attr]));
  return { nodes, values, records, ids };
}

// μ's change count under the canonicaliser c = canon (Ax8): what applying the plan would change.
const changes = (B, plan) => {
  const { at, value } = resolverOf(B.nodes, new Map());
  return plan.creates.length
    + plan.puts.filter(p => B.values.get(canon([at(p.target), p.attr])) === undefined || canon(B.values.get(canon([at(p.target), p.attr]))) !== canon(value(p.v))).length
    + plan.clears.filter(c => B.values.has(canon([at(c.target), c.attr]))).length;
};

// The writes a plan asserts, resolved to concrete target slots.
const asserted = (B, ids, plan) => {
  const { at, value } = resolverOf(B.nodes, ids);
  return [...plan.puts.map(p => canon(['put', at(p.target), p.attr, value(p.v)])), ...plan.clears.map(c => canon(['clear', at(c.target), c.attr]))].sort();
};

const step = (w, B) => {
  const out = reconcile(w.S, targetIR(B), w.rules, { records: B.records, claims: w.own.claims });
  return { out, B: apply(B, out.plan) };
};

// ---- relabelling (Ax2) ---------------------------------------------------------------------

const SORTS = ['S', 'T', 'K', 'A', 'B', 'P', 'V'];
function labelsOf(w) {
  const L = Object.fromEntries(SORTS.map(s => [s, new Set()]));
  const val = v => Array.isArray(v) ? v.forEach(val) : v && typeof v === 'object' ? (v.$ref !== undefined ? L.S.add(v.$ref) : Object.values(v).forEach(val)) : L.V.add(v);
  for (const n of w.S.nodes) { L.S.add(n.id); n.names.forEach(x => L.K.add(x.key)); for (const [a, f] of Object.entries(n.facts)) { L.A.add(a); if ('set' in f) val(f.set); } }
  for (const n of w.T.nodes) { L.T.add(n.id); for (const [p, id] of Object.entries(n.parts)) { L.P.add(p); L.T.add(id); } }
  for (const row of w.rules.flat()) {
    L.K.add(row[0]);
    if (row[1]) L.A.add(row[1]);
    if (row[3]) L.B.add(row[3]);
    if (row[2].startsWith('=')) L.T.add(row[2].slice(1)); else if (row[2].startsWith('./')) L.P.add(row[2].slice(2));
  }
  for (const [s, t] of w.own.records) { L.S.add(s); L.T.add(t); }
  for (const [t, b] of w.own.claims) { L.T.add(t); L.B.add(b); }
  return L;
}
const permutationOf = (r, L) => Object.fromEntries(SORTS.map(s => {
  const xs = [...L[s]];
  const ys = shuffle(r, xs);
  const m = new Map(xs.map((x, i) => [x, ys[i]]));
  return [s, x => { assert.ok(m.has(x), `label ${JSON.stringify(x)} of sort ${s} appeared from nowhere`); return m.get(x); }];
}));

const relabelWorld = (w, h) => {
  const val = v => Array.isArray(v) ? v.map(val) : v && typeof v === 'object' ? (v.$ref !== undefined ? { $ref: h.S(v.$ref) } : Object.fromEntries(Object.entries(v).map(([k, x]) => [k, val(x)]))) : h.V(v);
  const target = t => (t === '.' || t === 'none' ? t : t.startsWith('./') ? `./${h.P(t.slice(2))}` : `=${h.T(t.slice(1))}`);
  return {
    S: { nodes: w.S.nodes.map(n => ({ id: h.S(n.id), parent: n.parent === null ? null : h.S(n.parent), order: n.order, from: n.from === null ? null : h.S(n.from),
      names: n.names.map(x => ({ key: h.K(x.key), reach: x.reach })),
      facts: Object.fromEntries(Object.entries(n.facts).map(([a, f]) => [h.A(a), 'set' in f ? { set: val(f.set) } : f])) })) },
    T: { complete: w.T.complete, nodes: w.T.nodes.map(n => ({ id: h.T(n.id), parent: n.parent === null ? null : h.T(n.parent), order: n.order, from: n.from === null ? null : h.T(n.from),
      parts: Object.fromEntries(Object.entries(n.parts).map(([p, id]) => [h.P(p), h.T(id)])) })) },
    rules: w.rules.map(t => t.map(([k, a, tg, b]) => [h.K(k), a && h.A(a), target(tg), b && h.B(b)])),
    own: { records: w.own.records.map(([s, t]) => [h.S(s), h.T(t)]), claims: w.own.claims.map(([t, b]) => [h.T(t), h.B(b)]) },
  };
};

const relabelOut = (out, h) => {
  const ref = x => (x === null ? null : x.node !== undefined ? { node: h.T(x.node) } : x.part !== undefined ? { seed: h.S(x.seed), part: h.P(x.part) } : { seed: h.S(x.seed) });
  const val = v => Array.isArray(v) ? v.map(val) : v && typeof v === 'object' ? (v.$ref !== undefined ? { $ref: ref(v.$ref) } : Object.fromEntries(Object.entries(v).map(([k, x]) => [k, val(x)]))) : h.V(v);
  const fault = f => {
    const g = { ...f };
    if (f.source !== undefined) g.source = h.S(f.source);
    if (f.target !== undefined) g.target = h.T(f.target);
    if (f.targets) g.targets = f.targets.map(h.T);
    if (f.master !== undefined) g.master = h.T(f.master);
    if (f.node !== undefined) g.node = f.side === 'source' ? h.S(f.node) : h.T(f.node);
    if (f.attr !== undefined) g.attr = h.A(f.attr);
    if (f.part !== undefined) g.part = h.P(f.part);
    if (f.refs) g.refs = f.refs.map(h.S);
    if (f.slot) g.slot = { target: ref(f.slot.target), attr: h.B(f.slot.attr) };
    return g;
  };
  return {
    plan: {
      pairs: out.plan.pairs.map(([s, t, via]) => [h.S(s), h.T(t), via]),
      creates: out.plan.creates.map(c => ({ ...c, seed: h.S(c.seed), parent: ref(c.parent), after: ref(c.after), from: c.from === null ? null : h.T(c.from), parts: c.parts.map(h.P) })),
      puts: out.plan.puts.map(p => ({ target: ref(p.target), attr: h.B(p.attr), v: val(p.v), by: p.by.map(([s, a]) => [h.S(s), h.A(a)]) })),
      clears: out.plan.clears.map(c => ({ target: ref(c.target), attr: h.B(c.attr), by: c.by.map(([s, a]) => [h.S(s), h.A(a)]) })),
    },
    faults: out.faults.map(fault),
    needs: out.needs.map(h.T),
  };
};

// Outputs compared as canonical sets: the kernel may order by labels for presentation only.
const asSets = out => canon({
  plan: Object.fromEntries(Object.entries(out.plan).map(([k, xs]) => [k, xs.map(x => canon(x.by ? { ...x, by: x.by.map(canon).sort() } : x.parts ? { ...x, parts: [...x.parts].sort() } : x)).sort()])),
  faults: out.faults.map(f => canon(f.targets ? { ...f, targets: [...f.targets].sort() } : f.refs ? { ...f, refs: [...f.refs].sort() } : f)).sort(),
  needs: [...out.needs].sort(),
});

// ---- laws ----------------------------------------------------------------------------------

test('LAW Ax3 totality: κ returns a plan and faults for any input, never throws', () => {
  const junk = r => pick(r, [null, undefined, 0, 'x', [], {}, { nodes: 5 }, [[1, 2]], { nodes: [null, { id: 3 }] }]);
  forAll('totality', 1, r => {
    const w = world(r);
    const S = w.S.nodes, T = w.T.nodes;
    for (let n = 0, m = 1 + int(r, 6); n < m; n++) switch (int(r, 10)) {
      case 0: S.push(clone(pick(r, S))); break; // duplicate id
      case 1: { const a = pick(r, S), b = pick(r, S); a.parent = b.id; b.parent = a.id; break; } // parent cycle
      case 2: { const a = pick(r, S), b = pick(r, S); a.from = b.id; b.from = a.id; break; } // derivation cycle
      case 3: pick(r, S).from = 'nowhere'; break;
      case 4: pick(r, T).parent = 'nowhere'; break;
      case 5: { const a = pick(r, T), b = pick(r, T); a.from = b.id; b.from = a.id; break; }
      case 6: w.rules[int(r, 3)].push(pick(r, [[1, 2, 3, 4], ['k', 'a'], ['', '', '=x', ''], ['k', '', '.', 'b'], null, 'row'])); break;
      case 7: pick(r, S).facts = pick(r, [null, 5, { a1: 3 }, { a1: { set: undefined } }]); break;
      case 8: w.own.records.push(pick(r, [null, ['x'], [1, 2], ['nobody', 'tm0']])); break;
      default: w.T.complete = chance(r, 0.5);
    }
    const args = chance(r, 0.1) ? [junk(r), junk(r), junk(r), junk(r)] : [w.S, w.T, w.rules, w.own];
    const out = reconcile(...args);
    for (const k of ['pairs', 'creates', 'puts', 'clears']) assert.ok(Array.isArray(out.plan[k]));
    assert.ok(Array.isArray(out.faults) && Array.isArray(out.needs));
  });
});

test('LAW Ax2 naturality: relabelling every opaque label commutes with κ', () => {
  let nonEmpty = 0;
  forAll('naturality', 2, r => {
    const w = world(r);
    const h = permutationOf(r, labelsOf(w));
    const out = run(w);
    if (out.plan.puts.length && out.plan.creates.length) nonEmpty++;
    assert.equal(asSets(run(relabelWorld(w, h))), asSets(relabelOut(out, h)));
  });
  assert.ok(nonEmpty > TRIALS / 4, `only ${nonEmpty} trials produced puts and creates`);
});

test('LAW Ax7 order: permuting rows within a table, nodes, facts, records and claims leaves κ unchanged', () => {
  forAll('order', 3, r => {
    const w = world(r);
    const v = clone(w);
    v.S.nodes = shuffle(r, v.S.nodes).map(n => ({ ...n, facts: Object.fromEntries(shuffle(r, Object.entries(n.facts))) }));
    v.T.nodes = shuffle(r, v.T.nodes).map(n => ({ ...n, parts: Object.fromEntries(shuffle(r, Object.entries(n.parts))) }));
    v.rules = v.rules.map(t => shuffle(r, t));
    v.own = { records: shuffle(r, v.own.records), claims: shuffle(r, v.own.claims) };
    assert.equal(canon(run(v)), canon(run(w)));
  });
});

test('LAW Ax7 precedence: an earlier table outranks a later one, and equal rank with different values is a conflict', () => {
  const S = { nodes: [{ id: 'r', parent: null, order: 0, names: [{ key: 'kr', reach: 'spec' }], facts: {} },
    { id: 's', parent: 'r', order: 0, names: [{ key: 'k', reach: 'spec' }], facts: { a: { set: 1 }, b: { set: 2 } } }] };
  const T = { nodes: [{ id: 'tr', parent: null, order: 0, parts: {} }, { id: 't', parent: 'tr', order: 0, parts: {} }], complete: true };
  const pair = [['kr', '', '=tr', ''], ['k', '', '=t', '']];
  const own = { records: [], claims: [] };
  const ranked = reconcile(S, T, [[...pair, ['k', 'a', '.', 'x']], [['k', 'b', '.', 'x']]], own);
  assert.deepEqual(ranked.plan.puts.map(p => p.v), [1]);
  const tied = reconcile(S, T, [[...pair, ['k', 'a', '.', 'x'], ['k', 'b', '.', 'x']]], own);
  assert.deepEqual(tied.plan.puts, []);
  assert.deepEqual(tied.faults, [{ kind: 'conflict', slot: { target: { node: 't' }, attr: 'x' } }]);
});

test('LAW Ax6 no clobbering: rules matched through generic names never touch a target the system does not own', () => {
  let blocked = 0, landed = 0;
  const specOnly = w => ({ ...w, rules: w.rules.map(t => t.filter(([k, a]) => a === '' || k.startsWith('k:'))) });
  const onNodes = out => canon({
    puts: out.plan.puts.filter(p => p.target.node !== undefined),
    clears: out.plan.clears.filter(c => c.target.node !== undefined),
    conflicts: out.faults.filter(f => f.slot?.target.node !== undefined),
  });
  forAll('no clobbering', 4, r => {
    const w = world(r);
    w.own.records = [];
    const full = run(w), spec = run(specOnly(w));
    assert.equal(onNodes(full), onNodes(spec), 'with no records, generic rows changed a write on an existing target');
    if (canon(full.plan) !== canon(spec.plan)) blocked++;
    // After one apply, created targets are owned: generic rows must now land on them.
    const once = step(w, backendOf(w)).B;
    const again = reconcile(w.S, targetIR(once), w.rules, { records: once.records, claims: w.own.claims });
    const againSpec = reconcile(w.S, targetIR(once), specOnly(w).rules, { records: once.records, claims: w.own.claims });
    if (onNodes(again) !== onNodes(againSpec)) landed++;
  });
  assert.ok(blocked > 10 && landed > 10, `vacuous: generic rows mattered in ${blocked} trials, landed on owned targets in ${landed}`);
});

test('LAW Ax6 claims: a claimed slot is never written or cleared', () => {
  let bit = 0;
  forAll('claims', 5, r => {
    const w = world(r);
    const tIds = w.T.nodes.flatMap(t => [t.id, ...Object.values(t.parts)]);
    const unclaimed = run({ ...w, own: { ...w.own, claims: [] } });
    const writes = out => [...out.plan.puts, ...out.plan.clears].filter(x => x.target.node !== undefined);
    w.own.claims = writes(unclaimed).filter(() => chance(r, 0.5)).map(x => [x.target.node, x.attr]);
    if (!w.own.claims.length) w.own.claims = [[pick(r, tIds), pick(r, TATTRS)]];
    const claimed = new Set(w.own.claims.map(canon));
    const out = run(w);
    for (const x of writes(out)) assert.ok(!claimed.has(canon([x.target.node, x.attr])), `wrote claimed slot ${x.target.node}.${x.attr}`);
    if (writes(unclaimed).some(x => claimed.has(canon([x.target.node, x.attr])))) bit++;
  });
  assert.ok(bit > TRIALS / 4, `vacuous: claims blocked a write in only ${bit} trials`);
});

test('LAW Ax8 fixpoint: after one apply through the identity backend, κ plans no change', () => {
  let created = 0, implied = 0;
  forAll('fixpoint', 6, r => {
    const w = world(r);
    const first = step(w, backendOf(w));
    if (first.out.plan.creates.length) created++;
    if (first.out.plan.creates.some(c => c.implied)) implied++;
    const second = step(w, first.B);
    assert.deepEqual(second.out.plan.creates, [], 'second run still creates');
    assert.equal(changes(first.B, second.out.plan), 0, 'second run still changes values');
    assert.deepEqual(asserted(first.B, new Map(), second.out.plan), asserted(first.B, first.B.ids, first.out.plan), 'second run forgot or changed writes the first run made');
    const third = step(w, second.B);
    assert.equal(canon(third.out), canon(second.out), 'κ is not idempotent after convergence');
  });
  assert.ok(created > TRIALS / 2 && implied > 10, `vacuous: ${created} trials created, ${implied} implied`);
});

test('LAW Ax4+Ax6 rebind: an explicit row beats a record, and generic rules stop landing on the old target', () => {
  let rebound = 0, wasWritten = 0;
  forAll('rebind', 7, r => {
    const w = world(r);
    const B = step(w, backendOf(w)).B;
    const minted = B.records.filter(([, t]) => t.startsWith('+'));
    if (!minted.length) return;
    const [s, old] = pick(r, minted);
    const inOld = id => id === old || id.startsWith(`${old}~`) || id.startsWith(`${old}#`);
    const writesInOld = out => canon([...out.plan.puts, ...out.plan.clears].filter(x => inOld(x.target.node ?? '')));
    const specOnly = rules => rules.map(t => t.filter(([k, a]) => a === '' || k.startsWith('k:')));
    const own = { records: B.records, claims: w.own.claims };
    if (writesInOld(reconcile(w.S, targetIR(B), w.rules, own)) !== writesInOld(reconcile(w.S, targetIR(B), specOnly(w.rules), own))) wasWritten++;
    const fresh = pick(r, w.T.nodes).id;
    const rules = [[[`k:${s}`, '', `=${fresh}`, ''], ...w.rules[0]], ...w.rules.slice(1)];
    const out = reconcile(w.S, targetIR(B), rules, own);
    assert.ok(out.plan.pairs.some(([x, t, via]) => x === s && t === fresh && via === 'rule'), `${s} did not rebind to ${fresh}`);
    assert.ok(out.faults.some(f => f.kind === 'stale' && f.source === s && f.target === old), 'the superseded record is not reported stale');
    assert.equal(writesInOld(out), writesInOld(reconcile(w.S, targetIR(B), specOnly(rules), own)), 'a generic rule still lands on the old target after rebind');
    rebound++;
  });
  assert.ok(rebound > TRIALS / 2 && wasWritten > 10, `vacuous: ${rebound} rebinds, ${wasWritten} where generic rules landed on the old target before`);
});

test('LAW Ax7 retraction: turning a set fact into unset clears every slot it won', () => {
  let flipped = 0;
  forAll('retraction', 8, r => {
    const w = world(r);
    const out = run(w);
    const won = out.plan.puts.filter(p => p.by.some(([s]) => w.S.nodes.find(n => n.id === s)));
    if (!won.length) return;
    const [s, a] = pick(r, pick(r, won).by);
    const v = clone(w);
    v.S.nodes.find(n => n.id === s).facts[a] = { unset: true };
    const after = run(v);
    const mine = x => x.by.some(([s2, a2]) => s2 === s && a2 === a);
    for (const p of out.plan.puts.filter(mine)) {
      const slot = canon([p.target, p.attr]);
      const cleared = after.plan.clears.some(c => canon([c.target, c.attr]) === slot && mine(c));
      const conflict = after.faults.some(f => f.slot && canon([f.slot.target, f.slot.attr]) === slot);
      assert.ok(cleared || conflict, `slot ${slot} kept its old value after ${s}.${a} became unset`);
      assert.ok(!after.plan.puts.some(q => canon([q.target, q.attr]) === slot && mine(q)), `${s}.${a} still puts ${slot}`);
    }
    flipped++;
  });
  assert.ok(flipped > TRIALS / 2, `vacuous: only ${flipped} trials flipped a winning fact`);
});

test('LAW Ax5 coverage: every node is paired, created, excluded, or blocked by a reported fault', () => {
  const BLOCKING = new Set(['conflict', 'ambiguous', 'unplaced']);
  forAll('coverage', 9, r => {
    const w = world(r);
    const out = run(w);
    const byId = new Map(w.S.nodes.map(n => [n.id, n]));
    const none = new Set(w.rules.flat().filter(row => row[2] === 'none').map(row => row[0]));
    const paired = new Set(out.plan.pairs.map(([s]) => s));
    const created = new Set(out.plan.creates.map(c => c.seed));
    const blocked = new Set(out.faults.filter(f => BLOCKING.has(f.kind) && f.source !== undefined).map(f => f.source));
    const chain = id => { const xs = []; for (let x = id; x != null; x = byId.get(x).parent) xs.push(x); return xs; };
    for (const n of w.S.nodes) {
      if (paired.has(n.id) || created.has(n.id)) continue;
      const up = chain(n.id);
      if (up.some(x => byId.get(x).names.some(k => k.reach === 'spec' && none.has(k.key)))) continue;
      assert.ok(up.some(x => blocked.has(x)), `${n.id} was silently dropped`);
    }
  });
});

test('LAW Ax4 specific pairing: a pair row matched through a generic name pairs nothing', () => {
  let shared = 0;
  forAll('specific pairing', 11, r => {
    const w = world(r);
    const S = w.S.nodes;
    const generic = [...new Set(S.flatMap(n => n.names.filter(x => x.reach === 'gen').map(x => x.key)))];
    const key = pick(r, generic), t = pick(r, w.T.nodes).id;
    const more = { ...w, rules: w.rules.map((tb, i) => (i === int(r, 3) ? [...tb, [key, '', `=${t}`, '']] : tb)) };
    if (more.rules.every((tb, i) => tb.length === w.rules[i].length)) more.rules[0] = [...more.rules[0], [key, '', `=${t}`, '']];
    assert.equal(canon(run(more)), canon(run(w)), `pair row on generic name ${key} changed the plan`);
    if (S.filter(n => n.names.some(x => x.key === key)).length > 1) shared++;
  });
  assert.ok(shared > 50, `vacuous: the generic name was shared by several nodes in only ${shared} trials`);
});

test('LAW Ax5 part declaration: a whole ./p row adds p to the node create and changes nothing else', () => {
  let createdWithPart = 0;
  forAll('part declaration', 12, r => {
    const w = world(r);
    const s = pick(r, w.S.nodes), part = 'pz';
    const more = { ...w, rules: w.rules.map((tb, i) => (i === 0 ? [...tb, [`k:${s.id}`, '', `./${part}`, '']] : tb)) };
    const a = run(w), b = run(more);
    assert.equal(canon(b.faults), canon(a.faults), 'a part declaration produced or removed a fault');
    for (const k of ['pairs', 'puts', 'clears']) assert.equal(canon(b.plan[k]), canon(a.plan[k]), `a part declaration changed ${k}`);
    const strip = c => (c.seed === s.id ? { ...c, parts: c.parts.filter(p => p !== part) } : c);
    assert.equal(canon(b.plan.creates.map(strip)), canon(a.plan.creates), 'a part declaration changed another create');
    const mine = b.plan.creates.find(c => c.seed === s.id);
    if (mine) { assert.ok(mine.parts.includes(part), 'the declared part is missing from the create'); createdWithPart++; }
  });
  assert.ok(createdWithPart > 20, `vacuous: the declaring node was created in only ${createdWithPart} trials`);
});

test('LAW Ax7 explicit target: a "=t" row matched at a specific name writes t whether or not its node has a counterpart', () => {
  let unplaced = 0;
  forAll('explicit target', 13, r => {
    const w = world(r);
    const out = run(w);
    const placed = new Set([...out.plan.pairs.map(([s]) => s), ...out.plan.creates.map(c => c.seed)]);
    const none = new Set(w.rules.flat().filter(row => row[2] === 'none').map(row => row[0]));
    const byId = new Map(w.S.nodes.map(n => [n.id, n]));
    const excluded = id => { for (let x = id; x != null; x = byId.get(x).parent) if (byId.get(x).names.some(k => k.reach === 'spec' && none.has(k.key))) return true; return false; };
    const tIds = new Set(w.T.nodes.flatMap(t => [t.id, ...Object.values(t.parts)]));
    const claimed = new Set(w.own.claims.map(canon));
    const slot = (t, b) => canon({ node: t }) + '|' + b;
    const settled = new Set([...out.plan.puts, ...out.plan.clears].map(p => slot(p.target.node, p.attr)));
    for (const f of out.faults) if (f.kind === 'conflict' && f.slot?.target.node !== undefined) settled.add(slot(f.slot.target.node, f.slot.attr));
    for (const n of w.S.nodes) {
      if (excluded(n.id)) continue;
      for (const name of n.names.filter(k => k.reach === 'spec'))
        for (const [k, a, tg, b] of w.rules.flat()) {
          if (k !== name.key || a === '' || tg[0] !== '=' || !n.facts[a] || !tIds.has(tg.slice(1)) || claimed.has(canon([tg.slice(1), b]))) continue;
          if (n.facts[a].set !== undefined && JSON.stringify(n.facts[a].set).includes('$ref')) continue; // may be an unpaired-ref fault
          assert.ok(settled.has(slot(tg.slice(1), b)), `${n.id} lost its explicit write to ${tg} ${b}`);
          if (!placed.has(n.id)) unplaced++;
        }
    }
  });
  assert.ok(unplaced > 5, `vacuous: only ${unplaced} explicit writes from nodes without a counterpart`);
});

test('LAW Ax9 serialisation: κ reads and writes plain data, so a JSON round trip changes nothing', () => {
  forAll('serialisation', 10, r => {
    const w = world(r);
    const out = run(w);
    assert.equal(canon(run(clone(w))), canon(out));
    assert.equal(canon(clone(out)), canon(out));
  });
});

// A world with nested masters: a leaf master, a mid master holding an instance of the leaf (its
// members derive in one step from the leaf's), and a scene of mid instances, whose leaf members are
// two steps from the leaf. Source masters are innermost, as a frontend gives them: a scene member of
// the nested leaf derives from the leaf master directly. Some scene targets are bound by rules to
// other nodes (never derived to), some hold a second copy of a leaf member (a tie at the nearest
// distance), some sources have a sibling whose master is the mid member (both nearest to one target),
// and one scene instance has no target copy at all (it is generated, its nested members implied).
function chainWorld(r) {
  const T = [], S = [], rows = [[]];
  const t = (id, parent, order, from = null) => { T.push({ id, parent, order, from, parts: {} }); return id; };
  const s = (id, parent, order, from = null) => { S.push({ id, parent, order, from, names: [{ key: `k:${id}`, reach: 'spec' }], facts: { a1: { set: id } } }); return id; };
  const pair = (sid, tid) => rows[0].push([`k:${sid}`, '', `=${tid}`, '']);
  const nl = 1 + int(r, 3), js = [...Array(nl).keys()];
  t('tL', null, 0); s('sL', null, 0); pair('sL', 'tL');
  for (const j of js) { t(`tL.${j}`, 'tL', j); s(`sL.${j}`, 'sL', j); pair(`sL.${j}`, `tL.${j}`); }
  t('tN', null, 1); t('tN/L', 'tN', 0, 'tL');
  s('sN', null, 1); s('sN/L', 'sN', 0, 'sL'); pair('sN', 'tN');
  for (const j of js) { t(`tN/L.${j}`, 'tN/L', j, `tL.${j}`); s(`sN/L.${j}`, 'sN/L', j, `sL.${j}`); }
  t('tscene', null, 2); s('sscene', null, 2); pair('sscene', 'tscene');
  const meta = [];
  for (let k = 0, n = 1 + int(r, 3); k < n; k++) {
    const ti = t(`ti${k}`, 'tscene', k, 'tN'), si = s(`si${k}`, 'sscene', k, 'sN');
    pair(si, ti);
    t(`${ti}/L`, ti, 0, 'tN/L'); s(`${si}/L`, si, 0, 'sL');
    for (const j of js) { t(`${ti}/L.${j}`, `${ti}/L`, j, `tN/L.${j}`); s(`${si}/L.${j}`, `${si}/L`, j, `sL.${j}`); }
    const m = { k, j: pick(r, js) };
    if (chance(r, 0.25)) { m.tie = true; t(`${ti}/L.x`, `${ti}/L`, 9, `tN/L.${m.j}`); }
    else if (chance(r, 0.25)) { m.shared = true; s(`${si}/L.m`, `${si}/L`, 9, `sN/L.${m.j}`); }
    if (chance(r, 0.25)) { m.stolen = pick(r, js); s(`sx${k}`, 'sscene', 50 + k); pair(`sx${k}`, `${ti}/L.${m.stolen}`); }
    meta.push(m);
  }
  s('sj', 'sscene', 99, 'sN'); s('sj/L', 'sj', 0, 'sL');
  for (const j of js) s(`sj/L.${j}`, 'sj/L', j, `sL.${j}`);
  return { S: { nodes: S }, T: { nodes: T, complete: true }, rules: rows, own: { records: [], claims: [] }, meta, js };
}

test('LAW Ax4 derivation chain: a node derives to the nearest unbound target in its parent\'s counterpart whose chain reaches its master\'s counterpart', { todo: 'κ derives in one step only' }, () => {
  let deep = 0, tied = 0, shared = 0, stolen = 0, implied = 0;
  forAll('derivation chain', 14, r => {
    for (const w of [world(r), chainWorld(r)]) {
      const out = run(w);
      const T = new Map(w.T.nodes.map(n => [n.id, n])), S = new Map(w.S.nodes.map(n => [n.id, n]));
      const pairOf = new Map(out.plan.pairs.map(([s, t]) => [s, t]));
      const bound = new Set(out.plan.pairs.filter(([, , via]) => via !== 'derived').map(([, t]) => t));
      const steps = (t, m) => { const seen = new Set(); let d = 0; for (let x = T.get(t)?.from; x != null && !seen.has(x); x = T.get(x).from) { d++; seen.add(x); if (x === m) return d; } return Infinity; };
      const unboundBelow = p => { const out = []; const stack = w.T.nodes.filter(n => n.parent === p).map(n => n.id); while (stack.length) { const x = stack.pop(); if (bound.has(x)) continue; out.push(x); stack.push(...w.T.nodes.filter(n => n.parent === x).map(n => n.id)); } return out; };
      const derived = out.plan.pairs.filter(([, , via]) => via === 'derived');
      for (const [s, t] of derived) {
        const n = S.get(s), m = pairOf.get(n.from), scope = pairOf.get(n.parent);
        const cands = unboundBelow(scope);
        assert.ok(m !== undefined && cands.includes(t), `${s} derived to ${t}, not an unbound target in its parent's counterpart`);
        const d = steps(t, m);
        assert.ok(d < Infinity, `${s} derived to ${t}, whose derivation chain does not reach ${m}`);
        assert.deepEqual(cands.filter(c => c !== t && steps(c, m) <= d), [], `${s} derived to ${t} although another target is as near`);
        assert.equal(derived.filter(([, t2]) => t2 === t).length, 1, `${t} is derived to by two nodes`);
        if (d >= 2) deep++;
      }
      if (!w.meta) continue;
      const ambiguous = new Set(out.faults.filter(f => f.kind === 'ambiguous').map(f => f.source));
      for (const m of w.meta) {
        const lbl = `si${m.k}/L.${m.j}`;
        if (m.tie && m.stolen !== m.j) { assert.ok(ambiguous.has(lbl) && !pairOf.has(lbl), `${lbl} has two nearest targets but was not ambiguous`); tied++; }
        if (m.shared && m.stolen !== m.j) {
          for (const x of [lbl, `si${m.k}/L.m`]) assert.ok(ambiguous.has(x) && !pairOf.has(x), `${x} shares its nearest target with a sibling but was not ambiguous`);
          shared++;
        }
        if (m.stolen !== undefined) {
          const x = `si${m.k}/L.${m.stolen}`;
          assert.notEqual(pairOf.get(x), `ti${m.k}/L.${m.stolen}`, `${x} took a target a rule binds`);
          stolen++;
        }
        for (const j of w.js) if (j !== m.stolen && !(m.tie && j === m.j) && !(m.shared && j === m.j))
          assert.equal(pairOf.get(`si${m.k}/L.${j}`), `ti${m.k}/L.${j}`, `si${m.k}/L.${j} did not derive two steps down`);
      }
      const creates = new Map(out.plan.creates.map(c => [c.seed, c]));
      assert.ok(creates.get('sj') && !creates.get('sj').implied, 'the uncopied instance was not generated');
      for (const x of ['sj/L', ...w.js.map(j => `sj/L.${j}`)]) {
        assert.ok(creates.get(x)?.implied, `${x} is not implied by the generated copy of its mid master`);
        assert.ok(!out.faults.some(f => f.kind === 'underived' && f.source === x), `${x} is reported underived`);
      }
      implied++;
    }
  });
  assert.ok(deep > TRIALS && tied > 20 && shared > 20 && stolen > 20 && implied === TRIALS,
    `vacuous: ${deep} two-step derivations, ${tied} ties, ${shared} shared targets, ${stolen} bound targets, ${implied} implied`);
});
