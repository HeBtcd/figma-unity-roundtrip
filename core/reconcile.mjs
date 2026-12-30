import { parseConstField } from './rows.mjs';
import {
  arr, byCanon, canon, declarations, forestOf, isObj, isStr, keyOf, lexLess, resolveSlots, sameRank,
} from './composition.mjs';

// Preserve the original public entry points for table and fragment callers.
export { canon, compose, joinSlots, rankSlots, resolveSlots, translateFragments as translate } from './composition.mjs';

// Interpret the same declarations against a snapshot. Binding is performed by
// the original placement/ownership rules. One logical node can own multiple
// fields and sources. Never arbitrate a logical slot before resolving aliases.
export function planFragments(fragments, targetIR, ownership = {}, mounts = {}) {
  const { nodes, candidates, faults, needs } = declarations(fragments);
  const blocked = () => ({ plan: null, suppressed: [], faults: byCanon(faults), needs: [...needs].sort() });
  if (faults.length || needs.size) return blocked();
  const rows = [];
  const source = new Map(nodes.map(({ id, parent, order, parts }) => {
    const place = 'place:' + id, key = 'fields:' + id;
    if (Object.hasOwn(mounts, id)) {
      if (!keyOf(mounts[id])) throw new TypeError('expected a mount identity');
      rows.push([place, '', '^' + mounts[id], '']);
    }
    for (const part of Object.keys(parts)) rows.push([key, '', './' + part, '']);
    return [id, { id, parent, order, names: [{ key, reach: 'gen' }, { key: place, reach: 'spec' }], facts: {} }];
  }));
  // These private row keys live for one call only. Persisted records use
  // logical node identities. Restore the original rank and provenance below.
  const descriptors = new Map();
  for (const c of byCanon(candidates)) {
    const { seed, part } = c.target, attr = 'field:' + descriptors.size;
    descriptors.set(attr, c);
    const s = source.get(seed);
    s.facts[attr] = c.intent === 'unset' ? { unset: true } : c.intent;
    rows.push([s.names[0].key, attr, part === undefined ? '.' : './' + part, c.attr]);
  }
  const batch = collect({ nodes: [...source.values()] }, targetIR, [rows], ownership);
  const bound = new Map(batch.plan.pairs.map(([s, t]) => [s, t]));
  const targets = new Map(arr(targetIR?.nodes).map((node, i) =>
    [node?.id, { node, position: [node?.order ?? 0, i] }]));
  const fresh = new Map(batch.plan.creates.map(c => [c.seed, c]));

  // The declared order is global (order, id). Project it onto each physical
  // parent after binding, keeping existing nodes and fresh seeds distinct.
  // An alias or a manual reorder must not send the insertion cursor backwards.
  const tails = new Map(), positions = new Map();
  const missingParts = new Set(batch.faults.filter(f => f.kind === 'missing-part').map(f => canon([f.source, f.part])));
  for (const { id, parent, parts } of nodes) {
    const create = fresh.get(id);
    if (create) {
      // A fresh parent has no existing subtree in which to select a mount.
      if (parent !== null && Object.hasOwn(mounts, id) && fresh.has(parent))
        faults.push({ kind: 'unplaced', source: id });
      const key = canon(create.parent);
      create.after = tails.get(key) ?? null;
      tails.set(key, { seed: id });
      continue;
    }
    if (!bound.has(id)) continue;
    const target = bound.get(id);
    const { node, position } = targets.get(target);
    // The original collector checks writes. A declaration also requires a
    // component when it has no writes, even if it is only used by reference.
    for (const part of Object.keys(parts)) {
      if (node.parts && Object.hasOwn(node.parts, part) && keyOf(node.parts[part])) continue;
      if (node.parts === null && targetIR.complete === false) needs.add(target);
      else if (!missingParts.has(canon([id, part]))) faults.push({ kind: 'missing-part', source: id, target, part });
    }
    const expected = Object.hasOwn(mounts, id) ? mounts[id] : parent !== null ? bound.get(parent) : node.parent;
    if (node.parent == null || node.parent !== expected) continue;
    const prior = positions.get(node.parent);
    if (prior && !lexLess(prior, position)) continue;
    positions.set(node.parent, position);
    tails.set(canon({ node: node.parent }), { node: target });
  }
  batch.plan.creates = byCanon(batch.plan.creates);
  const bindRef = v => {
    if (Array.isArray(v)) return v.map(bindRef);
    if (!isObj(v)) return v;
    if (!Object.hasOwn(v, '$ref') || Object.keys(v).length !== 1)
      return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, bindRef(x)]));
    const { id, part } = v.$ref;
    if (fresh.has(id)) return { $ref: part === undefined ? { seed: id } : { seed: id, part } };
    const node = bound.get(id);
    if (node !== undefined && part === undefined) return { $ref: { node } };
    const parts = targets.get(node)?.node?.parts;
    if (parts && Object.hasOwn(parts, part) && isStr(parts[part])) return { $ref: { node: parts[part] } };
    if (node !== undefined && parts === null && targetIR.complete === false) needs.add(node);
    else faults.push({ kind: 'unpaired-ref', node: id, part: part ?? null });
    return null;
  };
  batch.candidates = batch.candidates.map(c => {
    const { origins, rank } = descriptors.get(c.by[1]);
    const intent = c.intent === 'unset' ? 'unset' : { set: bindRef(c.intent.set) };
    return { target: c.target, attr: c.attr, intent, origins, rank };
  });
  batch.suppressed = batch.suppressed.flatMap(s => {
    const d = descriptors.get(s.attr);
    return !d ? [s] : d.origins.map(([source, attr]) => ({ ...s, source, attr, rank: d.rank }));
  });
  batch.faults.push(...faults);
  batch.needs = [...new Set([...batch.needs, ...needs])].sort();
  const out = finish(batch);
  if (out.faults.length || out.needs.length) out.plan = null;
  return out;
}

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
    n.names = arr(n.raw.names).filter(x => isObj(x) && isStr(x.key) && (
      x.reach === 'spec' || x.reach === 'gen' ||
      (x.reach === 'comp' && (x.role === undefined || x.role === 'member' || x.role === 'root'))));
    if (n.names.length !== arr(n.raw.names).length) faults.push({ kind: 'malformed', side: 'source', node: n.id });
    const facts = n.facts = isObj(n.raw.facts) ? n.raw.facts : {};
    for (const a in facts) {
      const f = facts[a];
      if (Object.hasOwn(facts, a) && !(isObj(f) && ('set' in f || f.unset === true)))
        faults.push({ kind: 'malformed', side: 'source', node: n.id, attr: a });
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
      else add(writes, key, { rule: row, table: t, attr, tattr, target, ...(cst ? { isConst: true, constVal: cst.value } : {}) });
    }
    else faults.push({ kind: 'bad-row', row: arr(row) });
  }));
  return { pairs, excludes, passes, writes, parts, places };
};


export function reconcile(sourceIR, targetIR, rules, ownership, policy = {}) {
  return finish(collect(sourceIR, targetIR, rules, ownership, policy));
}

export function collect(sourceIR, targetIR, rules, ownership, policy = {}) {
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
  const matches = (s, m) => s.names.flatMap(({ key, reach, role }, i) =>
    arr(m.get(key)).map(row => ({ row, rank: [i, row.table], reach, role })));
  const bestTargets = live => {
    const best = live.reduce((b, m) => (b === null || lexLess(m.rank, b) ? m.rank : b), null);
    return [...new Set(live.filter(m => sameRank(m.rank, best)).map(m => m.row.target))].sort();
  };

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
  const memberTargets = new Map();
  const evidence = id => {
    const s = S.nodes.get(id);
    const allPairs = matches(s, R.pairs);
    suppressGenSpecOnly(id, allPairs);
    // A component row can identify a member's master, never its direct pair.
    // Legacy comp names on children remain eligible without an explicit role.
    if (s.parent !== null) {
      const members = allPairs.filter(m => m.reach === 'comp' && m.role !== 'root' && T.nodes.has(m.row.target));
      if (members.length) memberTargets.set(id, bestTargets(members));
    }
    const explicit = allPairs.filter(m => m.reach === 'spec');
    const live = explicit.filter(m => { if (T.nodes.has(m.row.target)) return true; missing(m.row.target, { kind: 'dead-target', source: id, target: m.row.target }); return false; });
    const targets = bestTargets(live);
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
  for (const id of ownership?.detached ?? []) {
    if (S.nodes.has(id) && !state.has(id)) state.set(id, { held: true });
  }
  const placeOf = new Map();
  for (const id of S.nodes.keys()) {
    if (excluded.has(id) || passed.has(id) || state.get(id)?.paired) continue;
    const allPlaces = matches(S.nodes.get(id), R.places);
    suppressGenSpecOnly(id, allPlaces);
    const ms = allPlaces.filter(m => m.reach === 'spec');
    if (!ms.length) continue;
    const live = ms.filter(m => { if (T.nodes.has(m.row.target)) return true; missing(m.row.target, { kind: 'dead-target', source: id, target: m.row.target }); return false; });
    const targets = bestTargets(live);
    if (targets.length > 1) { faults.push({ kind: 'conflict', source: id, targets }); state.set(id, { held: true }); continue; }
    if (targets.length === 1) placeOf.set(id, targets[0]);
    else state.set(id, { held: true }); // A missing explicit mount cannot fall back to another parent.
  }
  // Direct pairs, records and explicit placement take precedence over derivation.
  for (const [id, targets] of memberTargets) {
    if (targets.length > 1 && !state.has(id) && !placeOf.has(id)) {
      faults.push({ kind: 'conflict', source: id, targets });
      state.set(id, { held: true });
    }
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
    const members = memberTargets.get(s.id);
    if (members?.length === 1 && !placeOf.has(s.id)) out.push({ role: 'comp', target: members[0] });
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
    if (s.proto == null) {
      const local = s.raw.anchor && s.from != null && state.get(s.id)?.via === 'rule'
        ? state.get(s.id).paired
        : ms.find(m => m.role === 'comp')?.target;
      if (local && T.nodes.get(local)?.raw.instantiable === true) return local;
    }
    const target = ms.find(m => m.role === (s.proto != null ? 'proto' : 'slot'))?.target;
    return target ?? null;
  };
  const templateIn = s => {
    const target = protoMasterIn(s);
    const seen = new Set();
    for (let id = target; id != null && !seen.has(id); id = T.nodes.get(id)?.from) {
      seen.add(id);
      if (T.nodes.get(id)?.raw.instantiable !== false) return target;
    }
    return null;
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
  const within = (target, root) => {
    for (let t = target; t != null; t = T.nodes.get(t).parent) if (t === root) return true;
    return false;
  };
  const settled = new Set(state.keys());
  const shared = new Map();
  for (;;) {
    for (const id of [...state.keys()]) if (!settled.has(id)) state.delete(id);
    const pass = [];
    for (const id of S.order) {
      if (state.has(id)) continue;
      const s = S.nodes.get(id);
      if (shared.has(id)) { pass.push({ kind: 'ambiguous', source: id, targets: [shared.get(id)] }); state.set(id, { held: true }); continue; }
      // A place narrows both derivation and creation to the selected subtree.
      const parent = state.get(effectiveParentOf(id))?.paired;
      const place = placeOf.get(id);
      if (place && parent && !within(place, parent)) {
        pass.push({ kind: 'conflict', source: id, targets: [parent, place].sort() });
        state.set(id, { held: true });
        continue;
      }
      const scope = place ?? parent;
      const useComp = Boolean(scope && !place);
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
    // Variant definitions can describe the same slot of one shared template.
    // They provide correspondence only. Real instances still require exclusivity.
    const separateDefinitions = ids => {
      const parents = ids.map(effectiveParentOf);
      return new Set(parents).size === ids.length
        && ids.every(id => S.nodes.get(id).raw.anchor === true && !placeOf.has(id))
        && parents.every(p => S.nodes.get(p)?.raw.anchor === true && state.get(p)?.paired)
        && new Set(parents.map(p => state.get(p).paired)).size === 1;
    };
    const clash = [...by].filter(([, ids]) => ids.length > 1 && !separateDefinitions(ids));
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

  // Optional insertion semantics from the flattened branch. The original
  // four-argument API ignores inserted, even when supplied by an old caller.
  const insertions = policy?.insertions === true;
  const insertionPath = new Set();
  if (insertions) {
    for (let i = preorder.length - 1; i >= 0; i--) {
      const id = preorder[i];
      if (excluded.has(id) || passed.has(id)) continue;
      if (!S.nodes.get(id).raw.inserted && !insertionPath.has(id)) continue;
      insertionPath.add(id);
      const parent = effectiveParentOf(id);
      if (parent != null) insertionPath.add(parent);
    }
  }
  const managedChildren = new Set();
  const inSealedPrefab = new Set();
  for (const id of preorder) {
    if (excluded.has(id) || passed.has(id)) continue;
    const s = S.nodes.get(id);
    const held = state.get(id)?.held;
    const ep = effectiveParentOf(id);
    const parentSealed = ep != null && inSealedPrefab.has(ep) && !placeOf.has(id) && !(insertions && s.raw.inserted);
    const paired = state.get(id)?.paired;
    if (!placeOf.has(id) && (managedChildren.has(ep) ||
        (paired != null && claims.has(canon([paired, 'children'])))))
      managedChildren.add(id);
    const boundDefinition = paired != null && paired === protoMasterIn(s);
    if (parentSealed || boundDefinition || (!held && templateIn(s) != null))
      inSealedPrefab.add(id);
  }
  const created = new Map();
  const creates = [];
  const refOf = id => { const st = state.get(id); return st?.paired ? { node: st.paired } : created.has(id) ? { seed: id } : null; };
  const inheritedParts = new Set(Array.isArray(targetIR?.inheritedParts) ? targetIR.inheritedParts : []);
  const available = (part, image) => !inheritedParts.has(part) || T.nodes.get(image)?.parts.has(part);
  const partsOf = (s, image) => [...new Set([...matches(s, R.writes), ...matches(s, R.parts)].map(m => m.row.target).filter(t => t.startsWith('./')).map(t => t.slice(2)).filter(part => available(part, image)))].sort();
  const isExposedSlot = id => { const st = id != null ? state.get(id) : null; return st?.paired != null && st.via !== 'record'; };
  for (const id of preorder) {
    const s = S.nodes.get(id);
    if (!state.get(id)?.free) continue;
    const place = placeOf.get(id);
    const ep = effectiveParentOf(id);
    const own = ep !== null ? refOf(ep) : null;
    // A swap retains the root identity. Its old descendants are unsafe anchors.
    const swap = place && replaces.find(r => r.target.node && r.target.node !== place && within(place, r.target.node));
    if (swap) { faults.push({ kind: 'conflict', source: id, targets: [swap.target.node, place].sort() }); continue; }
    if (managedChildren.has(id)) {
      absorbed.add(id);
      state.set(id, { absorbed: true });
      continue;
    }
    if (s.raw.anchor && ep === null && !place) continue;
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
    const protoMaster = place || inSealedPrefab.has(ep) ? protoMasterIn(s) : templateIn(s);
    const image = place ? undefined : (created.get(ep)?.image ?? replaced.get(ep)?.image);
    const inCopy = slotMaster && image ? nearest(strictDescendants(image), slotMaster, 0) : [];
    if (inCopy.length === 1 && twinsOf(s, k => state.get(k)?.free, true).length === 1) {
      let effImage = inCopy[0];
      if (s.proto != null && protoMaster && !deltaStar(inCopy[0]).has(protoMaster)) {
        replaces.push({ seed: id, target: { seed: id }, from: inCopy[0], to: protoMaster });
        effImage = protoMaster;
      }
      created.set(id, { image: effImage, implied: true, parent });
      creates.push({ seed: id, parent, after: null, from: inCopy[0], parts: partsOf(s, effImage), implied: true });
      continue;
    }
    const sealed = ep !== null && inSealedPrefab.has(ep) && !insertionPath.has(id);
    if (sealed && !place && s.from != null && !isExposedSlot(s.from)) {
      absorbed.add(id);
      state.set(id, { absorbed: true });
      continue;
    }
    if (sealed && (isExposedSlot(s.from) || protoMaster != null))
      faults.push({ kind: 'underived', source: id });
    const siblings = ep === null ? [] : effectiveKids(ep);
    const previous = siblings.slice(0, siblings.indexOf(id)).findLast(k => {
      const pair = state.get(k)?.paired;
      if (pair) return T.nodes.get(pair).parent === parent.node;
      const prior = created.get(k)?.parent;
      return prior && prior.node === parent.node && prior.seed === parent.seed;
    });
    const after = refOf(previous);
    created.set(id, { image: protoMaster || null, parent });
    creates.push({ seed: id, parent, after, from: protoMaster || null, parts: partsOf(s, protoMaster), implied: false });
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

  const candidates = [];
  const declarations = policy?.declarations && new WeakMap();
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
      if (row.target[0] !== '=' && (policy?.targetsOnly ? !self?.node : policy?.execution && !self)) continue;
      const fact = row.isConst ? (s.raw.anchor ? null : { set: row.constVal })
        : Object.hasOwn(s.facts, row.attr) ? s.facts[row.attr] : null;
      if (!isObj(fact) || !('set' in fact || fact.unset === true)) continue;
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
        if (self.seed && !available(part, created.get(self.seed)?.image)) {
          suppressed.push({ kind: 'unowned', source: id, attr: row.attr, tattr: row.tattr, rank });
          continue;
        }
        if (self.seed) target = { seed: self.seed, part };
        else if (T.nodes.get(self.node).parts.has(part)) target = { node: T.nodes.get(self.node).parts.get(part) };
        else {
          const nodeTarget = { node: self.node };
          if (reach !== 'spec' && !owns(self.node)) {
            suppressed.push({ kind: 'unowned', source: id, attr: row.attr, target: nodeTarget, tattr: row.tattr, rank });
            continue;
          }
          if ('set' in fact && isTemplateProtected(s, nodeTarget, fact, reach)) {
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
      if (!('set' in fact)) {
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
      const by = [id, row.attr];
      declarations?.set(by, policy.declarations.get(row.rule));
      candidates.push({ target, attr: row.tattr, rank, intent, by, fromInherited });
    }
  }

  const pairs = [...state].filter(([, st]) => st.paired).map(([s, st]) => [s, st.paired, st.via]);
  return {
    plan: { pairs: byCanon(pairs), creates: byCanon(creates), replaces: byCanon(replaces), absorbed: [...absorbed].sort() },
    candidates, suppressed, faults, needs: [...needs].sort(), ...(declarations && { declarations }),
  };
}

export function finish({ plan, candidates, suppressed, faults, needs }, evaluate) {
  const writes = resolveSlots(candidates, evaluate);
  return {
    plan: { pairs: plan.pairs, creates: plan.creates, replaces: plan.replaces, puts: writes.puts, clears: writes.clears, absorbed: plan.absorbed },
    suppressed: byCanon(suppressed.concat(writes.suppressed)),
    faults: byCanon(faults.concat(writes.faults)),
    needs,
  };
}
