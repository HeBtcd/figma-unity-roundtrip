
import { parseConstField } from './rows.mjs';

const isStr = x => typeof x === 'string';
const isObj = x => x != null && typeof x === 'object' && !Array.isArray(x);
const arr = x => (Array.isArray(x) ? x : []);
const sortKeys = v => Array.isArray(v) ? v.map(sortKeys)
  : isObj(v) ? Object.fromEntries(Object.keys(v).sort().map(k => [k, sortKeys(v[k])])) : v;
export const canon = v => JSON.stringify(sortKeys(v));
const byCanon = xs => [...xs].sort((a, b) => (canon(a) < canon(b) ? -1 : canon(a) > canon(b) ? 1 : 0));
const lexLess = (a, b) => a[0] < b[0] || (a[0] === b[0] && a[1] < b[1]);
const sameRank = (a, b) => a[0] === b[0] && a[1] === b[1];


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

const derivationOf = (nodes, side, faults, siblingsToo) => {
  for (const n of nodes.values()) {
    const f = n.raw.from;
    n.from = isStr(f) && nodes.has(f) ? f : null;
    if (f != null && n.from === null) faults.push({ kind: 'dangling-derivation', side, node: n.id });
    if (side === 'source') {
      const p = n.raw.proto;
      n.proto = isStr(p) && nodes.has(p) ? p : null;
      if (p != null && n.proto === null) faults.push({ kind: 'dangling-derivation', side, node: n.id });
    } else {
      n.proto = null;
    }
  }
  const kahn = deps => {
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
    return order;
  };
  const coreDeps = n => [...new Set([
    ...(siblingsToo && n.parent ? [n.parent] : []),
    ...(n.from ? [n.from] : []),
    ...(n.proto ? [n.proto] : []),
  ])];
  let coreOrder;
  for (;;) {
    coreOrder = kahn(coreDeps);
    if (coreOrder.length === nodes.size) break;
    const done = new Set(coreOrder);
    for (const id of nodes.keys()) {
      const n = nodes.get(id);
      if (!done.has(id) && (n.from || n.proto)) {
        n.from = null;
        n.proto = null;
        faults.push({ kind: 'cyclic-derivation', side, node: id });
      }
    }
  }
  if (!siblingsToo) return coreOrder;
  const sibExtra = new Map();
  for (const n of nodes.values()) {
    if (n.parent && (n.from || n.proto)) {
      const xs = nodes.get(n.parent).kids.flatMap(k => [nodes.get(k).from, nodes.get(k).proto]).filter(f => f && f !== n.id);
      if (xs.length) sibExtra.set(n.id, xs);
    }
  }
  if (sibExtra.size === 0) return coreOrder;
  for (;;) {
    const order = kahn(n => sibExtra.has(n.id) ? [...new Set([...coreDeps(n), ...sibExtra.get(n.id)])] : coreDeps(n));
    if (order.length === nodes.size) return order;
    const done = new Set(order);
    let dropped = false;
    for (const id of [...sibExtra.keys()]) {
      if (!done.has(id)) { sibExtra.delete(id); dropped = true; }
    }
    if (!dropped) return coreOrder;
  }
};

const sourceOf = (raw, faults) => {
  const nodes = forestOf(raw?.nodes, 'source', faults);
  for (const n of nodes.values()) {
    n.names = arr(n.raw.names).filter(x => isObj(x) && isStr(x.key) && (x.reach === 'spec' || x.reach === 'comp' || x.reach === 'gen'));
    if (n.names.length !== arr(n.raw.names).length) faults.push({ kind: 'malformed', side: 'source', node: n.id });
    n.facts = new Map();
    for (const [a, f] of Object.entries(isObj(n.raw.facts) ? n.raw.facts : {})) {
      if (isObj(f) && 'set' in f) {
        const o = { set: f.set };
        if (f.inherited === true) o.inherited = true;
        if (f.derived === true) o.derived = true;
        if (f.frameRelative === true) o.frameRelative = true;
        n.facts.set(a, o);
      }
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
  const pairs = new Map(), excludes = new Map(), passes = new Map(), writes = new Map(), parts = new Map(), places = new Map();
  const add = (m, k, v) => { if (!m.has(k)) m.set(k, []); m.get(k).push(v); };
  arr(raw).forEach((table, t) => arr(table).forEach(row => {
    const [key, attr, target, tattr] = arr(row);
    const ok = arr(row).length === 4 && [key, attr, target, tattr].every(isStr) && key !== '';
    if (ok && attr === '' && tattr === '' && target === 'none') add(excludes, key, { table: t });
    else if (ok && attr === '' && tattr === '' && target === 'pass') add(passes, key, { table: t });
    else if (ok && attr === '' && tattr === '' && target.length > 1 && target[0] === '=') add(pairs, key, { table: t, target: target.slice(1) });
    else if (ok && attr === '' && tattr === '' && target.startsWith('./') && target.length > 2) add(parts, key, { table: t, target });
    else if (ok && attr === '' && tattr === '' && target.length > 1 && target[0] === '^') add(places, key, { table: t, target: target.slice(1) });
    else if (ok && attr !== '' && tattr !== '' && (target === '.' || (target.startsWith('./') && target.length > 2) || (target.length > 1 && target[0] === '='))) {
      const cst = parseConstField(attr);
      if (cst && !cst.ok) faults.push({ kind: 'bad-row', row: arr(row) });
      else add(writes, key, { table: t, attr, tattr, target, ...(cst ? { isConst: true, constVal: cst.value } : {}) });
    }
    else faults.push({ kind: 'bad-row', row: arr(row) });
  }));
  return { pairs, excludes, passes, writes, parts, places };
};


export function reconcile(sourceIR, targetIR, rules, ownership) {
  const faults = [];
  const suppressed = [];
  const needs = new Set();
  const S = sourceOf(sourceIR, faults);
  const T = targetOf(targetIR, faults);
  const R = rulesOf(rules, faults);
  const exists = t => T.nodes.has(t) || T.partOwner.has(t);
  const missing = (t, fault) => { if (T.complete) faults.push(fault); else needs.add(t); };

  const records = new Map();
  for (const r of arr(ownership?.records)) {
    if (!Array.isArray(r) || !isStr(r[0]) || !isStr(r[1])) { faults.push({ kind: 'malformed', side: 'ownership' }); continue; }
    if (!S.nodes.has(r[0])) { faults.push({ kind: 'orphan', source: r[0], target: r[1] }); continue; }
    if (!records.has(r[0])) records.set(r[0], new Set());
    records.get(r[0]).add(r[1]);
  }
  const claims = new Set();
  for (const c of arr(ownership?.claims)) {
    if (!Array.isArray(c) || !isStr(c[0]) || !isStr(c[1])) { faults.push({ kind: 'malformed', side: 'ownership' }); continue; }
    claims.add(canon([c[0], c[1]]));
  }
  const written = new Set();
  for (const w of arr(ownership?.written)) {
    if (!Array.isArray(w) || !isStr(w[0]) || !isStr(w[1]) || !isStr(w[2])) { faults.push({ kind: 'malformed', side: 'ownership' }); continue; }
    written.add(canon([w[0], w[1], w[2]]));
  }

  const deltaStar = t => { const out = new Set(); for (let x = t; x != null && !out.has(x); x = T.nodes.get(x)?.from) out.add(x); return out; };
  const stepsMemo = new Map();
  const stepsOf = t => {
    if (stepsMemo.has(t)) return stepsMemo.get(t);
    const out = new Map();
    let d = 0;
    for (let x = t; x != null && !out.has(x); x = T.nodes.get(x)?.from) out.set(x, d++);
    stepsMemo.set(t, out);
    return out;
  };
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
  const matches = (s, m) => s.names.flatMap((name, i) => arr(m.get(name.key)).map(row => ({ key: name.key, row, rank: [i, row.table], reach: name.reach })));

  const suppressGenSpecOnly = (id, ms, allowComp = false) => {
    for (const m of ms) {
      if (m.reach === 'spec' || (allowComp && m.reach === 'comp')) continue;
      const entry = { kind: 'gen-spec-only', source: id, rank: m.rank };
      if (m.row.target !== undefined) entry.target = { node: m.row.target };
      suppressed.push(entry);
    }
  };

  const excluded = new Set();
  const markExcluded = id => { excluded.add(id); for (const k of S.nodes.get(id).kids) markExcluded(k); };
  for (const s of S.nodes.values()) {
    const ms = matches(s, R.excludes);
    suppressGenSpecOnly(s.id, ms);
    if (!excluded.has(s.id) && ms.some(m => m.reach === 'spec')) markExcluded(s.id);
  }

  const passed = new Set();
  for (const s of S.nodes.values()) {
    if (excluded.has(s.id)) continue;
    const ms = matches(s, R.passes);
    suppressGenSpecOnly(s.id, ms, true);
    if (ms.some(m => m.reach === 'spec' || m.reach === 'comp')) passed.add(s.id);
  }

  const state = new Map();
  const absorbed = new Set();
  const preorder = [];
  const walkPreorder = id => { preorder.push(id); for (const k of S.nodes.get(id).kids) walkPreorder(k); };
  for (const id of S.nodes.keys()) if (S.nodes.get(id).parent === null) walkPreorder(id);
  const effectiveParentOf = id => {
    let p = S.nodes.get(id)?.parent ?? null;
    while (p != null && passed.has(p)) p = S.nodes.get(p)?.parent ?? null;
    return p;
  };
  const effectiveKids = p => {
    const out = [];
    const stack = [...(S.nodes.get(p)?.kids ?? [])].reverse();
    while (stack.length) {
      const k = stack.pop();
      if (passed.has(k)) {
        const ks = S.nodes.get(k).kids;
        for (let i = ks.length - 1; i >= 0; i--) stack.push(ks[i]);
      } else out.push(k);
    }
    return out;
  };
  const evidence = id => {
    const s = S.nodes.get(id);
    const allPairs = matches(s, R.pairs);
    suppressGenSpecOnly(id, allPairs);
    const explicit = allPairs.filter(m => m.reach === 'spec');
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
    if (passed.has(id)) { state.set(id, { passed: true }); continue; }
    const e = evidence(id);
    if (e) state.set(id, e);
  }
  const placeOf = new Map();
  for (const id of S.nodes.keys()) {
    if (excluded.has(id) || passed.has(id) || state.get(id)?.paired) continue;
    const allPlaces = matches(S.nodes.get(id), R.places);
    suppressGenSpecOnly(id, allPlaces);
    const ms = allPlaces.filter(m => m.reach === 'spec');
    if (!ms.length) continue;
    const live = ms.filter(m => { if (T.nodes.has(m.row.target)) return true; missing(m.row.target, { kind: 'dead-target', source: id, target: m.row.target }); return false; });
    const best = live.reduce((b, m) => (b === null || lexLess(m.rank, b) ? m.rank : b), null);
    const targets = [...new Set(live.filter(m => sameRank(m.rank, best)).map(m => m.row.target))].sort();
    if (targets.length > 1) { faults.push({ kind: 'conflict', source: id, targets }); state.set(id, { held: true }); continue; }
    if (targets.length === 1) placeOf.set(id, targets[0]);
  }
  const mastersOf = s => {
    const out = [];
    if (s.proto != null) {
      const seen = new Set();
      for (let x = s.proto; x != null && !seen.has(x); ) {
        seen.add(x);
        const p = state.get(x)?.paired;
        if (p) out.push({ role: 'proto', target: p });
        x = S.nodes.get(x)?.proto ?? S.nodes.get(x)?.from ?? null;
      }
    }
    if (!placeOf.has(s.id) && s.parent != null) {
      const member = matches(s, R.pairs).find(m => m.reach === 'comp' && m.key.includes('/') && T.nodes.has(m.row.target))?.row.target;
      if (member) out.push({ role: 'comp', target: member });
    }
    const seen = new Set();
    for (let x = s.from; x != null && !seen.has(x); x = S.nodes.get(x)?.from ?? null) {
      seen.add(x);
      const p = state.get(x)?.paired;
      if (p) out.push({ role: 'slot', target: p });
    }
    return out;
  };
  const slotMasterIn = (s, useComp = false) => {
    const ms = mastersOf(s);
    return (useComp ? ms.find(m => m.role === 'comp') : null)?.target ?? ms.find(m => m.role === 'slot')?.target ?? null;
  };
  const protoMasterIn = s => {
    const ms = mastersOf(s);
    return (s.proto != null ? ms.find(m => m.role === 'proto') : ms.find(m => m.role === 'slot'))?.target ?? null;
  };
  const eligible = new Set([...S.nodes.keys()].filter(id => !state.has(id)));
  const taken = new Set([...state.values()].filter(st => st.paired).map(st => st.paired));
  const twinsOf = (s, ok, useComp = false) => {
    const ep = effectiveParentOf(s.id);
    const sibs = placeOf.has(s.id) || ep === null ? [s.id] : effectiveKids(ep);
    const sm = slotMasterIn(s, useComp);
    return sibs.filter(k => ok(k) && slotMasterIn(S.nodes.get(k), useComp) === sm);
  };
  const unboundBelow = t => { const out = []; const stack = [...T.nodes.get(t).kids]; while (stack.length) { const x = stack.pop(); if (taken.has(x)) continue; out.push(x); stack.push(...T.nodes.get(x).kids); } return out; };
  const settled = new Set(state.keys());
  const shared = new Map();
  for (;;) {
    for (const id of [...state.keys()]) if (!settled.has(id)) state.delete(id);
    const pass = [];
    for (const id of S.order) {
      if (state.has(id)) continue;
      const s = S.nodes.get(id);
      if (shared.has(id)) { pass.push({ kind: 'ambiguous', source: id, targets: [shared.get(id)] }); state.set(id, { held: true }); continue; }
      const ep = effectiveParentOf(id);
      const scope = (ep && state.get(ep)?.paired) || placeOf.get(id);
      const useComp = Boolean(scope && !placeOf.has(id));
      const master = slotMasterIn(s, useComp);
      if (master && scope) {
        const cands = nearest(unboundBelow(scope), master, 1);
        if (cands.length === 1 && twinsOf(s, k => eligible.has(k), useComp).length === 1) { state.set(id, { paired: cands[0], via: 'derived' }); continue; }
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

  const pairedToCount = new Map();
  for (const st of state.values()) if (st.paired) pairedToCount.set(st.paired, (pairedToCount.get(st.paired) ?? 0) + 1);
  const replaces = [];
  const replaced = new Map();
  const resetDerivedSubtree = sid => {
    const stack = [...(S.nodes.get(sid)?.kids ?? [])];
    while (stack.length) {
      const k = stack.pop();
      if (state.get(k)?.via === 'derived') state.set(k, { free: true });
      stack.push(...(S.nodes.get(k)?.kids ?? []));
    }
  };
  for (const id of S.order) {
    const s = S.nodes.get(id);
    const t = state.get(id)?.paired;
    if (!t) continue;
    const pm = protoMasterIn(s);
    if (pm && !deltaStar(t).has(pm)) {
      const isSwap = s.proto != null || (T.nodes.get(t)?.from != null && T.nodes.get(pm)?.parent === null);
      if (isSwap && owns(t) && pairedToCount.get(t) === 1) {
        replaces.push({ seed: id, target: { node: t }, from: T.nodes.get(t).from ?? null, to: pm });
        replaced.set(id, { image: pm, target: t });
        resetDerivedSubtree(id);
      } else {
        faults.push({ kind: 'mismatch', source: id, target: t, master: pm });
        if (isSwap && !owns(t)) suppressed.push({ kind: 'non-owned-swap', source: id, target: { node: t } });
      }
    } else if (s.proto != null && !pm) {
      const sm = slotMasterIn(s);
      if (sm && !deltaStar(t).has(sm)) faults.push({ kind: 'mismatch', source: id, target: t, master: sm });
    }
  }

  const inSealedPrefab = new Set();
  for (const id of preorder) {
    if (excluded.has(id) || passed.has(id)) continue;
    const s = S.nodes.get(id);
    const held = state.get(id)?.held;
    const ep = effectiveParentOf(id);
    const parentSealed = ep != null && inSealedPrefab.has(ep);
    if (parentSealed || (!held && protoMasterIn(s) != null))
      inSealedPrefab.add(id);
  }
  const created = new Map();
  const creates = [];
  const refOf = id => { const st = state.get(id); return st?.paired ? { node: st.paired } : created.has(id) ? { seed: id } : null; };
  const partsOf = s => [...new Set([...matches(s, R.writes), ...matches(s, R.parts)].map(m => m.row.target).filter(t => t.startsWith('./')).map(t => t.slice(2)))].sort();
  const isExposedSlot = id => { const st = id != null ? state.get(id) : null; return st?.paired != null && st.via !== 'record'; };
  for (const id of preorder) {
    const s = S.nodes.get(id);
    if (!state.get(id)?.free) continue;
    const place = placeOf.get(id);
    const ep = effectiveParentOf(id);
    const own = ep !== null ? refOf(ep) : null;
    if (place && own?.node && own.node !== place) { faults.push({ kind: 'conflict', source: id, targets: [own.node, place].sort() }); continue; }
    if (ep === null && !place) { faults.push({ kind: 'unplaced', source: id }); continue; }
    const parent = place ? { node: place } : own;
    if (!parent) {
      if (ep !== null && absorbed.has(ep)) {
        if (isExposedSlot(s.from)) faults.push({ kind: 'underived', source: id });
        absorbed.add(id);
        state.set(id, { absorbed: true });
      }
      continue;
    }
    const slotMaster = slotMasterIn(s, true);
    const protoMaster = protoMasterIn(s);
    const image = place ? undefined : (created.get(ep)?.image ?? replaced.get(ep)?.image);
    const inCopy = slotMaster && image ? nearest(strictDescendants(image), slotMaster, 0) : [];
    if (inCopy.length === 1 && twinsOf(s, k => state.get(k)?.free, true).length === 1) {
      let effImage = inCopy[0];
      if (s.proto != null && protoMaster && !deltaStar(inCopy[0]).has(protoMaster)) {
        replaces.push({ seed: id, target: { seed: id }, from: inCopy[0], to: protoMaster });
        effImage = protoMaster;
      }
      created.set(id, { image: effImage, implied: true });
      creates.push({ seed: id, parent, after: null, from: inCopy[0], parts: partsOf(s), implied: true });
      continue;
    }
    if (ep !== null && inSealedPrefab.has(ep) && !place && s.from != null && !isExposedSlot(s.from)) {
      absorbed.add(id);
      state.set(id, { absorbed: true });
      continue;
    }
    if (ep !== null && inSealedPrefab.has(ep) && (isExposedSlot(s.from) || protoMaster != null))
      faults.push({ kind: 'underived', source: id });
    const allSibs = place || ep === null ? [] : effectiveKids(ep);
    const idx = allSibs.indexOf(id);
    const siblings = idx > 0 ? allSibs.slice(0, idx).filter(k => refOf(k)) : [];
    const after = siblings.length ? refOf(siblings[siblings.length - 1]) : null;
    created.set(id, { image: protoMaster || null });
    creates.push({ seed: id, parent, after, from: protoMaster || null, parts: partsOf(s), implied: false });
  }

  const isDerivedTarget = (s, target) => {
    const pm = protoMasterIn(s) ?? slotMasterIn(s, true);
    if (!pm) return false;
    if (target.node !== undefined) {
      const owner = T.partOwner.get(target.node) ?? target.node;
      if (replaced.get(s.id)?.target === owner) return true;
      return deltaStar(owner).has(pm);
    }
    if (target.seed !== undefined) {
      const img = created.get(target.seed)?.image;
      return !!img && deltaStar(img).has(pm);
    }
    return false;
  };

  const isPrefabMemberTarget = (s, target) => {
    if (!isDerivedTarget(s, target)) return false;
    if (target.node !== undefined) {
      const owner = T.partOwner.get(target.node) ?? target.node;
      return isMember(owner);
    }
    if (target.seed !== undefined) {
      return created.get(target.seed)?.implied === true;
    }
    return false;
  };
  const pairedAncTarget = id => {
    for (let p = effectiveParentOf(id); p != null; p = effectiveParentOf(p)) {
      const pt = state.get(p)?.paired;
      if (pt) return pt;
    }
    return null;
  };
  const isWrappedMember = (s, target) => {
    if (target.node === undefined) return false;
    const owner = T.partOwner.get(target.node) ?? target.node;
    if (!isMember(owner)) return false;
    const tParent = T.nodes.get(owner)?.parent ?? null;
    const anc = pairedAncTarget(s.id);
    if (!tParent || !anc || tParent === anc) return false;
    for (let x = T.nodes.get(tParent)?.parent ?? null; x != null; x = T.nodes.get(x)?.parent ?? null) {
      if (x === anc) return true;
    }
    return false;
  };
  const isTemplateProtected = (s, target, fact, reach) => {
    if (reach !== 'gen') return false;
    if (!isPrefabMemberTarget(s, target)) return false;
    return fact.inherited === true || (fact.frameRelative === true && isWrappedMember(s, target));
  };

  const slots = new Map();
  const translate = (v, bad) => Array.isArray(v) ? v.map(x => translate(x, bad))
    : isObj(v) ? (Object.keys(v).length === 1 && isStr(v.$ref)
      ? (refOf(v.$ref) ? { $ref: refOf(v.$ref) } : (bad.push(v.$ref), v))
      : Object.fromEntries(Object.entries(v).map(([k, x]) => [k, translate(x, bad)])))
      : v;
  for (const id of preorder) {
    const s = S.nodes.get(id);
    if (excluded.has(id)) continue;
    const isAbsorbed = absorbed.has(id);
    const self = refOf(id);
    for (const { row, rank, reach } of matches(s, R.writes)) {
      const fact = row.isConst ? (s.raw.anchor ? null : { set: row.constVal }) : s.facts.get(row.attr);
      if (!fact) continue;
      if (isAbsorbed && row.target[0] !== '=') {
        suppressed.push({ kind: 'sealed', source: id, attr: row.attr, tattr: row.tattr, rank });
        continue;
      }
      if (!self && row.target[0] !== '=') {
        suppressed.push({ kind: 'unpaired', source: id, attr: row.attr, tattr: row.tattr, rank });
        continue;
      }
      let target;
      if (row.target === '.') target = self;
      else if (row.target.startsWith('./')) {
        const part = row.target.slice(2);
        if (self.seed) target = { seed: self.seed, part };
        else if (T.nodes.get(self.node).parts.has(part)) target = { node: T.nodes.get(self.node).parts.get(part) };
        else {
          const nodeTarget = { node: self.node };
          if (reach !== 'spec' && !owns(self.node)) {
            suppressed.push({ kind: 'unowned', source: id, attr: row.attr, target: nodeTarget, tattr: row.tattr, rank });
            continue;
          }
          if (fact !== 'unset' && isTemplateProtected(s, nodeTarget, fact, reach)) {
            suppressed.push({ kind: 'inherited', source: id, attr: row.attr, target: nodeTarget, tattr: row.tattr, rank });
            continue;
          }
          const fault = { kind: 'missing-part', source: id, target: self.node, part };
          if (T.nodes.get(self.node).partsKnown) faults.push(fault); else missing(self.node, fault);
          continue;
        }
      } else {
        const t = row.target.slice(1);
        if (!exists(t)) { missing(t, { kind: 'dead-target', source: id, target: t }); continue; }
        target = { node: t };
      }
      if (target.node && claims.has(canon([target.node, row.tattr]))) {
        suppressed.push({ kind: 'claimed', source: id, attr: row.attr, target, tattr: row.tattr, rank });
        continue;
      }
      if (target.node && reach !== 'spec' && !owns(target.node)) {
        suppressed.push({ kind: 'unowned', source: id, attr: row.attr, target, tattr: row.tattr, rank });
        continue;
      }
      let intent;
      let fromInherited = false;
      if (fact === 'unset') {
        intent = 'unset';
      } else if (isTemplateProtected(s, target, fact, reach)) {
        const wasWritten = target.node !== undefined && written.has(canon([id, target.node, row.tattr]));
        if (!wasWritten) {
          suppressed.push({ kind: 'inherited', source: id, attr: row.attr, target, tattr: row.tattr, rank });
          continue;
        }
        intent = 'unset';
        fromInherited = true;
      } else {
        const bad = [];
        intent = { set: translate(fact.set, bad) };
        if (bad.length) { faults.push({ kind: 'unpaired-ref', source: id, attr: row.attr, refs: [...new Set(bad)].sort() }); continue; }
      }
      const key = canon([target, row.tattr]);
      if (!slots.has(key)) slots.set(key, { target, attr: row.tattr, cands: [] });
      slots.get(key).cands.push({ rank, intent, by: [id, row.attr], fromInherited });
    }
  }
  const puts = [], clears = [];
  for (const { target, attr, cands } of slots.values()) {
    const active = cands.filter(c => !c.fromInherited);
    const pool = active.length ? active : cands;
    const best = pool.reduce((b, c) => (lexLess(c.rank, b) ? c.rank : b), pool[0].rank);
    const top = pool.filter(c => sameRank(c.rank, best));
    const losers = cands.filter(c => !top.includes(c));
    const topBy = byCanon(top.map(c => c.by));
    for (const l of losers) {
      if (l.fromInherited && active.length) {
        suppressed.push({ kind: 'inherited', source: l.by[0], attr: l.by[1], target, tattr: attr, rank: l.rank });
      } else {
        suppressed.push({ kind: 'shadowed', source: l.by[0], attr: l.by[1], target, tattr: attr, rank: l.rank, winnerRank: best, by: topBy });
      }
    }
    const intents = new Set(top.map(c => canon(c.intent)));
    if (intents.size > 1) { faults.push({ kind: 'conflict', slot: { target, attr } }); continue; }
    if (top[0].intent === 'unset') clears.push({ target, attr, by: topBy });
    else puts.push({ target, attr, v: top[0].intent.set, by: topBy });
  }

  const pairs = [...state].filter(([, st]) => st.paired).map(([s, st]) => [s, st.paired, st.via]);
  return {
    plan: { pairs: byCanon(pairs), creates: byCanon(creates), replaces: byCanon(replaces), puts: byCanon(puts), clears: byCanon(clears), absorbed: [...absorbed].sort() },
    suppressed: byCanon(suppressed),
    faults: byCanon(faults),
    needs: [...needs].sort(),
  };
}
