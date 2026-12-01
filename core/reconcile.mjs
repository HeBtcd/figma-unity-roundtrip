// κ : (SourceIR, TargetIR, Rules, Ownership) → { plan, faults, needs }
//
// The domain-free reconciliation kernel (AGENTS.md "Reconciliation algebra", Ax1–Ax9).
// It knows nodes, names, attributes, opaque values, references, derivation, rules, ownership
// and claims. It compares labels and values only for equality, and reads only rule-table order
// and name order. Every function is total: malformed input becomes a fault, never an exception.
//
// SourceIR  { nodes: [{ id, parent, order, names: [{ key, reach: 'spec'|'gen' }], from?, facts: { attr: { set: v } | { unset: true } } }] }
// TargetIR  { nodes: [{ id, parent, order, from?, parts: { part: targetId } | null }], complete }
//           A loaded node's subtree is loaded: `complete: false` only hides whole subtrees.
//           `parts: null` means the node's parts are not known yet: a missing part is then a need
//           (on a partial graph), not a fault.
// Rules     [[ [key, attr, target, targetAttr] ]]   (outer order = precedence)
//           target ::= '=' targetId | '.' | './' part | 'none'
//           ['k', '', '=t', '']  pair    ['k', '', 'none', '']  exclude    ['k', '', './p', '']  declare part
//           ['k', 'a', target, 'b']  write
//           Pair and exclude rows match only a node's specific names: through a generic (shared)
//           name they would bind or drop every node that shares it.
// Ownership { records: [[sourceId, targetId]], claims: [[targetId, targetAttr]] }
// Values    opaque JSON; { $ref: sourceId } is the only structure the kernel looks inside.
//
// Plan      { pairs: [[s, t, via]], creates: [{ seed, parent, after, from, parts, implied }],
//             puts: [{ target, attr, v, by }], clears: [{ target, attr, by }] }
//           A target ref is { node: targetId } | { seed: sourceId } | { seed: sourceId, part }.

const isStr = x => typeof x === 'string';
const isObj = x => x != null && typeof x === 'object' && !Array.isArray(x);
const arr = x => (Array.isArray(x) ? x : []);
const sortKeys = v => Array.isArray(v) ? v.map(sortKeys)
  : isObj(v) ? Object.fromEntries(Object.keys(v).sort().map(k => [k, sortKeys(v[k])])) : v;
export const canon = v => JSON.stringify(sortKeys(v));
const byCanon = xs => [...xs].sort((a, b) => (canon(a) < canon(b) ? -1 : canon(a) > canon(b) ? 1 : 0));
const lexLess = (a, b) => a[0] < b[0] || (a[0] === b[0] && a[1] < b[1]);
const sameRank = (a, b) => a[0] === b[0] && a[1] === b[1];

// ---- parse: total, order-free -------------------------------------------------------------

// A forest: ids unique (every copy of a duplicate is dropped), parents resolve, no parent
// cycles. Nodes that fail are dropped with their subtrees (a cycle is unreachable from a root).
const forestOf = (raw, side, faults) => {
  const count = new Map();
  for (const n of arr(raw)) if (isObj(n) && isStr(n.id)) count.set(n.id, (count.get(n.id) ?? 0) + 1);
  const byId = new Map();
  for (const n of arr(raw)) {
    if (!isObj(n) || !isStr(n.id)) { faults.push({ kind: 'malformed', side }); continue; }
    if (count.get(n.id) > 1) { if (!byId.has(n.id)) faults.push({ kind: 'duplicate', side, node: n.id }); byId.set(n.id, null); continue; }
    byId.set(n.id, n);
  }
  for (const [id, n] of byId) if (n === null) byId.delete(id);
  const kids = new Map([...byId.keys()].map(id => [id, []]));
  const roots = [];
  for (const n of byId.values()) {
    if (n.parent == null) roots.push(n.id);
    else if (kids.has(n.parent)) kids.get(n.parent).push(n.id);
    else faults.push({ kind: 'dangling', side, node: n.id });
  }
  const live = new Set();
  const stack = [...roots];
  while (stack.length) { const id = stack.pop(); live.add(id); stack.push(...kids.get(id)); }
  for (const id of byId.keys()) if (!live.has(id) && byId.get(id).parent != null && byId.has(byId.get(id).parent))
    faults.push({ kind: 'unreachable', side, node: id });
  const nodes = new Map();
  for (const id of live) {
    const n = byId.get(id);
    nodes.set(id, { raw: n, id, parent: n.parent ?? null, order: typeof n.order === 'number' ? n.order : 0, kids: kids.get(id).filter(k => live.has(k)) });
  }
  for (const n of nodes.values()) n.kids.sort((a, b) => nodes.get(a).order - nodes.get(b).order);
  return nodes;
};

// Derivation edges must resolve; edges that close a cycle through parent, sibling-master and
// derivation dependencies are dropped. Returns a dependency order (Kahn): whatever cannot be ordered
// loses its derivation edge, and the order is recomputed until everything is ordered.
const derivationOf = (nodes, side, faults, siblingsToo) => {
  for (const n of nodes.values()) {
    const f = n.raw.from;
    n.from = isStr(f) && nodes.has(f) ? f : null;
    if (f != null && n.from === null) faults.push({ kind: 'dangling-derivation', side, node: n.id });
  }
  const deps = n => [...new Set([
    ...(siblingsToo && n.parent ? [n.parent, ...nodes.get(n.parent).kids.map(k => nodes.get(k).from).filter(f => f && f !== n.id)] : []),
    ...(n.from ? [n.from] : []),
  ])];
  for (;;) {
    const order = [];
    const waiting = new Map([...nodes.values()].map(n => [n.id, deps(n).length]));
    const users = new Map([...nodes.keys()].map(id => [id, []]));
    for (const n of nodes.values()) for (const d of deps(n)) users.get(d).push(n.id);
    const ready = [...nodes.keys()].filter(id => waiting.get(id) === 0);
    while (ready.length) {
      const id = ready.pop();
      order.push(id);
      for (const u of users.get(id)) { waiting.set(u, waiting.get(u) - 1); if (waiting.get(u) === 0) ready.push(u); }
    }
    if (order.length === nodes.size) return order;
    const done = new Set(order);
    for (const id of nodes.keys()) if (!done.has(id) && nodes.get(id).from) { nodes.get(id).from = null; faults.push({ kind: 'cyclic-derivation', side, node: id }); }
  }
};

const sourceOf = (raw, faults) => {
  const nodes = forestOf(raw?.nodes, 'source', faults);
  for (const n of nodes.values()) {
    n.names = arr(n.raw.names).filter(x => isObj(x) && isStr(x.key) && (x.reach === 'spec' || x.reach === 'gen'));
    if (n.names.length !== arr(n.raw.names).length) faults.push({ kind: 'malformed', side: 'source', node: n.id });
    n.facts = new Map();
    for (const [a, f] of Object.entries(isObj(n.raw.facts) ? n.raw.facts : {})) {
      if (isObj(f) && 'set' in f) n.facts.set(a, { set: f.set });
      else if (isObj(f) && f.unset === true) n.facts.set(a, 'unset');
      else faults.push({ kind: 'malformed', side: 'source', node: n.id, attr: a });
    }
  }
  const order = derivationOf(nodes, 'source', faults, true);
  return { nodes, order };
};

const targetOf = (raw, faults) => {
  const nodes = forestOf(raw?.nodes, 'target', faults);
  derivationOf(nodes, 'target', faults, false);
  const partOwner = new Map();
  for (const n of nodes.values()) {
    n.partsKnown = n.raw.parts !== null;
    n.parts = new Map(Object.entries(isObj(n.raw.parts) ? n.raw.parts : {}).filter(([, v]) => isStr(v)));
    for (const p of n.parts.values()) partOwner.set(p, n.id);
  }
  return { nodes, partOwner, complete: raw?.complete !== false };
};

const rulesOf = (raw, faults) => {
  const pairs = new Map(), excludes = new Set(), writes = new Map(), parts = new Map();
  const add = (m, k, v) => { if (!m.has(k)) m.set(k, []); m.get(k).push(v); };
  arr(raw).forEach((table, t) => arr(table).forEach(row => {
    const [key, attr, target, tattr] = arr(row);
    const ok = arr(row).length === 4 && [key, attr, target, tattr].every(isStr) && key !== '';
    if (ok && attr === '' && tattr === '' && target === 'none') excludes.add(key);
    else if (ok && attr === '' && tattr === '' && target.length > 1 && target[0] === '=') add(pairs, key, { table: t, target: target.slice(1) });
    else if (ok && attr === '' && tattr === '' && target.startsWith('./') && target.length > 2) add(parts, key, { table: t, target });
    else if (ok && attr !== '' && tattr !== '' && (target === '.' || (target.startsWith('./') && target.length > 2) || (target.length > 1 && target[0] === '=')))
      add(writes, key, { table: t, attr, tattr, target });
    else faults.push({ kind: 'bad-row', row: arr(row) });
  }));
  return { pairs, excludes, writes, parts };
};

// ---- κ -----------------------------------------------------------------------------------

export function reconcile(sourceIR, targetIR, rules, ownership) {
  const faults = [];
  const needs = new Set();
  const S = sourceOf(sourceIR, faults);
  const T = targetOf(targetIR, faults);
  const R = rulesOf(rules, faults);
  const exists = t => T.nodes.has(t) || T.partOwner.has(t);
  // An address the kernel cannot see: a fault on a complete graph, a demand on a partial one.
  const missing = (t, fault) => { if (T.complete) faults.push(fault); else needs.add(t); };

  const records = new Map();
  for (const r of arr(ownership?.records)) {
    if (!Array.isArray(r) || !isStr(r[0]) || !isStr(r[1])) { faults.push({ kind: 'malformed', side: 'ownership' }); continue; }
    if (!S.nodes.has(r[0])) { faults.push({ kind: 'orphan', source: r[0], target: r[1] }); continue; }
    if (!records.has(r[0])) records.set(r[0], new Set());
    records.get(r[0]).add(r[1]);
  }
  const claims = new Set(arr(ownership?.claims).filter(c => Array.isArray(c) && isStr(c[0]) && isStr(c[1])).map(c => canon([c[0], c[1]])));

  const deltaStar = t => { const out = new Set(); for (let x = t; x != null && !out.has(x); x = T.nodes.get(x)?.from) out.add(x); return out; };
  // Steps along t's derivation chain to each node it reaches (δ*: t itself is 0 steps).
  const stepsMemo = new Map();
  const stepsOf = t => {
    if (stepsMemo.has(t)) return stepsMemo.get(t);
    const out = new Map();
    let d = 0;
    for (let x = t; x != null && !out.has(x); x = T.nodes.get(x)?.from) out.set(x, d++);
    stepsMemo.set(t, out);
    return out;
  };
  // The targets among ts whose chain reaches m in the fewest steps (at least `min` steps).
  const nearest = (ts, m, min) => {
    let best = Infinity, out = [];
    for (const t of ts) {
      const d = stepsOf(t).get(m);
      if (d === undefined || d < min || d > best) continue;
      if (d < best) { best = d; out = []; }
      out.push(t);
    }
    return out.sort();
  };
  const isMember = t => {
    const n = T.nodes.get(t), pf = n?.parent != null ? T.nodes.get(n.parent).from : null;
    if (!n?.from || !pf) return false;
    for (let x = T.nodes.get(n.from).parent; x != null; x = T.nodes.get(x).parent) if (x === pf) return true;
    return false;
  };
  const strictDescendants = t => { const out = []; const stack = [...(T.nodes.get(t)?.kids ?? [])]; while (stack.length) { const x = stack.pop(); out.push(x); stack.push(...T.nodes.get(x).kids); } return out; };
  const matches = (s, m) => s.names.flatMap((name, i) => arr(m.get(name.key)).map(row => ({ row, rank: [i, row.table], reach: name.reach })));

  // Exclusion (Ax5): a none-rule at a specific name removes the node and its subtree.
  const excluded = new Set();
  const markExcluded = id => { excluded.add(id); for (const k of S.nodes.get(id).kids) markExcluded(k); };
  for (const s of S.nodes.values()) if (!excluded.has(s.id) && s.names.some(n => n.reach === 'spec' && R.excludes.has(n.key))) markExcluded(s.id);

  // Pairing (Ax4): explicit > record > derived. A tie at the top is a fault, never a guess.
  // state: { paired: t, via } | { held } | { free } | { excluded }
  const state = new Map();
  const evidence = id => {
    const s = S.nodes.get(id);
    const explicit = matches(s, R.pairs).filter(m => m.reach === 'spec');
    const live = explicit.filter(m => { if (T.nodes.has(m.row.target)) return true; missing(m.row.target, { kind: 'dead-target', source: id, target: m.row.target }); return false; });
    const best = live.reduce((b, m) => (b === null || lexLess(m.rank, b) ? m.rank : b), null);
    const targets = [...new Set(live.filter(m => sameRank(m.rank, best)).map(m => m.row.target))].sort();
    if (targets.length > 1) { faults.push({ kind: 'conflict', source: id, targets }); return { held: true }; }
    if (targets.length === 1) return { paired: targets[0], via: 'rule' };
    if (live.length < explicit.length && !T.complete) return { held: true };
    const recs = [...(records.get(id) ?? [])];
    const liveRecs = recs.filter(t => T.nodes.has(t)).sort();
    for (const t of recs) if (!T.nodes.has(t)) missing(t, { kind: 'orphan', source: id, target: t });
    if (liveRecs.length > 1) { faults.push({ kind: 'conflict', source: id, targets: liveRecs }); return { held: true }; }
    if (liveRecs.length === 1) return { paired: liveRecs[0], via: 'record' };
    if (recs.length && !T.complete) return { held: true };
    return null;
  };
  for (const id of S.nodes.keys()) {
    if (excluded.has(id)) { state.set(id, { excluded: true }); continue; }
    const e = evidence(id);
    if (e) state.set(id, e);
  }
  const eligible = new Set([...S.nodes.keys()].filter(id => !state.has(id)));
  const taken = new Set([...state.values()].filter(st => st.paired).map(st => st.paired));
  const masterOf = s => (s.from && state.get(s.from)?.paired) || null;
  const twinsOf = (s, ok) => S.nodes.get(s.parent).kids.filter(k => ok(k) && masterOf(S.nodes.get(k)) === masterOf(s));
  // Derived: the target under the parent's counterpart whose derivation chain reaches the master's
  // counterpart in the fewest steps (δ⁺), when that target is unique and the node is the only such
  // source among its siblings. A target already bound by a rule or record is a boundary: the search
  // neither takes it nor enters it. A target two nodes would derive to is ambiguous for both: the
  // pass is rerun with them held until no target is shared, so the result does not depend on order.
  const unboundBelow = t => { const out = []; const stack = [...T.nodes.get(t).kids]; while (stack.length) { const x = stack.pop(); if (taken.has(x)) continue; out.push(x); stack.push(...T.nodes.get(x).kids); } return out; };
  const settled = new Set(state.keys());
  const shared = new Map(); // source → the target it shares
  for (;;) {
    for (const id of [...state.keys()]) if (!settled.has(id)) state.delete(id);
    const pass = [];
    for (const id of S.order) {
      if (state.has(id)) continue;
      const s = S.nodes.get(id);
      if (shared.has(id)) { pass.push({ kind: 'ambiguous', source: id, targets: [shared.get(id)] }); state.set(id, { held: true }); continue; }
      const master = masterOf(s), scope = s.parent && state.get(s.parent)?.paired;
      if (master && scope) {
        const cands = nearest(unboundBelow(scope), master, 1);
        if (cands.length === 1 && twinsOf(s, k => eligible.has(k)).length === 1) { state.set(id, { paired: cands[0], via: 'derived' }); continue; }
        if (cands.length) { pass.push({ kind: 'ambiguous', source: id, targets: cands }); state.set(id, { held: true }); continue; }
      }
      state.set(id, { free: true });
    }
    const by = new Map();
    for (const [id, st] of state) if (st.via === 'derived') by.set(st.paired, [...(by.get(st.paired) ?? []), id]);
    const clash = [...by].filter(([, ids]) => ids.length > 1);
    if (!clash.length) { faults.push(...pass); break; }
    for (const [t, ids] of clash) for (const id of ids) shared.set(id, t);
  }

  for (const [s, ts] of records) for (const t of ts)
    if (T.nodes.has(t) && state.get(s)?.paired !== t) faults.push({ kind: 'stale', source: s, target: t });
  for (const s of S.nodes.values()) {
    const t = state.get(s.id)?.paired, tm = s.from && state.get(s.from)?.paired;
    if (t && tm && !deltaStar(t).has(tm)) faults.push({ kind: 'mismatch', source: s.id, target: t, master: tm });
  }

  // Coverage (Ax5): every free node under a placed parent is created.
  const created = new Map(); // seed → { image }
  const creates = [];
  const refOf = id => { const st = state.get(id); return st?.paired ? { node: st.paired } : created.has(id) ? { seed: id } : null; };
  const preorder = [];
  const walk = id => { preorder.push(id); for (const k of S.nodes.get(id).kids) walk(k); };
  for (const id of S.nodes.keys()) if (S.nodes.get(id).parent === null) walk(id);
  const partsOf = s => [...new Set([...matches(s, R.writes), ...matches(s, R.parts)].map(m => m.row.target).filter(t => t.startsWith('./')).map(t => t.slice(2)))].sort();
  for (const id of preorder) {
    const s = S.nodes.get(id);
    if (!state.get(id).free) continue;
    if (s.parent === null) { faults.push({ kind: 'unplaced', source: id }); continue; }
    const parent = refOf(s.parent);
    if (!parent) continue;
    const master = masterOf(s);
    const image = created.get(s.parent)?.image;
    // Implied: the parent is created as a copy of a target that already contains this node's
    // master, or the nearest unique member whose chain reaches it (δ*), so the copy brings the
    // counterpart with it.
    const inCopy = master && image ? nearest(strictDescendants(image), master, 0) : [];
    if (inCopy.length === 1 && twinsOf(s, k => state.get(k).free).length === 1) {
      created.set(id, { image: inCopy[0] });
      creates.push({ seed: id, parent, after: null, from: inCopy[0], parts: partsOf(s), implied: true });
      continue;
    }
    // Under a copy (a paired parent that derives from a master, or a parent created as a copy), a
    // create means the copy lacks this member: the hierarchies disagree. So does a node whose
    // master has no counterpart.
    if (s.from && (!master || image || (state.get(s.parent).paired && S.nodes.get(s.parent).from))) faults.push({ kind: 'underived', source: id });
    const siblings = S.nodes.get(s.parent).kids.filter(k => S.nodes.get(k).order < s.order && refOf(k));
    const after = siblings.length ? refOf(siblings[siblings.length - 1]) : null;
    created.set(id, { image: master || null });
    creates.push({ seed: id, parent, after, from: master || null, parts: partsOf(s), implied: false });
  }

  // Ownership (Ax6): live records and created nodes, closed under copied members. t is a copied
  // member of its parent p when t derives from a node inside what p derives from; an independent
  // node added under p (even one with its own derivation) is not.
  const roots = new Set();
  for (const [s, ts] of records) for (const t of ts) if (state.get(s)?.paired === t) roots.add(t);
  const ownMemo = new Map();
  const ownsNode = t => {
    if (ownMemo.has(t)) return ownMemo.get(t);
    const n = T.nodes.get(t);
    const v = !!n && (roots.has(t) || (n.parent != null && isMember(t) && ownsNode(n.parent)));
    ownMemo.set(t, v);
    return v;
  };
  const owns = t => ownsNode(t) || (T.partOwner.has(t) && ownsNode(T.partOwner.get(t)));

  // Resolution (Ax7): admissible candidates per slot, joined by rank; ⊤ is a conflict.
  const slots = new Map();
  const translate = (v, bad) => Array.isArray(v) ? v.map(x => translate(x, bad))
    : isObj(v) ? (Object.keys(v).length === 1 && isStr(v.$ref)
      ? (refOf(v.$ref) ? { $ref: refOf(v.$ref) } : (bad.push(v.$ref), v))
      : Object.fromEntries(Object.entries(v).map(([k, x]) => [k, translate(x, bad)])))
      : v;
  // A row with an explicit target ('=t') needs no counterpart: it writes even from a node that is
  // neither paired nor created. Relative rows ('.', './p') need one. Excluded nodes write nothing.
  for (const id of preorder) {
    const s = S.nodes.get(id);
    if (excluded.has(id)) continue;
    const self = refOf(id);
    for (const { row, rank, reach } of matches(s, R.writes)) {
      const fact = s.facts.get(row.attr);
      if (!fact) continue;
      if (!self && row.target[0] !== '=') continue;
      let target;
      if (row.target === '.') target = self;
      else if (row.target.startsWith('./')) {
        const part = row.target.slice(2);
        if (self.seed) target = { seed: self.seed, part };
        else if (T.nodes.get(self.node).parts.has(part)) target = { node: T.nodes.get(self.node).parts.get(part) };
        else {
          const fault = { kind: 'missing-part', source: id, target: self.node, part };
          if (T.nodes.get(self.node).partsKnown) faults.push(fault); else missing(self.node, fault);
          continue;
        }
      } else {
        const t = row.target.slice(1);
        if (!exists(t)) { missing(t, { kind: 'dead-target', source: id, target: t }); continue; }
        target = { node: t };
      }
      if (target.node && claims.has(canon([target.node, row.tattr]))) continue;
      if (target.node && reach === 'gen' && !owns(target.node)) continue;
      const bad = [];
      const intent = fact === 'unset' ? 'unset' : { set: translate(fact.set, bad) };
      if (bad.length) { faults.push({ kind: 'unpaired-ref', source: id, attr: row.attr, refs: [...new Set(bad)].sort() }); continue; }
      const key = canon([target, row.tattr]);
      if (!slots.has(key)) slots.set(key, { target, attr: row.tattr, cands: [] });
      slots.get(key).cands.push({ rank, intent, by: [id, row.attr] });
    }
  }
  const puts = [], clears = [];
  for (const { target, attr, cands } of slots.values()) {
    const best = cands.reduce((b, c) => (lexLess(c.rank, b) ? c.rank : b), cands[0].rank);
    const top = cands.filter(c => sameRank(c.rank, best));
    const intents = new Set(top.map(c => canon(c.intent)));
    if (intents.size > 1) { faults.push({ kind: 'conflict', slot: { target, attr } }); continue; }
    const by = byCanon(top.map(c => c.by));
    if (top[0].intent === 'unset') clears.push({ target, attr, by });
    else puts.push({ target, attr, v: top[0].intent.set, by });
  }

  const pairs = [...state].filter(([, st]) => st.paired).map(([s, st]) => [s, st.paired, st.via]);
  return {
    plan: { pairs: byCanon(pairs), creates: byCanon(creates), puts: byCanon(puts), clears: byCanon(clears) },
    faults: byCanon(faults),
    needs: [...needs].sort(),
  };
}
