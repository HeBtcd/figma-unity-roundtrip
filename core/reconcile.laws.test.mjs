import test from 'node:test';
import assert from 'node:assert/strict';
import { reconcile, canon } from './reconcile.mjs';

const TRIALS = 300;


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
  if (tInstances.flat().length && chance(r, 0.3)) tNode('tadd', `${pick(r, tInstances.flat())}`, 99);

  const sNode = (id, parent, order, from = null, proto = null) => {
    const n = { id, parent, order, from, proto, names: [{ key: `k:${id}`, reach: 'spec' }], facts: {} };
    S.push(n);
    return n;
  };
  const rows = [[], [], []];
  const pairRow = (s, t) => rows[0].push([`k:${s}`, '', `=${t}`, '']);
  for (let i = 0; i < masters.length; i++) {
    const map = new Map();
    for (const m of masters[i]) {
      const id = m.id.replace(/^tm/, 'sm');
      map.set(m.id, id);
      sNode(id, m.parent === null ? null : map.get(m.parent), m.order);
      if (m.parent === null || chance(r, 0.85)) pairRow(id, m.parent !== null && chance(r, 0.2) ? pick(r, masters[i].slice(1)).id : m.id);
    }
    if (chance(r, 0.3)) sNode(`sm${i}.x`, `sm${i}`, 9);
  }
  sNode('sscene', null, 0);
  pairRow('sscene', 'tscene');
  order = 1;
  for (let i = 0; i < masters.length; i++) for (let k = 0, n = int(r, 4); k < n; k++) {
    const id = `si${i}.${k}`;
    const members = S.filter(n => n.id === `sm${i}` || n.id.startsWith(`sm${i}.`));
    const map = new Map();
    const swapped = masters.length > 1 && chance(r, 0.15) ? `sm${(i + 1) % masters.length}` : null;
    for (const m of members) {
      const cid = m.id === `sm${i}` ? id : `${id}/${m.id}`;
      map.set(m.id, cid);
      const isRoot = m.parent === null;
      const c = sNode(cid, isRoot ? 'sscene' : map.get(m.parent), isRoot ? order++ : m.order, m.id, isRoot ? swapped : null);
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
    if (x < 0.35) s.facts[a] = { set: value() };
    else if (x < 0.5) s.facts[a] = { set: value(), inherited: true };
    else if (x < 0.62) s.facts[a] = { unset: true };
  }
  const keys = [...new Set(S.flatMap(s => s.names.map(n => n.key)))];
  for (let n = 0, m = 6 + int(r, 10); n < m; n++)
    rows[int(r, 3)].push([pick(r, keys), pick(r, ATTRS), pick(r, ['.', '.', './pa', './pb', `=${pick(r, tIds)}`]), pick(r, TATTRS)]);
  for (let n = 0, m = int(r, 3); n < m; n++) rows[int(r, 3)].push([`k:${pick(r, sIds)}`, '', 'none', '']);
  if (plain.length > 1 && chance(r, 0.35)) rows[int(r, 3)].push([`k:${pick(r, plain.slice(1))}`, '', 'pass', '']);
  for (let n = 0, m = int(r, 3); n < m; n++) rows[int(r, 3)].push([pick(r, keys), '', `./${pick(r, PARTS)}`, '']);
  const generic = keys.filter(k => !k.startsWith('k:'));
  for (let n = 0, m = int(r, 2); n < m; n++) rows[int(r, 3)].push([pick(r, generic), '', `=${pick(r, T).id}`, '']);

  const records = [];
  for (let n = 0, m = int(r, 3); n < m; n++) records.push([pick(r, sIds), chance(r, 0.3) ? 'tgone' : pick(r, T).id]);
  const claims = [];
  for (let n = 0, m = int(r, 4); n < m; n++) claims.push([pick(r, tIds), pick(r, TATTRS)]);
  const written = [];
  for (let n = 0, m = int(r, 4); n < m; n++) written.push([pick(r, sIds), pick(r, tIds), pick(r, TATTRS)]);

  return { S: { nodes: S }, T: { nodes: T, complete: true }, rules: rows, own: { records, claims, written } };
}

const run = w => reconcile(w.S, w.T, w.rules, w.own);
const clone = x => JSON.parse(JSON.stringify(x));


const backendOf = w => ({
  nodes: new Map(w.T.nodes.map(n => [n.id, clone(n)])),
  values: new Map(),
  records: clone(w.own.records),
  written: clone(w.own.written ?? []),
});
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
  const writtenSet = new Set((B.written ?? []).map(canon));
  const ids = new Map();
  const { node, at, value } = resolverOf(nodes, ids);
  const addParts = (id, parts) => { for (const p of parts) nodes.get(id).parts[p] ??= `${id}#${p}`; };
  const copyKids = (src, id) => {
    const inside = subtree(nodes, src);
    const map = new Map([[src, id]]);
    const make = (from, nid, par, ord) => nodes.set(nid, { id: nid, parent: par, order: ord, from, parts: Object.fromEntries(Object.keys(nodes.get(from).parts).map(p => [p, `${nid}#${p}`])) });
    for (const d of inside) { const n = nodes.get(d); map.set(d, `${id}~${d}`); make(d, `${id}~${d}`, map.get(n.parent), n.order); }
  };
  const copy = (src, id, parent, order) => {
    nodes.set(id, { id, parent, order, from: src, parts: Object.fromEntries(Object.keys(nodes.get(src).parts).map(p => [p, `${id}#${p}`])) });
    copyKids(src, id);
  };
  const replaceNode = (id, to) => {
    const oldMembers = subtree(nodes, id, n => member(nodes, n));
    const removed = new Set(oldMembers);
    for (const d of oldMembers) {
      const dn = nodes.get(d);
      if (dn) for (const pid of Object.values(dn.parts)) removed.add(pid);
      nodes.delete(d);
    }
    const cur = nodes.get(id);
    cur.from = to;
    for (const p of Object.keys(nodes.get(to).parts)) cur.parts[p] ??= `${id}#${p}`;
    copyKids(to, id);
    for (const k of [...writtenSet]) {
      const [, t] = JSON.parse(k);
      if (removed.has(t)) writtenSet.delete(k);
    }
  };
  for (const r of plan.replaces ?? []) {
    if (r.target.node !== undefined) {
      replaceNode(r.target.node, r.to);
      if (!records.some(([s, t]) => s === r.seed && t === r.target.node)) records.push([r.seed, r.target.node]);
    }
  }
  const seedReplaces = new Map((plan.replaces ?? []).filter(r => r.target.seed !== undefined).map(r => [r.target.seed, r]));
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
        if (seedReplaces.has(c.seed)) {
          replaceNode(hits[0], seedReplaces.get(c.seed).to);
          if (!records.some(([s, t]) => s === c.seed && t === hits[0])) records.push([c.seed, hits[0]]);
        }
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
  const partOwner = new Map();
  for (const n of nodes.values()) for (const pid of Object.values(n.parts)) partOwner.set(pid, n.id);
  for (const p of plan.puts) {
    const tid = at(p.target);
    values.set(canon([tid, p.attr]), value(p.v));
    const owner = nodes.get(partOwner.get(tid) ?? tid);
    if (owner?.from != null) for (const [s] of p.by) writtenSet.add(canon([s, tid, p.attr]));
  }
  for (const c of plan.clears) {
    const tid = at(c.target);
    values.delete(canon([tid, c.attr]));
    for (const [s] of c.by) writtenSet.delete(canon([s, tid, c.attr]));
  }
  return { nodes, values, records, written: [...writtenSet].map(x => JSON.parse(x)), ids };
}

const changes = (B, plan) => {
  const { at, value } = resolverOf(B.nodes, new Map());
  return plan.creates.length
    + (plan.replaces?.length ?? 0)
    + plan.puts.filter(p => B.values.get(canon([at(p.target), p.attr])) === undefined || canon(B.values.get(canon([at(p.target), p.attr]))) !== canon(value(p.v))).length
    + plan.clears.filter(c => B.values.has(canon([at(c.target), c.attr]))).length;
};

const step = (w, B) => {
  const out = reconcile(w.S, targetIR(B), w.rules, { records: B.records, claims: w.own.claims, written: B.written });
  return { out, B: apply(B, out.plan) };
};


const SORTS = ['S', 'T', 'K', 'A', 'B', 'P', 'V'];
function labelsOf(w) {
  const L = Object.fromEntries(SORTS.map(s => [s, new Set()]));
  const val = v => Array.isArray(v) ? v.forEach(val) : v && typeof v === 'object' ? (v.$ref !== undefined ? L.S.add(v.$ref) : Object.values(v).forEach(val)) : L.V.add(v);
  for (const n of w.S.nodes) {
    L.S.add(n.id);
    if (n.from != null) L.S.add(n.from);
    if (n.proto != null) L.S.add(n.proto);
    n.names.forEach(x => L.K.add(x.key));
    for (const [a, f] of Object.entries(n.facts)) { L.A.add(a); if ('set' in f) val(f.set); }
  }
  for (const n of w.T.nodes) { L.T.add(n.id); for (const [p, id] of Object.entries(n.parts)) { L.P.add(p); L.T.add(id); } }
  for (const row of w.rules.flat()) {
    L.K.add(row[0]);
    if (row[1]) L.A.add(row[1]);
    if (row[3]) L.B.add(row[3]);
    if (row[2].startsWith('=') || row[2].startsWith('^')) L.T.add(row[2].slice(1));
    else if (row[2].startsWith('./')) L.P.add(row[2].slice(2));
  }
  for (const [s, t] of w.own.records) { L.S.add(s); L.T.add(t); }
  for (const [t, b] of w.own.claims) { L.T.add(t); L.B.add(b); }
  for (const [s, t, b] of w.own.written ?? []) { L.S.add(s); L.T.add(t); L.B.add(b); }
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
  const target = t => (t === '.' || t === 'none' || t === 'pass' ? t : t.startsWith('./') ? `./${h.P(t.slice(2))}` : `${t[0]}${h.T(t.slice(1))}`);
  return {
    S: { nodes: w.S.nodes.map(n => ({
      id: h.S(n.id),
      parent: n.parent === null ? null : h.S(n.parent),
      order: n.order,
      from: n.from === null ? null : h.S(n.from),
      proto: n.proto == null ? null : h.S(n.proto),
      names: n.names.map(x => ({ key: h.K(x.key), reach: x.reach })),
      facts: Object.fromEntries(Object.entries(n.facts).map(([a, f]) => [h.A(a), 'set' in f ? { set: val(f.set), ...(f.inherited ? { inherited: true } : {}) } : f])),
    })) },
    T: { complete: w.T.complete, nodes: w.T.nodes.map(n => ({ id: h.T(n.id), parent: n.parent === null ? null : h.T(n.parent), order: n.order, from: n.from === null ? null : h.T(n.from),
      parts: Object.fromEntries(Object.entries(n.parts).map(([p, id]) => [h.P(p), h.T(id)])) })) },
    rules: w.rules.map(t => t.map(([k, a, tg, b]) => [h.K(k), a && h.A(a), target(tg), b && h.B(b)])),
    own: {
      records: w.own.records.map(([s, t]) => [h.S(s), h.T(t)]),
      claims: w.own.claims.map(([t, b]) => [h.T(t), h.B(b)]),
      written: (w.own.written ?? []).map(([s, t, b]) => [h.S(s), h.T(t), h.B(b)]),
    },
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
  const supp = x => {
    const g = { ...x };
    if (x.source !== undefined) g.source = h.S(x.source);
    if (x.attr !== undefined) g.attr = h.A(x.attr);
    if (x.target !== undefined) g.target = ref(x.target);
    if (x.tattr !== undefined) g.tattr = h.B(x.tattr);
    if (x.by !== undefined) g.by = x.by.map(([s, a]) => [h.S(s), h.A(a)]);
    return g;
  };
  return {
    plan: {
      pairs: out.plan.pairs.map(([s, t, via]) => [h.S(s), h.T(t), via]),
      absorbed: (out.plan.absorbed ?? []).map(h.S),
      creates: out.plan.creates.map(c => ({ ...c, seed: h.S(c.seed), parent: ref(c.parent), after: ref(c.after), from: c.from === null ? null : h.T(c.from), parts: c.parts.map(h.P) })),
      replaces: out.plan.replaces.map(r => ({ seed: h.S(r.seed), target: ref(r.target), from: r.from === null ? null : h.T(r.from), to: h.T(r.to) })),
      puts: out.plan.puts.map(p => ({ target: ref(p.target), attr: h.B(p.attr), v: val(p.v), by: p.by.map(([s, a]) => [h.S(s), h.A(a)]) })),
      clears: out.plan.clears.map(c => ({ target: ref(c.target), attr: h.B(c.attr), by: c.by.map(([s, a]) => [h.S(s), h.A(a)]) })),
    },
    suppressed: out.suppressed.map(supp),
    faults: out.faults.map(fault),
    needs: out.needs.map(h.T),
  };
};

const asSets = out => canon({
  plan: Object.fromEntries(Object.entries(out.plan).map(([k, xs]) => [k, xs.map(x => canon(x.by ? { ...x, by: x.by.map(canon).sort() } : x.parts ? { ...x, parts: [...x.parts].sort() } : x)).sort()])),
  suppressed: out.suppressed.map(x => canon(x.by ? { ...x, by: x.by.map(canon).sort() } : x)).sort(),
  faults: out.faults.map(f => canon(f.targets ? { ...f, targets: [...f.targets].sort() } : f.refs ? { ...f, refs: [...f.refs].sort() } : f)).sort(),
  needs: [...out.needs].sort(),
});


test('LAW Ax3 totality: κ returns a plan, suppressed, faults and needs for any input, never throws', () => {
  const junk = r => pick(r, [null, undefined, 0, 'x', [], {}, { nodes: 5 }, [[1, 2]], { nodes: [null, { id: 3 }] }]);
  forAll('totality', 1, r => {
    const w = world(r);
    const S = w.S.nodes, T = w.T.nodes;
    for (let n = 0, m = 1 + int(r, 6); n < m; n++) switch (int(r, 12)) {
      case 0: S.push(clone(pick(r, S))); break;
      case 1: { const a = pick(r, S), b = pick(r, S); a.parent = b.id; b.parent = a.id; break; }
      case 2: { const a = pick(r, S), b = pick(r, S); a.from = b.id; b.from = a.id; break; }
      case 3: pick(r, S).from = 'nowhere'; break;
      case 4: pick(r, T).parent = 'nowhere'; break;
      case 5: { const a = pick(r, T), b = pick(r, T); a.from = b.id; b.from = a.id; break; }
      case 6: w.rules[int(r, 3)].push(pick(r, [[1, 2, 3, 4], ['k', 'a'], ['', '', '=x', ''], ['k', '', '.', 'b'], null, 'row'])); break;
      case 7: pick(r, S).facts = pick(r, [null, 5, { a1: 3 }, { a1: { set: undefined } }]); break;
      case 8: w.own.records.push(pick(r, [null, ['x'], [1, 2], ['nobody', 'tm0']])); break;
      case 9: w.own.claims.push(pick(r, [null, ['x'], [1, 2]])); break;
      case 10: { const a = pick(r, S), b = pick(r, S); a.proto = b.id; b.proto = a.id; break; }
      default: w.T.complete = chance(r, 0.5);
    }
    const args = chance(r, 0.1) ? [junk(r), junk(r), junk(r), junk(r)] : [w.S, w.T, w.rules, w.own];
    const out = reconcile(...args);
    for (const k of ['pairs', 'creates', 'replaces', 'puts', 'clears']) assert.ok(Array.isArray(out.plan[k]));
    assert.ok(Array.isArray(out.suppressed) && Array.isArray(out.faults) && Array.isArray(out.needs));
  });
});

test('LAW Ax3 malformed ownership: bad claims and written entries are reported as malformed faults', () => {
  const out = reconcile({ nodes: [] }, { nodes: [] }, [], {
    records: [['bad']],
    claims: [null, ['only-one'], [1, 'b']],
    written: [['only', 'two'], [1, 't', 'b']],
  });
  assert.equal(out.faults.filter(f => f.kind === 'malformed' && f.side === 'ownership').length, 6);
});

test('LAW Ax2 naturality: relabelling every opaque label commutes with κ (including proto, pass, inherited, written, replaces, suppressed)', () => {
  let nonEmpty = 0, hadSuppressed = 0;
  forAll('naturality', 2, r => {
    const w = world(r);
    const h = permutationOf(r, labelsOf(w));
    const out = run(w);
    if (out.plan.puts.length && out.plan.creates.length) nonEmpty++;
    if (out.suppressed.length) hadSuppressed++;
    assert.equal(asSets(run(relabelWorld(w, h))), asSets(relabelOut(out, h)));
  });
  assert.ok(nonEmpty > TRIALS / 4 && hadSuppressed > TRIALS / 2, `vacuous: ${nonEmpty} puts+creates, ${hadSuppressed} suppressed`);
});

test('LAW Ax7 order: permuting rows within a table, nodes, facts, records, claims and written leaves κ unchanged', () => {
  forAll('order', 3, r => {
    const w = world(r);
    const v = clone(w);
    v.S.nodes = shuffle(r, v.S.nodes).map(n => ({ ...n, facts: Object.fromEntries(shuffle(r, Object.entries(n.facts))) }));
    v.T.nodes = shuffle(r, v.T.nodes).map(n => ({ ...n, parts: Object.fromEntries(shuffle(r, Object.entries(n.parts))) }));
    v.rules = v.rules.map(t => shuffle(r, t));
    v.own = { records: shuffle(r, v.own.records), claims: shuffle(r, v.own.claims), written: shuffle(r, v.own.written) };
    assert.equal(canon(run(v)), canon(run(w)));
  });
});

test('LAW Ax7 precedence: an earlier table outranks a later one, shadowed losers are reported in suppressed, and equal rank with different values is a conflict', () => {
  const S = { nodes: [{ id: 'r', parent: null, order: 0, names: [{ key: 'kr', reach: 'spec' }], facts: {} },
    { id: 's', parent: 'r', order: 0, names: [{ key: 'k', reach: 'spec' }], facts: { a: { set: 1 }, b: { set: 2 } } }] };
  const T = { nodes: [{ id: 'tr', parent: null, order: 0, parts: {} }, { id: 't', parent: 'tr', order: 0, parts: {} }], complete: true };
  const pair = [['kr', '', '=tr', ''], ['k', '', '=t', '']];
  const own = { records: [], claims: [], written: [] };
  const ranked = reconcile(S, T, [[...pair, ['k', 'a', '.', 'x']], [['k', 'b', '.', 'x']]], own);
  assert.deepEqual(ranked.plan.puts.map(p => p.v), [1]);
  assert.deepEqual(ranked.suppressed.filter(x => x.kind === 'shadowed').map(x => [x.source, x.attr, x.rank, x.winnerRank]), [['s', 'b', [0, 1], [0, 0]]]);
  const tied = reconcile(S, T, [[...pair, ['k', 'a', '.', 'x'], ['k', 'b', '.', 'x']]], own);
  assert.deepEqual(tied.plan.puts, []);
  assert.deepEqual(tied.faults, [{ kind: 'conflict', slot: { target: { node: 't' }, attr: 'x' } }]);
});

test('LAW Ax6 no clobbering: rules matched through generic names never touch a target the system does not own, and non-owned swaps are blocked', () => {
  let blocked = 0, landed = 0;
  const specOnly = w => ({ ...w, rules: w.rules.map(t => t.filter(([k, a]) => a === '' || k.startsWith('k:'))) });
  const onNodes = out => canon({
    puts: out.plan.puts.filter(p => p.target.node !== undefined),
    clears: out.plan.clears.filter(c => c.target.node !== undefined),
    replaces: out.plan.replaces.filter(r => r.target.node !== undefined),
    conflicts: out.faults.filter(f => f.slot?.target.node !== undefined),
  });
  forAll('no clobbering', 4, r => {
    const w = world(r);
    w.own.records = [];
    const full = run(w), spec = run(specOnly(w));
    assert.deepEqual(full.plan.replaces.filter(x => x.target.node !== undefined), [], 'with no records, an unowned node was replaced');
    assert.equal(onNodes(full), onNodes(spec), 'with no records, generic rows changed a write on an existing target');
    if (canon(full.plan) !== canon(spec.plan)) blocked++;
    const once = step(w, backendOf(w)).B;
    const again = reconcile(w.S, targetIR(once), w.rules, { records: once.records, claims: w.own.claims, written: once.written });
    const againSpec = reconcile(w.S, targetIR(once), specOnly(w).rules, { records: once.records, claims: w.own.claims, written: once.written });
    if (onNodes(again) !== onNodes(againSpec)) landed++;
  });
  assert.ok(blocked > 10 && landed > 10, `vacuous: generic rows mattered in ${blocked} trials, landed on owned targets in ${landed}`);
});

test('LAW Ax6 claims: a claimed slot is never written or cleared, and is reported in suppressed(claimed)', () => {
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
    if (writes(unclaimed).some(x => claimed.has(canon([x.target.node, x.attr])))) {
      assert.ok(out.suppressed.some(s => s.kind === 'claimed'), 'blocked claim was not reported in suppressed');
      bit++;
    }
  });
  assert.ok(bit > TRIALS / 4, `vacuous: claims blocked a write in only ${bit} trials`);
});

test('LAW Ax8 fixpoint: after apply (including replaces and 1-shot written->clear), κ plans no change and is idempotent', () => {
  let created = 0, implied = 0, replaced = 0;
  forAll('fixpoint', 6, r => {
    const w = world(r);
    const first = step(w, backendOf(w));
    if (first.out.plan.creates.length) created++;
    if (first.out.plan.creates.some(c => c.implied)) implied++;
    if (first.out.plan.replaces.length) replaced++;
    const origT = new Set(w.T.nodes.map(n => n.id));
    const second = step(w, first.B);
    const newlyDerived = second.out.plan.pairs.some(([s, t, via]) => via === 'derived' && !origT.has(t) && first.out.plan.absorbed?.includes(s));
    if (newlyDerived) {
      const third = step(w, second.B);
      assert.deepEqual(third.out.plan.creates, [], 'third run still creates');
      assert.deepEqual(third.out.plan.replaces, [], 'third run still replaces');
      assert.equal(changes(second.B, third.out.plan), 0, 'third run still changes values');
      const fourth = step(w, third.B);
      assert.equal(canon(fourth.out), canon(third.out), 'κ is not idempotent after 2-step derived convergence');
    } else {
      assert.deepEqual(second.out.plan.creates, [], 'second run still creates');
      assert.deepEqual(second.out.plan.replaces, [], 'second run still replaces');
      assert.equal(changes(first.B, second.out.plan), 0, 'second run still changes values');
      const third = step(w, second.B);
      assert.equal(canon(third.out), canon(second.out), 'κ is not idempotent after convergence');
    }
  });
  assert.ok(created > TRIALS / 2 && implied > 10, `vacuous: ${created} created, ${implied} implied, ${replaced} replaced`);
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
    const own = { records: B.records, claims: w.own.claims, written: B.written };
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

test('LAW Ax5 Totality conservation: every node and every matching write candidate is accounted for (zero silent drops)', () => {
  const BLOCKING = new Set(['conflict', 'ambiguous', 'unplaced']);
  let checkedCands = 0;
  forAll('coverage', 9, r => {
    const w = world(r);
    const out = run(w);
    const byId = new Map(w.S.nodes.map(n => [n.id, n]));
    const none = new Set(w.rules.flat().filter(row => row[2] === 'none').map(row => row[0]));
    const pass = new Set(w.rules.flat().filter(row => row[2] === 'pass').map(row => row[0]));
    const paired = new Set(out.plan.pairs.map(([s]) => s));
    const absorbed = new Set(out.plan.absorbed ?? []);
    const created = new Set(out.plan.creates.map(c => c.seed));
    const blocked = new Set(out.faults.filter(f => BLOCKING.has(f.kind) && f.source !== undefined).map(f => f.source));
    const chain = id => { const xs = []; for (let x = id; x != null; x = byId.get(x).parent) xs.push(x); return xs; };
    const isExcluded = id => chain(id).some(x => byId.get(x).names.some(k => k.reach === 'spec' && none.has(k.key)));
    const isPassed = id => !isExcluded(id) && byId.get(id).names.some(k => k.reach === 'spec' && pass.has(k.key));
    for (const n of w.S.nodes) {
      if (paired.has(n.id) || absorbed.has(n.id) || created.has(n.id) || isPassed(n.id)) continue;
      if (isExcluded(n.id)) continue;
      assert.ok(chain(n.id).some(x => blocked.has(x)), `${n.id} was silently dropped`);
    }
    const wonBy = new Set([...out.plan.puts, ...out.plan.clears].flatMap(x => x.by.map(([s, a]) => canon([s, a, x.attr]))));
    const suppBy = new Set(out.suppressed.filter(x => x.attr !== undefined).map(x => canon([x.source, x.attr, x.tattr])));
    const faultMissing = new Set(out.faults.filter(f => f.kind === 'missing-part').map(f => canon([f.source, f.part])));
    const faultDead = new Set(out.faults.filter(f => f.kind === 'dead-target').map(f => canon([f.source, f.target])));
    const faultRef = new Set(out.faults.filter(f => f.kind === 'unpaired-ref').map(f => canon([f.source, f.attr])));
    const faultConflict = new Set(out.faults.filter(f => f.kind === 'conflict' && f.slot).map(f => f.slot.attr));
    const needSet = new Set(out.needs);
    for (const n of w.S.nodes) {
      if (isExcluded(n.id)) continue;
      for (const name of n.names) {
        for (const [k, a, tg, b] of w.rules.flat()) {
          if (k !== name.key || a === '' || b === '' || !n.facts[a]) continue;
          checkedCands++;
          const ok = wonBy.has(canon([n.id, a, b]))
            || suppBy.has(canon([n.id, a, b]))
            || (tg.startsWith('./') && faultMissing.has(canon([n.id, tg.slice(2)])))
            || (tg.startsWith('=') && (faultDead.has(canon([n.id, tg.slice(1)])) || needSet.has(tg.slice(1))))
            || faultRef.has(canon([n.id, a]))
            || faultConflict.has(b);
          assert.ok(ok, `write candidate (${n.id}, ${a} -> ${tg}.${b}) was silently dropped`);
        }
      }
    }
  });
  assert.ok(checkedCands > 1000, `vacuous: only ${checkedCands} write candidates verified`);
});

test('LAW Ax4 specific pairing: a pair row matched through a generic name pairs nothing and is reported in suppressed(gen-spec-only)', () => {
  let shared = 0;
  forAll('specific pairing', 11, r => {
    const w = world(r);
    const S = w.S.nodes;
    const generic = [...new Set(S.flatMap(n => n.names.filter(x => x.reach === 'gen').map(x => x.key)))];
    const key = pick(r, generic), t = pick(r, w.T.nodes).id;
    const more = { ...w, rules: w.rules.map((tb, i) => (i === int(r, 3) ? [...tb, [key, '', `=${t}`, '']] : tb)) };
    if (more.rules.every((tb, i) => tb.length === w.rules[i].length)) more.rules[0] = [...more.rules[0], [key, '', `=${t}`, '']];
    const a = run(w), b = run(more);
    assert.equal(canon(b.plan), canon(a.plan), `pair row on generic name ${key} changed the plan`);
    assert.equal(canon(b.faults), canon(a.faults), `pair row on generic name ${key} changed faults`);
    assert.equal(canon(b.needs), canon(a.needs), `pair row on generic name ${key} changed needs`);
    const byId = new Map(S.map(n => [n.id, n]));
    const none = new Set(w.rules.flat().filter(row => row[2] === 'none').map(row => row[0]));
    const pass = new Set(w.rules.flat().filter(row => row[2] === 'pass').map(row => row[0]));
    const isExcl = id => { for (let x = id; x != null; x = byId.get(x).parent) if (byId.get(x).names.some(k => k.reach === 'spec' && none.has(k.key))) return true; return false; };
    const isPass = id => byId.get(id).names.some(k => k.reach === 'spec' && pass.has(k.key));
    if (S.some(n => !isExcl(n.id) && !isPass(n.id) && n.names.some(x => x.key === key && x.reach === 'gen')))
      assert.ok(b.suppressed.some(x => x.kind === 'gen-spec-only' && x.target?.node === t), 'generic pair row not reported in suppressed');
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
    for (const k of ['pairs', 'replaces', 'puts', 'clears']) assert.equal(canon(b.plan[k]), canon(a.plan[k]), `a part declaration changed ${k}`);
    const strip = c => (c.seed === s.id ? { ...c, parts: c.parts.filter(p => p !== part) } : c);
    const sortC = xs => [...xs].sort((x, y) => (canon(x) < canon(y) ? -1 : canon(x) > canon(y) ? 1 : 0));
    assert.equal(canon(sortC(b.plan.creates.map(strip))), canon(sortC(a.plan.creates)), 'a part declaration changed another create');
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
          if (n.facts[a].set !== undefined && JSON.stringify(n.facts[a].set).includes('$ref')) continue;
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
  return { S: { nodes: S }, T: { nodes: T, complete: true }, rules: rows, own: { records: [], claims: [], written: [] }, meta, js };
}

test('LAW Ax4 derivation chain: a node derives to the nearest unbound target in its parent\'s counterpart whose chain reaches its master\'s counterpart', () => {
  let deep = 0, tied = 0, shared = 0, stolen = 0, implied = 0;
  forAll('derivation chain', 14, r => {
    for (const w of [world(r), chainWorld(r)]) {
      const out = run(w);
      const T = new Map(w.T.nodes.map(n => [n.id, n])), S = new Map(w.S.nodes.map(n => [n.id, n]));
      const pairOf = new Map(out.plan.pairs.map(([s, t]) => [s, t]));
      const bound = new Set(out.plan.pairs.filter(([, , via]) => via !== 'derived').map(([, t]) => t));
      const passKeys = new Set(w.rules.flat().filter(row => row[2] === 'pass').map(row => row[0]));
      const isPassed = id => S.get(id)?.names.some(k => k.reach === 'spec' && passKeys.has(k.key));
      const effParent = id => { let p = S.get(id)?.parent ?? null; while (p != null && isPassed(p)) p = S.get(p)?.parent ?? null; return p; };
      const slotMaster = id => { for (let x = S.get(id)?.from ?? null; x != null; x = S.get(x)?.from ?? null) if (pairOf.has(x)) return pairOf.get(x); return undefined; };
      const steps = (t, m) => { const seen = new Set(); let d = 0; for (let x = T.get(t)?.from; x != null && !seen.has(x); x = T.get(x).from) { d++; seen.add(x); if (x === m) return d; } return Infinity; };
      const unboundBelow = p => { const out = []; const stack = w.T.nodes.filter(n => n.parent === p).map(n => n.id); while (stack.length) { const x = stack.pop(); if (bound.has(x)) continue; out.push(x); stack.push(...w.T.nodes.filter(n => n.parent === x).map(n => n.id)); } return out; };
      const derived = out.plan.pairs.filter(([, , via]) => via === 'derived');
      for (const [s, t] of derived) {
        const m = slotMaster(s), scope = pairOf.get(effParent(s));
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

test('LAW place rows: a place can narrow a paired parent\'s scope but cannot escape its subtree', () => {
  let under = 0, outside = 0, nested = 0;
  forAll('place', 11, r => {
    const w = world(r);
    const out = run(w);
    const byId = new Map(w.S.nodes.map(n => [n.id, n]));
    const paired = new Map(out.plan.pairs.map(([s, t]) => [s, t]));
    const none = new Set(w.rules.flat().filter(row => row[2] === 'none').map(row => row[0]));
    const pass = new Set(w.rules.flat().filter(row => row[2] === 'pass').map(row => row[0]));
    const excluded = id => { for (let x = id; x != null; x = byId.get(x).parent) if (byId.get(x).names.some(k => k.reach === 'spec' && none.has(k.key))) return true; return false; };
    const passed = id => byId.get(id).names.some(k => k.reach === 'spec' && pass.has(k.key));
    const effParent = id => { let p = byId.get(id).parent; while (p != null && passed(p)) p = byId.get(p).parent; return p; };
    const free = w.S.nodes.filter(n => !paired.has(n.id) && !excluded(n.id) && !passed(n.id));
    if (!free.length) return;
    const s = pick(r, free);
    const T = pick(r, w.T.nodes).id;
    const placed = clone(w);
    placed.rules.push([[`k:${s.id}`, '', `^${T}`, '']]);
    const after = run(placed);
    const tByParent = new Map(); for (const t of w.T.nodes) tByParent.set(t.parent, [...(tByParent.get(t.parent) ?? []), t.id]);
    const below = id => { const out = new Set(); const st = [id]; while (st.length) { const x = st.pop(); for (const k of tByParent.get(x) ?? []) { out.add(k); st.push(k); } } return out; };
    const ep = effParent(s.id);
    const parentPair = ep != null ? paired.get(ep) : undefined;
    const mine = after.plan.creates.find(c => c.seed === s.id);
    if (parentPair !== undefined && parentPair !== T && !below(parentPair).has(T)) {
      assert.equal(mine, undefined);
      assert.ok(after.faults.some(f => f.kind === 'conflict' && f.source === s.id));
      outside++;
      return;
    }
    if (mine && parentPair !== undefined && parentPair !== T) nested++;
    const pair = after.plan.pairs.find(([x]) => x === s.id)?.[1];
    if (mine) { assert.deepEqual(mine.parent, { node: T }, `${s.id} created under ${canon(mine.parent)}, not its place ${T}`); under++; return; }
    if (pair !== undefined) { assert.ok(pair === T || below(T).has(pair) || paired.get(s.id) === pair, `${s.id} paired to ${pair}, outside its place ${T}`); return; }
    assert.ok(after.faults.some(f => f.source === s.id), `${s.id} placed at ${T} was neither paired, created nor faulted`);
  });
  assert.ok(under > TRIALS / 4 && outside > 10 && nested > 0, `vacuous: ${under} placed, ${outside} out of scope, ${nested} nested`);
});

const named = (id, parent = null, extra = {}) => ({ id, parent, names: [{ key: id, reach: 'spec' }], ...extra });

test('Explicit child mounts isolate sibling order across a passed wrapper and only accept a live, unique place', () => {
  const S = { nodes: [named('p'), named('wrap', 'p'), named('one', 'wrap'), named('two', 'p'), named('three', 'p'), named('four', 'p')] };
  const T = { nodes: [{ id: 'A' }, { id: 'middle', parent: 'A' }, { id: 'B', parent: 'middle' }] };
  const place = (targets, target = T) => reconcile(S, target, [[['p', '', '=A', ''], ['wrap', '', 'pass', ''],
    ...targets.map(t => ['one', '', '^' + t, '']), ['three', '', '^B', '']]], {});
  const out = place(['B']);
  assert.deepEqual(out.faults, []);
  assert.deepEqual(Object.fromEntries(out.plan.creates.map(c => [c.seed, [c.parent, c.after]])), {
    one: [{ node: 'B' }, null], two: [{ node: 'A' }, null],
    three: [{ node: 'B' }, { seed: 'one' }], four: [{ node: 'A' }, { seed: 'two' }],
  });
  const dead = place(['gone']), wait = place(['gone'], { ...T, complete: false }), tied = place(['A', 'B']);
  assert.deepEqual(dead.faults, [{ kind: 'dead-target', source: 'one', target: 'gone' }]);
  assert.deepEqual(wait.needs, ['gone']);
  assert.deepEqual(tied.faults, [{ kind: 'conflict', source: 'one', targets: ['A', 'B'] }]);
  for (const blocked of [dead, wait, tied]) assert.ok(!blocked.plan.creates.some(c => c.seed === 'one'));
});

test('Explicit places restrict derivation before matching and cannot redirect existing records', () => {
  const S = { nodes: [named('p'), named('m'), named('s', 'p', { from: 'm' })] };
  const T = { nodes: [{ id: 'M' }, { id: 'A' }, { id: 'B', parent: 'A' }, { id: 'outside' },
    { id: 'first', parent: 'A', from: 'M' }, { id: 'second', parent: 'B', from: 'M' }] };
  const place = (t, records = []) => reconcile(S, T, [[['p', '', '=A', ''], ['m', '', '=M', ''], ['s', '', '^' + t, '']]], { records });
  const selected = place('B');
  assert.deepEqual(selected.faults, []);
  assert.deepEqual(selected.plan.pairs.find(([s]) => s === 's'), ['s', 'second', 'derived']);
  const blocked = place('outside');
  assert.deepEqual(blocked.faults, [{ kind: 'conflict', source: 's', targets: ['A', 'outside'] }]);
  assert.ok(!blocked.plan.pairs.some(([s]) => s === 's'));
  assert.deepEqual(blocked.plan.creates, []);
  const fixed = place('B', [['s', 'first']]);
  assert.deepEqual(fixed.plan.pairs.find(([s]) => s === 's'), ['s', 'first', 'record']);
  assert.deepEqual(fixed.plan.creates, []);
});

test('A child cannot mount on an old member removed by its parent swap', () => {
  const S = { nodes: [named('new'), named('p', null, { proto: 'new' }), named('s', 'p')] };
  const T = { nodes: [{ id: 'Old' }, { id: 'OldSlot', parent: 'Old' }, { id: 'New' },
    { id: 'A', from: 'Old' }, { id: 'B', parent: 'A', from: 'OldSlot' }] };
  const out = reconcile(S, T, [[['new', '', '=New', ''], ['s', '', '^B', '']]], { records: [['p', 'A']] });
  assert.equal(out.plan.replaces[0].to, 'New');
  assert.deepEqual(out.plan.creates, []);
  assert.deepEqual(out.faults, [{ kind: 'conflict', source: 's', targets: ['A', 'B'] }]);
});

test('An explicit mount opens only the selected ordinary branch of a sealed instance', () => {
  const S = { nodes: [named('m'), named('wrapper', 'm'), named('leaf', 'wrapper'), named('p', null, { proto: 'm' }),
    named('s', 'p', { from: 'wrapper' }), named('child', 's', { from: 'leaf' }), named('peer', 'p', { from: 'wrapper' })] };
  const T = { nodes: [{ id: 'M' }, { id: 'A', from: 'M' }, { id: 'B', parent: 'A' }] };
  const rules = [['p', '', '=A', ''], ['m', '', '=M', '']];
  assert.deepEqual(reconcile(S, T, [rules], {}).plan.absorbed, ['child', 'peer', 's']);
  for (const policy of [{}, { insertions: true }]) {
    const out = reconcile(S, T, [[...rules, ['s', '', '^B', '']]], {}, policy);
    assert.deepEqual(out.faults, []);
    assert.deepEqual(out.plan.absorbed, ['peer']);
    assert.deepEqual(out.plan.creates.find(c => c.seed === 's').parent, { node: 'B' });
    assert.deepEqual(out.plan.creates.find(c => c.seed === 'child').parent, { seed: 's' });
  }
});

test('LAW pass wrapper: [key, "", "pass", ""] propagates scope to children without creating/pairing the wrapper', () => {
  const S = { nodes: [
    { id: 'm', parent: null, order: 0, names: [{ key: 'km', reach: 'spec' }], facts: {} },
    { id: 'm/lbl', parent: 'm', order: 0, names: [{ key: 'km/lbl', reach: 'spec' }], facts: {} },
    { id: 'inst', parent: null, order: 1, from: 'm', names: [{ key: 'ki', reach: 'spec' }], facts: {} },
    { id: 'wrap', parent: 'inst', order: 0, names: [{ key: 'kw', reach: 'spec' }], facts: {} },
    { id: 'inst/lbl', parent: 'wrap', order: 0, from: 'm/lbl', names: [{ key: 'kl', reach: 'spec' }], facts: { a: { set: 'HI' } } },
  ] };
  const T = { nodes: [
    { id: 'tm', parent: null, order: 0, parts: {} },
    { id: 'tm/lbl', parent: 'tm', order: 0, parts: {} },
    { id: 'ti', parent: null, order: 1, from: 'tm', parts: {} },
    { id: 'ti/lbl', parent: 'ti', order: 0, from: 'tm/lbl', parts: {} },
  ], complete: true };
  const rules = [[['km', '', '=tm', ''], ['km/lbl', '', '=tm/lbl', ''], ['ki', '', '=ti', ''], ['kw', '', 'pass', ''], ['kl', 'a', '.', 'b']]];
  const out = reconcile(S, T, rules, { records: [['inst', 'ti']], claims: [], written: [] });
  assert.ok(!out.plan.pairs.some(([s]) => s === 'wrap'), 'pass wrapper must not pair');
  assert.ok(!out.plan.creates.some(c => c.seed === 'wrap'), 'pass wrapper must not create');
  assert.deepEqual(out.plan.pairs.find(([s]) => s === 'inst/lbl'), ['inst/lbl', 'ti/lbl', 'derived']);
  assert.deepEqual(out.plan.puts.map(p => [p.target, p.attr, p.v]), [[{ node: 'ti/lbl' }, 'b', 'HI']]);
});

test('LAW replaces + proto: nested swap replaces owned target and replays child overrides in one pass, reaching fixpoint on round 2', () => {
  const S = { nodes: [
    { id: 'btnA', parent: null, order: 0, names: [{ key: 'kA', reach: 'spec' }], facts: {} },
    { id: 'btnA/lbl', parent: 'btnA', order: 0, names: [{ key: 'kAl', reach: 'spec' }], facts: {} },
    { id: 'btnB', parent: null, order: 1, names: [{ key: 'kB', reach: 'spec' }], facts: {} },
    { id: 'btnB/lbl', parent: 'btnB', order: 0, names: [{ key: 'kBl', reach: 'spec' }], facts: {} },
    { id: 'dlg', parent: null, order: 2, names: [{ key: 'kD', reach: 'spec' }], facts: {} },
    { id: 'dlg/ok', parent: 'dlg', order: 0, from: 'btnA', names: [{ key: 'kDok', reach: 'spec' }], facts: {} },
    { id: 'dlg/cancel', parent: 'dlg', order: 1, from: 'btnA', names: [{ key: 'kDcan', reach: 'spec' }], facts: {} },
    { id: 'inst', parent: null, order: 3, from: 'dlg', names: [{ key: 'kI', reach: 'spec' }], facts: {} },
    { id: 'inst/ok', parent: 'inst', order: 0, from: 'dlg/ok', proto: 'btnB', names: [{ key: 'kIok', reach: 'spec' }], facts: {} },
    { id: 'inst/ok/lbl', parent: 'inst/ok', order: 0, from: 'btnB/lbl', names: [{ key: 'kIokl', reach: 'spec' }], facts: { a: { set: 'DANGER' } } },
    { id: 'inst/cancel', parent: 'inst', order: 1, from: 'dlg/cancel', names: [{ key: 'kIcan', reach: 'spec' }], facts: {} },
  ] };
  const T = { nodes: [
    { id: 'tA', parent: null, order: 0, parts: {} },
    { id: 'tA/lbl', parent: 'tA', order: 0, parts: {} },
    { id: 'tB', parent: null, order: 1, parts: {} },
    { id: 'tB/lbl', parent: 'tB', order: 0, parts: {} },
    { id: 'tD', parent: null, order: 2, parts: {} },
    { id: 'tD/ok', parent: 'tD', order: 0, from: 'tA', parts: {} },
    { id: 'tD/ok/lbl', parent: 'tD/ok', order: 0, from: 'tA/lbl', parts: {} },
    { id: 'tD/cancel', parent: 'tD', order: 1, from: 'tA', parts: {} },
    { id: 'tI', parent: null, order: 3, from: 'tD', parts: {} },
    { id: 'tI/ok', parent: 'tI', order: 0, from: 'tD/ok', parts: {} },
    { id: 'tI/ok/lbl', parent: 'tI/ok', order: 0, from: 'tD/ok/lbl', parts: {} },
    { id: 'tI/cancel', parent: 'tI', order: 1, from: 'tD/cancel', parts: {} },
  ], complete: true };
  const rules = [[
    ['kA', '', '=tA', ''], ['kAl', '', '=tA/lbl', ''], ['kB', '', '=tB', ''], ['kBl', '', '=tB/lbl', ''],
    ['kD', '', '=tD', ''], ['kDok', '', '=tD/ok', ''], ['kDcan', '', '=tD/cancel', ''], ['kI', '', '=tI', ''],
    ['kIokl', 'a', '.', 'b'],
  ]];
  // Unowned swap: blocked with mismatch + suppressed(non-owned-swap)
  const unowned = reconcile(S, T, rules, { records: [], claims: [], written: [] });
  assert.deepEqual(unowned.plan.replaces, []);
  assert.ok(unowned.faults.some(f => f.kind === 'mismatch' && f.source === 'inst/ok' && f.master === 'tB'));
  assert.ok(unowned.suppressed.some(x => x.kind === 'non-owned-swap' && x.source === 'inst/ok' && x.target?.node === 'tI/ok'));
  // Owned swap: replaces tI/ok -> tB, resolves child inst/ok/lbl via inCopy, writes DANGER in same pass, and converges on round 2
  const w = { S, T, rules, own: { records: [['inst', 'tI']], claims: [], written: [] } };
  const r1 = step(w, backendOf(w));
  assert.deepEqual(r1.out.plan.replaces, [{ seed: 'inst/ok', target: { node: 'tI/ok' }, from: 'tD/ok', to: 'tB' }]);
  assert.ok(r1.out.plan.creates.some(c => c.seed === 'inst/ok/lbl' && c.implied && c.from === 'tB/lbl'));
  assert.ok(r1.out.plan.puts.some(p => p.target.seed === 'inst/ok/lbl' && p.v === 'DANGER'));
  const r2 = step(w, r1.B);
  assert.deepEqual(r2.out.plan.replaces, []);
  assert.deepEqual(r2.out.plan.creates, []);
  assert.equal(changes(r1.B, r2.out.plan), 0);
  const r3 = step(w, r2.B);
  assert.equal(canon(r3.out), canon(r2.out));
});

test('LAW template interior protection + written 3-way branch: root->put, !derived->put, member+gen+written->1-shot clear, member+gen+!written->suppressed(inherited), member+spec->put', () => {
  const S = { nodes: [
    { id: 'm', parent: null, order: 0, names: [{ key: 'km', reach: 'spec' }], facts: {} },
    { id: 'm/c', parent: 'm', order: 0, names: [{ key: 'kmc', reach: 'spec' }], facts: {} },
    { id: 'iDer', parent: null, order: 1, from: 'm', names: [{ key: 'kd', reach: 'spec' }, { key: 'T', reach: 'gen' }], facts: { a: { set: 'V', inherited: true } } },
    { id: 'iMem', parent: 'iDer', order: 0, from: 'm/c', names: [{ key: 'kim', reach: 'spec' }, { key: 'T', reach: 'gen' }], facts: { a: { set: 'V', inherited: true }, e: { set: 'E', inherited: true } } },
    { id: 'iPlain', parent: null, order: 2, from: 'm', names: [{ key: 'kp', reach: 'spec' }, { key: 'T', reach: 'gen' }], facts: { a: { set: 'V', inherited: true } } },
  ] };
  const T = { nodes: [
    { id: 'tm', parent: null, order: 0, parts: {} },
    { id: 'tm/c', parent: 'tm', order: 0, parts: {} },
    { id: 'td', parent: null, order: 1, from: 'tm', parts: {} },
    { id: 'td/c', parent: 'td', order: 0, from: 'tm/c', parts: {} },
    { id: 'tp', parent: null, order: 2, from: null, parts: {} },
  ], complete: true };
  const rules = [[
    ['km', '', '=tm', ''], ['kmc', '', '=tm/c', ''],
    ['kd', '', '=td', ''], ['kim', '', '=td/c', ''], ['kp', '', '=tp', ''],
    ['T', 'a', '.', 'b'], ['kim', 'e', '.', 'be'],
  ]];
  // 1) root (iDer->td, !isMember) and !derived (iPlain->tp) always put('V'); member + gen -> suppressed(inherited); member + spec -> put('E')
  const o1 = reconcile(S, T, rules, { records: [['iDer', 'td'], ['iPlain', 'tp']], claims: [], written: [] });
  assert.deepEqual(o1.plan.puts, [
    { target: { node: 'td' }, attr: 'b', v: 'V', by: [['iDer', 'a']] },
    { target: { node: 'tp' }, attr: 'b', v: 'V', by: [['iPlain', 'a']] },
    { target: { node: 'td/c' }, attr: 'be', v: 'E', by: [['iMem', 'e']] },
  ]);
  assert.deepEqual(o1.plan.clears, []);
  assert.ok(o1.suppressed.some(x => x.kind === 'inherited' && x.source === 'iMem' && x.target?.node === 'td/c' && x.tattr === 'b'));
  // 2) member + gen + written -> 1-shot clear, then next step converges to suppressed(inherited)
  const w = { S, T, rules, own: { records: [['iDer', 'td'], ['iPlain', 'tp']], claims: [], written: [['iMem', 'td/c', 'b']] } };
  const r1 = step(w, backendOf(w));
  assert.deepEqual(r1.out.plan.clears, [{ target: { node: 'td/c' }, attr: 'b', by: [['iMem', 'a']] }]);
  const r2 = step(w, r1.B);
  assert.deepEqual(r2.out.plan.clears, []);
  assert.ok(r2.out.suppressed.some(x => x.kind === 'inherited' && x.source === 'iMem' && x.target?.node === 'td/c' && x.tattr === 'b'));
  assert.equal(changes(r1.B, r2.out.plan), 0);
  const r3 = step(w, r2.B);
  assert.equal(canon(r3.out), canon(r2.out));
});

test('LAW A3 sealed prefab barrier: unmapped internal members inside a bound prefab are absorbed with zero creates/underived; exposed slots derive; open unbound instances expand', () => {
  const S = { nodes: [
    { id: 'nestedComp', parent: null, order: 0, names: [{ key: 'kNestedComp', reach: 'spec' }], facts: {} },
    { id: 'nestedComp/leaf', parent: 'nestedComp', order: 0, names: [{ key: 'kLeaf', reach: 'gen' }], facts: {} },
    { id: 'comp', parent: null, order: 1, names: [{ key: 'kComp', reach: 'spec' }], facts: {} },
    { id: 'comp/exposed', parent: 'comp', order: 0, names: [{ key: 'kCompExp', reach: 'spec' }], facts: {} },
    { id: 'comp/internal', parent: 'comp', order: 1, names: [{ key: 'kInternal', reach: 'gen' }], facts: {} },
    { id: 'comp/internal/leaf', parent: 'comp/internal', order: 0, names: [{ key: 'kLeaf', reach: 'gen' }], facts: {} },
    { id: 'comp/nested', parent: 'comp', order: 2, from: 'nestedComp', names: [], facts: {} },
    { id: 'unboundComp', parent: null, order: 2, names: [{ key: 'kUnbound', reach: 'spec' }], facts: {} },
    { id: 'unboundComp/internal', parent: 'unboundComp', order: 0, names: [{ key: 'kInternal', reach: 'gen' }], facts: {} },
    { id: 'scene', parent: null, order: 3, names: [{ key: 'kScene', reach: 'spec' }], facts: {} },
    { id: 'sealedInst', parent: 'scene', order: 0, from: 'comp', names: [{ key: 'kSealed', reach: 'spec' }, { key: 'tyRect', reach: 'gen' }], facts: {} },
    { id: 'sealedInst/exposed', parent: 'sealedInst', order: 0, from: 'comp/exposed', names: [{ key: 'kInstExp', reach: 'spec' }], facts: { text: { set: 'OK' } } },
    { id: 'sealedInst/internal', parent: 'sealedInst', order: 1, from: 'comp/internal', names: [{ key: 'kInternal', reach: 'gen' }], facts: { vis: { set: true } } },
    { id: 'sealedInst/internal/leaf', parent: 'sealedInst/internal', order: 0, from: 'comp/internal/leaf', names: [{ key: 'kLeaf', reach: 'gen' }], facts: { vis: { set: false } } },
    { id: 'sealedInst/nestedInst', parent: 'sealedInst', order: 2, from: 'comp/nested', names: [{ key: 'kNested', reach: 'gen' }], facts: {} },
    { id: 'sealedInst/nestedInst/leaf', parent: 'sealedInst/nestedInst', order: 0, from: 'nestedComp/leaf', names: [{ key: 'kLeaf', reach: 'gen' }], facts: { vis: { set: true } } },
    { id: 'openInst', parent: 'scene', order: 1, from: 'unboundComp', names: [{ key: 'kOpen', reach: 'spec' }, { key: 'tyRect', reach: 'gen' }], facts: {} },
    { id: 'openInst/internal', parent: 'openInst', order: 0, from: 'unboundComp/internal', names: [{ key: 'kInternal', reach: 'gen' }], facts: { vis: { set: true } } },
  ] };
  const T = { nodes: [
    { id: 'tNestedComp', parent: null, order: 0, parts: {} },
    { id: 'tComp', parent: null, order: 1, parts: {} },
    { id: 'tComp/exp', parent: 'tComp', order: 0, parts: {} },
    { id: 'tScene', parent: null, order: 2, parts: {} },
    { id: 'tSealed', parent: 'tScene', order: 0, from: 'tComp', parts: {} },
    { id: 'tSealed/exp', parent: 'tSealed', order: 0, from: 'tComp/exp', parts: {} },
  ], complete: true };
  const rules = [[
    ['kNestedComp', '', '=tNestedComp', ''], ['kUnbound', '', 'pass', ''],
    ['kComp', '', '=tComp', ''], ['kCompExp', '', '=tComp/exp', ''], ['kScene', '', '=tScene', ''],
    ['kInstExp', 'text', '.', 'm_text'],
    ['kInternal', 'vis', '.', 'm_vis'], ['kLeaf', 'vis', '.', 'm_vis'],
  ]];
  const out = reconcile(S, T, rules, { records: [['sealedInst', 'tSealed']], claims: [], written: [] });
  assert.ok(out.plan.absorbed.includes('sealedInst/internal'));
  assert.ok(out.plan.absorbed.includes('sealedInst/internal/leaf'));
  assert.ok(out.plan.absorbed.includes('sealedInst/nestedInst'));
  assert.ok(out.plan.absorbed.includes('sealedInst/nestedInst/leaf'));
  assert.ok(!out.plan.creates.some(c => c.seed.startsWith('sealedInst/')), 'sealed prefab must absorb unmapped internal members instead of creating duplicates');
  assert.ok(out.plan.creates.some(c => c.seed === 'openInst/internal'), 'unbound open instance must still expand its members');
  assert.ok(!out.faults.some(f => f.kind === 'underived'), `unexpected underived fault: ${JSON.stringify(out.faults)}`);
  assert.deepEqual(out.plan.pairs.find(([s]) => s === 'sealedInst/exposed'), ['sealedInst/exposed', 'tSealed/exp', 'derived']);
  assert.deepEqual(out.plan.puts, [
    { target: { node: 'tSealed/exp' }, attr: 'm_text', v: 'OK', by: [['sealedInst/exposed', 'text']] },
    { target: { seed: 'openInst/internal' }, attr: 'm_vis', v: true, by: [['openInst/internal', 'vis']] },
  ]);
});

test('a paired stock screen reuses its business hierarchy, while explicit Add and authored fields still work',()=>{
  const screen=n=>named(n,null,{facts:{x:{set:10}}});
  const S={nodes:[screen('front'),screen('back'),named('preview','front'),named('icon','preview'),named('art','back')]};
  const T={nodes:[{id:'host',parent:null,parts:{},instantiable:true},{id:'badge',parent:'host',parts:{},instantiable:false}]};
  const rows=[['front','','=host',''],['back','','=host',''],['icon','','=badge',''],['front','x','.','width'],['back','x','.','width']];
  const plan=rules=>reconcile(S,T,[rules],{records:[],claims:[['host','children']],written:[]});
  const shared=plan(rows);
  assert.deepEqual(shared.faults,[]);
  assert.deepEqual(shared.plan.creates,[]);
  assert.equal(shared.plan.puts.length,1);
  assert.ok(shared.plan.pairs.some(([id,t])=>id==='icon'&&t==='badge'));
  assert.ok(plan([...rows,['art','','^host','']]).plan.creates.some(c=>c.seed==='art'));
  S.nodes[1].facts.x.set=11;
  const conflict=plan(rows);
  assert.ok(conflict.faults.some(f=>f.kind==='conflict'));
  assert.deepEqual(conflict.plan.puts,[]);
});
test('local prefab templates take precedence over component defaults without consuming the asset',()=>{
  const S={nodes:[named('screen'),named('button'),named('slot','screen',{from:'button',names:[{key:'slot',reach:'spec'},{key:'local',reach:'comp',role:'member'}]})]};
  const T={nodes:['holder','hint','default'].map(id=>({id,parent:null,parts:{},instantiable:true}))};
  const rows=[['screen','','^holder',''],['button','','=default','']];
  const plan=rules=>reconcile(S,T,[rules],{records:[],claims:[],written:[]});
  const subject=r=>plan(r).plan.creates.find(c=>c.seed==='slot')?.from;
  assert.equal(subject(rows),'default');
  const local=[...rows,['local','','=hint','']];
  assert.equal(subject(local),'hint');
  const ambiguous=plan([...local,['local','','=default','']]);
  assert.ok(ambiguous.faults.some(f=>f.kind==='conflict'));
  assert.ok(!ambiguous.plan.creates.some(c=>c.seed==='slot'));
});

test('a template declaration is a default for its instances, an actual instance is still checked',()=>{
  const S={nodes:[named('generic'),named('local',null,{from:'generic',anchor:true}),named('actual',null,{from:'local'})]};
  const T={nodes:['default','specific','other'].map(id=>({id,parent:null,parts:{},instantiable:true}))};
  const plan=target=>reconcile(S,T,[[['generic','','=default',''],['local','','=specific',''],['actual','','='+target,'']]],{records:[],claims:[],written:[]});
  assert.deepEqual(plan('specific').faults,[]);
  assert.deepEqual(plan('other').faults.filter(x=>x.kind==='mismatch').map(f=>[f.source,f.master]),[['actual','specific']]);
});
