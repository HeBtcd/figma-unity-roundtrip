import { reconcile } from '../core/reconcile.mjs';
import { cellsOf, domainOf } from '../frontend/figma/figma.mjs';
import { isMasterType } from './model.mjs';
import { parseGid, gidOf, GID_FILE, parseType, objectOf, childrenOf, parentOf, membersOf, componentsOf as partsOf } from '../backend/unity/unityfile.mjs';
import { fold, mintFileId } from '../backend/unity/ids.mjs';
import { isObject, defines, whole, memberOfDef, relOf } from './context.mjs';
import { valueAt } from './mu.mjs';

const NONE = 'none';
// Faults that stop a node from being paired or made.
const BLOCKING = new Set(['conflict', 'ambiguous', 'unplaced', 'unplaceable']);

const baseMemo = new WeakMap();
const ruleMemo = new WeakMap();
const projectionMemo = new WeakMap();

const best = rows => {
  if (rows.length < 2) return rows;
  const t = Math.min(...rows.map(r => r.table ?? -1));
  return rows.filter(r => (r.table ?? -1) === t);
};

const decide = (ctx, e, R = rulesFor(ctx)) => {
  for (const n of e.names) {
    const object = r => n.at === 'component' && relOf(n) === '' && isObject(ctx, r[2]);
    const rows = best((R.byKey.get(n.key) ?? []).filter(r => whole(r) && (r[2] === NONE || object(r) || (parseType(r[2]) && r[2] !== 'type:1'))));
    const none = rows.find(r => r[2] === NONE);
    if (none) return { kind: NONE, key: n.key, rows: [none] };
    if (n.at === 'component' && relOf(n) === '') {
      const o = rows.find(r => isObject(ctx, r[2]));
      if (o) return { kind: 'object', key: n.key, rows: [o], unity: o[2] };
    }
    const types = rows.filter(r => parseType(r[2]) && r[2] !== 'type:1');
    if (types.length) return { kind: 'types', key: n.key, rows: types };
  }
  return { kind: 'types', key: null, rows: [] };
};

const prefabInstanceRoot = (ctx, e, R) => {
  const d = decide(ctx, e, R);
  if (d.kind !== 'object') return false;
  const g = parseGid(d.unity);
  return !!g && g.type === GID_FILE;
};

export const componentsOf = decide;

const SELF = '@self';
const roleKey = (role, key) => (role ? `${role}:${key}` : key);

export function sourceBaseOf(ctx) {
  if (baseMemo.has(ctx)) return baseMemo.get(ctx);
  const entries = ctx.ws.sessions.flatMap(s => s.index.all.filter(e => !e.internal));
  const idOf = e => e.names[0].key;
  const byId = new Map(entries.map(e => [idOf(e), e]));
  const scopeRoot = e => { for (let x = e; x; x = x.parent) if (x.node.component !== undefined && (isMasterType(x.node) || x.node.type === 'INSTANCE')) return x; return null; };
  const nameFor = (e, token) => e.names.find(n => n.at === 'component' && n.token === token) ?? null;
  const innerName = e => { const x = scopeRoot(e); return x ? nameFor(e, x.node.component) : null; };

  const virtual = new Map();
  const masterOf = (e, n) => {
    const token = n.token;
    const def = ctx.ws.authoritative.get(token);
    const m = def && memberOfDef(def, n);
    if (m && m !== e && !m.internal && byId.has(idOf(m))) return idOf(m);
    const id = `master:${n.key}`;
    if (!virtual.has(id)) {
      const up = relOf(n) !== '' && e.parent ? nameFor(e.parent, token) : null;
      virtual.set(id, { id, parent: null, order: virtual.size, names: [{ key: n.key, reach: 'spec' }], facts: {}, virtual: true });
      const parent = up ? masterOf(e.parent, up) : null;
      virtual.get(id).parent = parent && virtual.has(parent) ? parent : null;
    }
    return id;
  };

  const nodes = [];
  const rootsSeen = new Map();
  for (const e of entries) {
    const n = innerName(e);
    const from = n && !defines(ctx, e, n) ? masterOf(e, n) : null;
    const names = e.names.map(x => ({
      key: x.key,
      at: x.at,
      token: x.token,
      spec: x.at === 'own' || x.at === 'only' || (x.at === 'component' && defines(ctx, e, x)),
    }));
    const facts = Object.fromEntries(cellsOf(e.node).map(c => [c.path, { set: c.v }]));
    facts[SELF] = { set: { $ref: idOf(e) } };
    const order = e.parent ? e.parent.children.indexOf(e) : (rootsSeen.set(e, rootsSeen.size), rootsSeen.get(e));
    nodes.push({ id: idOf(e), parent: e.parent ? idOf(e.parent) : null, order, from, names, facts, entry: e });
  }
  const typeKeys = new Set(entries.flatMap(e => e.names.filter(x => x.at === 'type').map(x => x.key)));
  const base = { entries, nodes: [...nodes, ...virtual.values()], byId, idOf, typeKeys };
  baseMemo.set(ctx, base);
  return base;
}

function compileRules(ctx, typeKeys) {
  if (ruleMemo.has(ctx)) return ruleMemo.get(ctx);
  const tables = [];
  const lowered = [];
  const loweredByKey = new Map();
  const records = [];
  const emit = (r, k) => {
    (tables[r.table] ??= []).push(k);
    const l = { k, row: r, table: r.table };
    lowered.push(l);
    if (!loweredByKey.has(k[0])) loweredByKey.set(k[0], []);
    loweredByKey.get(k[0]).push(l);
  };
  for (const r of ctx.rows) {
    if (r.table === ctx.recordTable) { records.push(r); continue; }
    const [key, field, target, prop] = r;
    if (whole(r)) {
      if (r.target.none) emit(r, [key, '', 'none', '']);
      else if (r.target.family === 'unity' && isObject(ctx, target)) emit(r, [key, '', `=${target}`, '']);
      else if (r.target.family === 'type' && target !== 'type:1') emit(r, [key, '', `./${target}`, '']);
      continue;
    }
    const attr = field === '' ? SELF : field;
    const isType = r.target.family === 'type';
    const at = isType ? (target === 'type:1' ? '.' : `./${target}`) : `=${target}`;
    emit(r, [key, attr, at, prop]);
    if (!isType) emit(r, [`of:${key}`, attr, `./src:${target}`, prop]);
    else emit(r, [`of:${key}`, attr, at, prop]);
    if (typeKeys.has(key)) {
      const d = domainOf(field);
      if (d === 'placement' || d === 'content') emit(r, [`instance:${key}`, attr, at, prop]);
      if (d === 'content') emit(r, [`member:${key}`, attr, at, prop]);
    }
  }
  for (let i = 0; i < tables.length; i++) tables[i] ??= [];
  const compiled = {
    rows: ctx.rows,
    byKey: ctx.rowIndex.byKey,
    objectRows: ctx.rowIndex.objectRows,
    tables, lowered, loweredByKey, records,
  };
  ruleMemo.set(ctx, compiled);
  return compiled;
}

const rulesFor = ctx => compileRules(ctx, sourceBaseOf(ctx).typeKeys);

export function ruleRolesOf(ctx, entries, R) {
  const rootMemo = new Map();
  const instRoot = e => { if (!rootMemo.has(e)) rootMemo.set(e, prefabInstanceRoot(ctx, e, R)); return rootMemo.get(e); };
  const roleOf = e => { for (let p = e.parent; p; p = p.parent) if (instRoot(p)) return 'member'; return instRoot(e) ? 'instance' : null; };
  return new Map(entries.map(e => [e, roleOf(e)]));
}

export function projectSourceRoles(base, roles) {
  const nodes = base.nodes.map(n => {
    if (n.virtual) return { id: n.id, parent: n.parent, order: n.order, from: null, names: n.names, facts: n.facts };
    const role = roles.get(n.entry) ?? null;
    const names = n.names.map(x => {
      const key = x.at === 'type' ? roleKey(role, x.key) : x.at === 'component' && !x.spec ? `of:${x.key}` : x.key;
      return { key, reach: x.spec ? 'spec' : 'gen', at: x.at, sourceKey: x.key };
    });
    return { id: n.id, parent: n.parent, order: n.order, from: n.from, names, facts: n.facts };
  });
  const roleById = new Map(base.entries.map(e => [base.idOf(e), roles.get(e) ?? null]));
  return { nodes, byId: base.byId, idOf: base.idOf, typeKeys: base.typeKeys, entries: base.entries, base, roles: roleById };
}

function sourceOf(ctx) {
  if (projectionMemo.has(ctx)) return projectionMemo.get(ctx);
  const base = sourceBaseOf(ctx);
  const R = compileRules(ctx, base.typeKeys);
  const projected = projectSourceRoles(base, ruleRolesOf(ctx, base.entries, R));
  projectionMemo.set(ctx, projected);
  return projected;
}


function targetOf(ctx, seeds) {
  const nodes = new Map();
  const files = new Set(), loaded = new Set();
  const typeKey = (cls, script) => (cls === 114 && script ? `type:${cls}:${script}` : `type:${cls}`);
  const add = n => { if (!nodes.has(n.id)) nodes.set(n.id, n); return nodes.get(n.id); };

  const loadFile = guid => {
    if (files.has(guid)) return;
    files.add(guid);
    const f = ctx.unityFile(guid)?.model;
    if (!f) return;
    loaded.add(guid);
    const sources = new Set();
    const emit = g => (g.prefab && g.prefab !== '0'
      ? gidOf(GID_FILE, guid, `${fold([g.prefab, g.object])}`, '0')
      : gidOf(GID_FILE, guid, `${g.object}`, '0'));
    const visit = (g, parent, order) => {
      const o = objectOf(f, g, ctx.sourceOf);
      if (!o) return;
      const inInstance = g.prefab && g.prefab !== '0';
      const srcOf = obj => (inInstance && o.guid ? gidOf(GID_FILE, o.guid, `${obj}`, '0') : null);
      if (inInstance && o.guid) sources.add(o.guid);
      const id = emit(g);
      const parts = {};
      for (const c of partsOf(f, g, ctx.sourceOf)) {
        const co = objectOf(f, c, ctx.sourceOf);
        if (!co) continue;
        const cg = emit(c);
        parts[typeKey(co.classId, co.members?.m_Script?.guid ?? null)] ??= cg;
        parts[`src:${(c.prefab === g.prefab && srcOf(c.object)) || cg}`] = cg;
      }
      parts[`src:${srcOf(g.object) ?? id}`] = id;
      add({ id, parent, order, from: srcOf(g.object), parts });
      (childrenOf(f, g, ctx.sourceOf) ?? []).forEach((k, i) => visit({ ...k.g, type: GID_FILE, guid }, id, i));
    };
    let order = 0;
    for (const [id, b] of f.blocks) {
      if (b.cls !== 1 || b.stripped) continue;
      const g = { type: GID_FILE, guid, object: id, prefab: '0' };
      if (!parentOf(f, g, ctx.sourceOf)) visit(g, null, order++);
    }
    for (const [id, b] of f.blocks) {
      if (b.cls !== 1001 || b.stripped) continue;
      const inst = membersOf(f, id)?.members;
      const parent = inst?.m_Modification?.m_TransformParent?.$ref;
      const src = inst?.m_SourcePrefab?.guid;
      if ((parent != null && `${parent}` !== '0') || !src) continue;
      loadFile(src);
      for (const n of [...nodes.values()]) {
        const p = parseGid(n.id);
        if (p?.guid === src && n.parent === null) visit({ type: GID_FILE, guid, object: p.object, prefab: id }, null, order++);
      }
    }
    for (const s of sources) loadFile(s);
  };

  const expandInstance = (g, h) => {
    loadFile(h.source);
    const sceneId = (obj, prefab) => gidOf(g.type, g.guid, obj, prefab);
    const srcNodes = [...nodes.values()].filter(n => parseGid(n.id)?.guid === h.source);
    const rootSrc = gidOf(GID_FILE, h.source, g.object, '0');
    if (!nodes.has(rootSrc)) return false;
    const rename = id => { const p = parseGid(id); return p && p.guid === h.source ? sceneId(p.object, g.prefab) : null; };
    const under = new Set([rootSrc]);
    for (let grew = true; grew;) { grew = false; for (const n of srcNodes) if (!under.has(n.id) && under.has(n.parent)) { under.add(n.id); grew = true; } }
    for (const n of srcNodes) {
      if (!under.has(n.id)) continue;
      const id = rename(n.id), mh = ctx.held[id];
      let parts = null;
      if (mh?.comps) {
        parts = {};
        for (const c of mh.comps) {
          const cg = gidOf(g.type, g.guid, c.object, g.prefab);
          parts[typeKey(c.cls, c.script ?? null)] ??= cg;
          parts[`src:${gidOf(GID_FILE, h.source, c.object, '0')}`] = cg;
        }
        parts[`src:${n.id}`] = id;
      }
      add({ id: rename(n.id), parent: n.id === rootSrc ? h.parent ?? null : rename(n.parent), order: n.order, from: n.id, parts });
    }
    return true;
  };

  for (const s of seeds) {
    const g = parseGid(s);
    if (!g) continue;
    if (g.type === GID_FILE) { loadFile(g.guid); continue; }
    const h = ctx.held[s];
    if (!h) { ctx.unseen.add(s); continue; }
    if (g.prefab !== '0' && h.source && expandInstance(g, h)) continue;
    let parts = null;
    if (h.comps) { parts = {}; for (const c of h.comps) parts[typeKey(c.cls, c.script ?? null)] ??= gidOf(g.type, g.guid, c.object, g.prefab ?? '0'); }
    add({ id: s, parent: h.parent ?? null, order: 0, from: g.prefab !== '0' && h.source ? gidOf(GID_FILE, h.source, g.object, '0') : null, parts });
  }
  for (const n of nodes.values()) {
    if (n.parent != null && !nodes.has(n.parent)) n.parent = null;
    if (n.from != null && !nodes.has(n.from)) n.from = null;
  }
  return { nodes, loaded };
}


// `place` ({ node, into }) asks for one node to be made under `into`: a place row at the node's
// specific name, in the request's first table. The source is never changed (Ax1).
export function planOf(ctx, place = null, trust = place != null) {
  const S = sourceOf(ctx);
  const compiled = compileRules(ctx, S.typeKeys);
  const R = place ? { ...compiled, tables: compiled.tables.map(t => [...t]) } : compiled;
  if (place) {
    const key = S.nodes.find(n => n.id === place.node)?.names.find(x => x.reach === 'spec')?.key;
    if (!key) throw new Error(`node ${place.node} has no name of its own to place it by`);
    (R.tables[0] ??= []).push([key, '', `^${place.into}`, '']);
  }
  const specOwner = new Map();
  for (const n of S.nodes) for (const x of n.names) if (x.reach === 'spec' && !specOwner.has(x.key)) specOwner.set(x.key, n.id);
  const made = new Set(ctx.req.made ?? []);
  const records = [
    ...R.records.map(r => [specOwner.get(r[0]), r[2]]),
    ...R.lowered.filter(l => l.k[1] === '' && l.k[2][0] === '=' && made.has(l.k[2].slice(1)) && specOwner.has(l.k[0]))
      .map(l => [specOwner.get(l.k[0]), l.k[2].slice(1)]),
  ].filter(([s]) => s);
  const seeds = new Set([
    ...R.rows.filter(r => !parseType(r[2]) && parseGid(r[2])).map(r => r[2]),
    ...(ctx.req.made ?? []), ...Object.keys(ctx.held),
  ]);
  const { nodes: T, loaded } = targetOf(ctx, seeds);
  if (place) T.set(place.into, T.get(place.into) ?? { id: place.into, parent: null, order: 0, from: null, parts: {} });
  if (trust) {
    for (const id of seeds) {
      const g = parseGid(id);
      if (g && g.type !== GID_FILE && !T.has(id) && !(id in ctx.held)) T.set(id, { id, parent: null, order: 0, from: null, parts: null });
    }
  }
  const partIds = new Set([...T.values()].flatMap(n => Object.values(n.parts ?? {})));
  const gone = id => { if (T.has(id) || partIds.has(id)) return false; const g = parseGid(id); return g?.type === GID_FILE ? loaded.has(g.guid) : id in ctx.held && ctx.held[id] == null; };
  const absent = new Set();
  const alive = t => { if (!t.startsWith('=') || !gone(t.slice(1))) return true; absent.add(t.slice(1)); return false; };
  const tables = R.tables.map(t => t.filter(k => alive(k[2])));
  const live = records.filter(([, t]) => alive(`=${t}`));
  const out = reconcile({ nodes: S.nodes }, { nodes: [...T.values()], complete: false }, tables, { records: live, claims: [] });
  for (const id of out.needs) if (gone(id)) absent.add(id);
  out.needs = out.needs.filter(id => !absent.has(id));
  out.faults.push(...[...absent].sort().map(target => ({ kind: 'missing-target', target })));
  return { S, R, T, out };
}

function winningRowsOf(S, R, T, out) {
  const counterpart = new Map(out.plan.pairs.map(([s, t]) => [s, t]));
  const namesOf = new Map(S.nodes.map(n => [n.id, n.names]));
  const resolve = (k, self) => (k[2] === '.' ? self : k[2].startsWith('./') ? T.get(self)?.parts?.[k[2].slice(2)] ?? null : k[2].slice(1));
  const declaredOf = (sid, attr, tattr, target) => {
    let best = null;
    (namesOf.get(sid) ?? []).forEach((name, i) => {
      for (const l of R.loweredByKey.get(name.key) ?? []) {
        if (l.k[1] !== attr || l.k[3] !== tattr || resolve(l.k, counterpart.get(sid)) !== target) continue;
        if (!best || i < best.i || (i === best.i && l.table < best.table)) best = { i, table: l.table, row: l.row };
      }
    });
    return best?.row ?? null;
  };
  const winners = new Map();
  for (const p of [...out.plan.puts, ...out.plan.clears]) {
    if (p.target.node === undefined) continue;
    const [sid, attr] = p.by[0];
    if (!S.byId.get(sid)) continue;
    const row = declaredOf(sid, attr, p.attr, p.target.node);
    if (row) winners.set(p, row);
  }
  return { counterpart, winners };
}

// The one lowering of κ's puts and clears. A put on an existing object becomes a leaf; a put on an
// object this answer makes (`made`: seed → { unity, index, cells }) becomes a leaf on it (`fresh`);
// a put on any other planned object waits for add; anything μ cannot lower is a fault.
export function leavesOf(ctx, trust = false, planned = null, made = null) {
  const { S, R, T, out } = planned ?? planOf(ctx, null, trust);
  const { counterpart, winners } = winningRowsOf(S, R, T, out);
  const fresh = [];

  const leaves = [];
  const facts = {};
  const waiting = new Set();
  // Every planned put and clear ends as a leaf, a wait for an object add makes, or a fault (Ax3);
  // `ledger` counts each outcome so the accounting can be checked (Aμ5).
  const unencodable = [];
  const ledger = { leaf: 0, awaits: 0, fault: 0 };
  const fault = x => { unencodable.push(x); ledger.fault++; };
  for (const p of out.plan.puts) {
    const target = p.target.node;
    const [sid, attr] = p.by[0];
    const e = S.byId.get(sid);
    const m = target === undefined ? made?.get(p.target.seed) : undefined;
    if (m) {
      const leaf = { index: m.index, type: p.target.part ?? 'type:1', field: attr, property: p.attr };
      if (attr === SELF) leaf.value = { $ref: m.unity };
      else {
        const { missing, ...v } = valueAt(ctx, e, attr, m.unity, m.cells?.(e));
        if (missing !== undefined || v.value === undefined) { fault({ kind: 'unencodable', source: sid, field: attr, target: m.unity, property: p.attr, missing: missing ?? 'no value' }); continue; }
        Object.assign(leaf, v);
      }
      fresh.push(leaf); ledger.leaf++;
      continue;
    }
    if (target === undefined) { waiting.add(p.target.seed); ledger.awaits++; continue; }
    const declared = winners.get(p);
    if (!declared) { fault({ kind: 'undeclared', source: sid, field: attr, target, property: p.attr }); continue; }
    const leaf = { pair: [declared[0], declared[1], target, declared[3]], declared, at: sid };
    if (attr === SELF) {
      if (!counterpart.has(sid)) { waiting.add(sid); ledger.awaits++; continue; }
      leaf.value = { $ref: counterpart.get(sid) };
    } else {
      const { missing, ...v } = valueAt(ctx, e, attr, target);
      Object.assign(leaf, v);
      if (missing !== undefined) { fault({ kind: 'unencodable', source: sid, field: attr, target, property: declared[3], missing }); continue; }
      if (leaf.value === undefined) { fault({ kind: 'unencodable', source: sid, field: attr, target, property: declared[3], missing: 'no value' }); continue; }
    }
    leaves.push(leaf); ledger.leaf++;
    facts[sid] ??= Object.fromEntries(cellsOf(e.node).map(x => [x.path, x.v]));
  }
  // A clear removes the value's override, so the object takes the value of the object it derives
  // from (Ax7 `unset` clears; in Unity, a prefab instance's property override is reverted). An object
  // that derives from nothing has no value to return to: that clear is a fault. An object this answer
  // makes has no overrides yet, so a clear on it already holds.
  const ownerOf = new Map();
  for (const n of T.values()) { ownerOf.set(n.id, n); for (const id of Object.values(n.parts ?? {})) ownerOf.set(id, n); }
  for (const c of out.plan.clears) {
    const target = c.target.node;
    const [sid, attr] = c.by[0];
    const m = target === undefined ? made?.get(c.target.seed) : undefined;
    if (m) { fresh.push({ index: m.index, type: c.target.part ?? 'type:1', field: attr, property: c.attr, clear: true }); ledger.leaf++; continue; }
    if (target === undefined) { waiting.add(c.target.seed); ledger.awaits++; continue; }
    const declared = winners.get(c);
    if (!declared) { fault({ kind: 'undeclared', source: sid, field: attr, target, property: c.attr }); continue; }
    if (!ownerOf.get(target)?.from) { fault({ kind: 'unlowered-clear', source: sid, field: attr, target, property: declared[3] }); continue; }
    leaves.push({ pair: [declared[0], declared[1], target, declared[3]], declared, at: sid, clear: true }); ledger.leaf++;
  }
  return { S, R, out, leaves, fresh, facts, waiting, unencodable, ledger };
}

export function syncReconcile(ctx) {
  const { S, R, out, leaves, facts, waiting, unencodable, ledger } = leavesOf(ctx);
  // The same partition add answers in: a node κ plans to create is `planned` (add makes it).
  const outcome = settle(S, R, out, S.nodes.map(n => n.id), new Map(out.plan.creates.map(c => [c.seed, 'planned'])), 'sync');
  const count = {};
  for (const o of outcome.values()) count[o] = (count[o] ?? 0) + 1;
  return {
    outcomes: count,
    leaves, facts, ledger: { ...ledger, puts: out.plan.puts.length, clears: out.plan.clears.length },
    needs: [...new Set([...ctx.unseen, ...out.needs, ...leaves.map(l => l.pair[2])])].sort(),
    faults: [...(ctx.faults ?? []), ...out.faults, ...unencodable, ...[...waiting].sort().map(source => ({ kind: 'awaits-create', source }))],
    pairs: out.plan.pairs,
  };
}

export function fieldLeavesOf(ctx, e) {
  const sid = e.names[0].key;
  const planned = leavesOf(ctx, true);
  const mine = planned.leaves.filter(l => l.at === sid);
  const best = new Map();
  e.names.forEach((n, i) => {
    for (const r of planned.R.rows) {
      if (r[0] !== n.key || r.table === ctx.recordTable || whole(r)) continue;
      const slot = JSON.stringify([r[1], r[2], r[3]]), b = best.get(slot);
      if (!b || i < b.i || (i === b.i && r.table < b.r.table)) best.set(slot, { i, r });
    }
  });
  return [...best.values()].map(({ r }) => {
    const l = mine.find(x => x.declared === r);
    return { pair: l ? l.pair : r, declared: r, at: sid, ...(l && 'value' in l ? { value: l.value } : {}) };
  });
}

export function addReconcile(ctx, top, into) {
  const { added, records, faults, implied, paired, outcomes, ledger } = generate(ctx, top, into);
  return { added, records, faults, implied, paired, outcomes, ledger };
}

function addPlan(ctx, top, into) {
  const pg = parseGid(into ?? '');
  if (!pg || !(pg.type === '2' || pg.type === GID_FILE)) throw new Error(`generation needs a parent object, got ${into}`);
  const topId = top.names[0].key;
  if (top.internal) throw new Error(`node ${top.node.id} is internal to its document and is not generated`);
  const { S, R, T, out } = planOf(ctx, { node: topId, into });
  const under = new Set([topId]);
  for (let grew = true; grew;) { grew = false; for (const n of S.nodes) if (!under.has(n.id) && under.has(n.parent)) { under.add(n.id); grew = true; } }
  const masters = new Set(S.nodes.filter(n => under.has(n.id) && n.from).map(n => n.from));
  const faults = out.faults.filter(x => under.has(x.source) || masters.has(x.source));
  if (out.plan.pairs.some(([sid]) => sid === topId)) throw new Error(`node ${top.node.id} already has a counterpart`);
  const kids = new Map();
  for (const n of S.nodes) if (under.has(n.id) && n.id !== topId) { if (!kids.has(n.parent)) kids.set(n.parent, []); kids.get(n.parent).push(n); }
  const preorder = [];
  const walk = id => { preorder.push(id); for (const k of (kids.get(id) ?? []).sort((x, y) => x.order - y.order)) walk(k.id); };
  walk(topId);
  const createOf = new Map(out.plan.creates.map(c => [c.seed, c]));
  const creates = preorder.filter(id => createOf.has(id)).map(id => createOf.get(id));
  if (!creates.some(c => c.seed === topId)) {
    if (out.needs.length && !faults.some(x => x.source === topId)) throw new Error(`node ${top.node.id} cannot be generated until these objects are known: ${out.needs.join(', ')}`);
    if (!faults.some(x => x.source === topId)) throw new Error(`node ${top.node.id} is marked not to generate`);
    throw new Error(`node ${top.node.id} cannot be generated: ${faults.filter(x => x.source === topId).map(x => x.kind).join(', ')}`);
  }
  const intoAsset = pg.type === GID_FILE || /^0+$/.test(pg.guid);
  const mint = (parent, seed) => { const g = parseGid(parent); return gidOf(g.type === GID_FILE ? GID_FILE : g.type, g.guid, `${mintFileId(seed)}`, '0'); };
  const unityOf = new Map(), kind = new Map();
  const added = [], records = [];
  // Each node under the top gets exactly one outcome (Ax5, in the answer's own terms).
  const outcome = new Map();
  for (const c of creates) {
    const parentKind = c.parent.seed !== undefined ? kind.get(c.parent.seed) : null;
    // An implied member of a template instance is made by instantiating the template, not on its own.
    // Its place in the instance is named (`places`), so what is made under it can go there.
    if (c.implied && parentKind?.template) {
      kind.set(c.seed, parentKind); outcome.set(c.seed, 'implied');
      if (c.from) {
        const unity = mint(parentKind.entry.unity, `place:${parentKind.template}/${c.seed}`);
        parentKind.entry.places.push({ key: c.seed, source: c.from, unity });
        unityOf.set(c.seed, unity);
      }
      continue;
    }
    const parentUnity = c.parent.node !== undefined ? (c.parent.node === into ? into : undefined) : unityOf.get(c.parent.seed);
    // Any other create needs a place: one under an existing object other than `into` has none here
    // (Ax3: a fault, not a skip).
    if (parentUnity === undefined) { faults.push({ kind: 'unplaceable', source: c.seed, parent: c.parent.seed ?? c.parent.node }); outcome.set(c.seed, 'unplaceable'); continue; }
    const e = S.byId.get(c.seed);
    if (c.implied && parentKind?.copy) {
      const unity = mint(parentKind.parent, `copy:${parseGid(parentKind.copy).guid}/${c.seed}`);
      parentKind.entry.members.push({ key: c.seed, source: c.from, unity });
      records.push([c.seed, '', unity, '']);
      unityOf.set(c.seed, unity); kind.set(c.seed, parentKind); outcome.set(c.seed, 'copied');
      continue;
    }
    // A component set has no object of its own: its members go under its parent.
    if (e?.node.type === 'COMPONENT_SET') { unityOf.set(c.seed, parentUnity); kind.set(c.seed, {}); outcome.set(c.seed, 'flattened'); continue; }
    const name = e?.node.name ?? c.seed;
    // κ plans the create as a copy of `c.from`. Whether that is a prefab instance, a scene copy or
    // nothing Unity can instantiate is a fact of the target alone; the source plays no part.
    // An implied member whose parent is not a template instance is made like any other create.
    let proto = c.from ?? null;
    while (proto && parseGid(proto)?.type === GID_FILE && T.get(proto)?.parent != null && T.get(proto)?.from) proto = T.get(proto).from;
    const from = proto && (parseGid(proto)?.type !== GID_FILE || T.get(proto)?.parent == null) ? parseGid(proto) : null;
    if (proto && !from) faults.push({ kind: 'uninstantiable', source: c.seed, from: c.from });
    if (from && (from.type === GID_FILE || from.type === '2')) {
      const unity = mint(parentUnity, `instance:${from.guid}/${c.seed}`);
      const entry = { id: e?.node.id ?? c.seed, key: c.seed, name, unity, parent: parentUnity, planned: c.from };
      if (from.type === '2') { entry.copy = proto; entry.members = []; } else { entry.template = from.guid; entry.places = []; }
      added.push(entry);
      records.push([c.seed, '', unity, '']);
      unityOf.set(c.seed, unity);
      kind.set(c.seed, from.type === '2' ? { copy: proto, parent: parentUnity, entry } : { template: from.guid, entry });
      outcome.set(c.seed, 'made');
      continue;
    }
    const unity = mint(parentUnity, `plain:${parseGid(parentUnity).guid}/${c.seed}`);
    const components = ['type:224', ...c.parts.filter(p => p.startsWith('type:') && p !== 'type:224' && p !== 'type:1')];
    added.push({ id: e?.node.id ?? c.seed, key: c.seed, name, unity, parent: parentUnity, components, planned: c.from ?? null });
    const definition = c.seed === topId && intoAsset && e && isMasterType(e.node);
    records.push([definition ? e.node.component : c.seed, '', unity, '']);
    unityOf.set(c.seed, unity); kind.set(c.seed, {}); outcome.set(c.seed, 'made');
  }
  settle(S, R, out, preorder, outcome, 'add');
  const pairOf = new Map(out.plan.pairs.map(([sid, t]) => [sid, t]));
  const implied = preorder.filter(id => outcome.get(id) === 'implied');
  const paired = preorder.filter(id => outcome.get(id) === 'kept').map(id => [id, pairOf.get(id)]);
  return { added, records, faults, implied, paired, outcomes: Object.fromEntries(preorder.map(id => [id, outcome.get(id)])), planned: { S, R, T, out } };
}



// Ax5 in an answer's own terms: every node in `ids` that the lowering did not decide (`outcome`) is
// kept on its counterpart, excluded by a `none` row, blocked by a fault on it or an ancestor, or
// waiting for an object its own pair row or record names. A node with none of these is a broken
// invariant, and an error rather than a silent drop.
function settle(S, R, out, ids, outcome, command) {
  const pairOf = new Map(out.plan.pairs.map(([sid, t]) => [sid, t]));
  const byId = new Map(S.nodes.map(n => [n.id, n]));
  const up = id => { const xs = []; for (let x = id; x != null; x = byId.get(x)?.parent) xs.push(x); return xs; };
  const noneKeys = new Set(R.lowered.filter(l => l.k[2] === NONE && l.k[1] === '').map(l => l.k[0]));
  const blocking = new Set(out.faults.filter(f => BLOCKING.has(f.kind)).map(f => f.source));
  const needs = new Set(out.needs);
  const heldKeys = new Set([...R.lowered.filter(l => l.k[1] === '' && l.k[2][0] === '=' && needs.has(l.k[2].slice(1))).map(l => l.k[0]),
    ...R.records.filter(r => needs.has(r[2])).map(r => r[0])]);
  const spec = (x, keys) => byId.get(x)?.names.some(n => n.reach === 'spec' && keys.has(n.key));
  for (const id of ids) {
    if (outcome.has(id)) continue;
    if (pairOf.has(id)) outcome.set(id, 'kept');
    else if (up(id).some(x => spec(x, noneKeys))) outcome.set(id, 'excluded');
    else if (up(id).some(x => blocking.has(x))) outcome.set(id, 'blocked');
    else if (up(id).some(x => spec(x, heldKeys))) outcome.set(id, 'waiting');
    else throw new Error(`Ax5: ${id} has no outcome in ${command} (neither made, kept, excluded, blocked nor waiting)`);
  }
  return outcome;
}

// The objects an answer makes, as μ's frame lookups see them (each under its parent).
const registerMade = (ctx, added) => {
  for (const a of added) {
    if (!ctx.objectsOf.has(a.unity)) ctx.objectsOf.set(a.unity, []);
    ctx.objectsOf.get(a.unity).push(a.key);
    ctx.held[a.unity] = { parent: a.parent };
  }
};

// add: make what κ plans under `into`, then lower κ's puts on what it made with the one lowering
// sync uses, so its faults include every write it cannot land. `atOrigin` draws the top at (0, 0).
function generate(ctx, top, into, atOrigin = false) {
  const { added, records, faults, implied, paired, outcomes, planned } = addPlan(ctx, top, into);
  registerMade(ctx, added);
  const origin = e => { const c = new Map(cellsOf(e.node).map(x => [x.path, x.v])); c.set('transform.m02', 0); c.set('transform.m12', 0); return c; };
  const made = new Map();
  added.forEach((a, index) => {
    made.set(a.key, { unity: a.unity, index, ...(atOrigin && a.parent === into ? { cells: origin } : {}) });
    for (const x of [...(a.members ?? []), ...(a.places ?? [])]) made.set(x.key, { unity: x.unity, index: -1 });
  });
  const lowered = leavesOf(ctx, true, planned, made);
  const mine = f => made.has(f.source);
  return { added, records, faults: [...faults, ...lowered.unencodable.filter(mine)], implied, paired, outcomes, fresh: lowered.fresh, ledger: lowered.ledger };
}

const reverseZ = entries => {
  const byId = new Map(entries.map(e => [e.node.id, e]));
  const roots = [];
  const kids = new Map();
  for (const e of entries) {
    const p = e.parent && byId.get(e.parent.node.id);
    if (!p) { roots.push(e); continue; }
    if (!kids.has(p)) kids.set(p, []);
    kids.get(p).push(e);
  }
  const out = [];
  const walk = e => {
    out.push(e);
    const xs = kids.get(e) ?? [];
    for (let i = xs.length - 1; i >= 0; i--) walk(xs[i]);
  };
  for (let i = roots.length - 1; i >= 0; i--) walk(roots[i]);
  return out;
};

export function treeReconcile(ctx, d) {
  const { S, R, out } = planOf(ctx, null, true);
  const pairOf = new Map(out.plan.pairs.map(([sid, t, via]) => [sid, { t, via }]));
  const specOf = new Map(S.nodes.map(n => [n.id, new Set(n.names.filter(x => x.reach === 'spec').map(x => x.key))]));
  const rowOf = (sid, { t, via }) => {
    const mine = specOf.get(sid) ?? new Set();
    const rule = R.lowered.find(l => l.k[1] === '' && l.k[2] === `=${t}` && mine.has(l.k[0]))?.row;
    const record = R.records.find(r => r[2] === t && mine.has(r[0]));
    return (via === 'record' ? record ?? rule : rule ?? record) ?? null;
  };
  const namesOf = new Map(S.nodes.map(n => [n.id, n.names]));
  const excludedBy = sid => (namesOf.get(sid) ?? []).find(x => x.reach === 'spec' && R.lowered.some(l => l.k[0] === x.key && l.k[2] === 'none'))?.key ?? null;
  const skipOf = e => { for (let x = e; x; x = x.parent) { const k = excludedBy(S.idOf(x)); if (k) return k; } return null; };
  const shown = d.index.all.filter(e => !e.internal && (e.frame != null || isMasterType(e.node)));
  const projected = new Map(S.nodes.map(n => [n.id, n]));
  return reverseZ(shown).map(e => {
    const sid = S.idOf(e), p = pairOf.get(sid);
    const ab = e.node.absoluteBoundingBox;
    const root = d.index.byId.get(e.frame)?.node.absoluteBoundingBox;
    const wireNames = projected.get(sid)?.names ?? [];
    return {
      id: e.node.id, key: e.names[0].key, names: e.names.map((n, i) => ({ key: n.key, at: n.at, reach: wireNames[i]?.reach ?? 'gen' })), name: e.node.name, type: e.node.type,
      depth: e.depth, parent: e.parent?.node.id ?? null, unity: p?.t ?? null, pair: p ? rowOf(sid, p) : null,
      rect: ab ? [ab.x - (root?.x ?? 0), ab.y - (root?.y ?? 0), ab.width, ab.height] : [0, 0, e.node.size?.x ?? 0, e.node.size?.y ?? 0],
      visible: e.node.visible !== false, skip: skipOf(e), role: S.roles.get(sid) ?? null,
    };
  });
}


const HOLDER = 'GlobalObjectId_V1-2-00000000000000000000000000000000-0-0';

export function previewReconcile(ctx, d, top) {
  const w = top.node.size?.x ?? 0, h = top.node.size?.y ?? 0;
  const tree = new Map(treeReconcile(ctx, d).map(n => [n.id, n]));
  const t = tree.get(top.node.id);
  if (t?.unity) return { paired: t.unity, w, h, added: [], leaves: [] };
  if (t?.skip) return { skipped: true, w: 0, h: 0, added: [], leaves: [] };
  // preview is add's answer, drawn: the generated node at its own origin, and of the writes on the
  // objects add makes, those on plain objects' components (a template or copy draws its own content).
  const { added, faults, implied, paired, outcomes, fresh } = generate(ctx, top, HOLDER, true);
  const plain = new Set(added.flatMap((a, i) => (a.template || a.copy ? [] : [i])));
  return { w, h, added, faults, implied, paired, outcomes, leaves: fresh.filter(l => plain.has(l.index) && parseType(l.type) && !l.clear) };
}
