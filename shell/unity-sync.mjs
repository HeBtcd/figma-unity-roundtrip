// `sync` through κ (core/reconcile.mjs): apply ∘ μ ∘ κ ∘ (λ × ρ) for Figma → Unity.
// Every command that pairs runs here: sync, add, tree, fields' write targets, preview.
//
// λ  Figma entries → SourceIR. Node id = address key. Names keep the lattice order; a name is
//    specific ('spec') when it is the node's own key or a component key the node defines, else
//    generic ('gen'). Instance members derive (`from`) from their master's member; a master that
//    is not in a loaded document becomes a virtual node named by its component key.
//    Role-qualified keys carry SPEC I-K1 as data instead of a kernel branch:
//      - a type name T on a prefab-instance root is 'instance:T', on anything inside one 'member:T';
//      - a component key K matched generically (an instance's member) is 'of:K'.
//    Rule rows are lowered to κ rows on those keys: type rows reach 'instance:T' for placement and
//    content fields and 'member:T' for content fields only; a gid row on K becomes '=gid' on K and
//    './src:gid' on 'of:K' (the instance's own copy of that object).
// ρ  Unity → TargetIR. Prefab files reachable from rows, records and held objects are walked in
//    full (with nested-instance members and their `from` edges); scene objects come from held
//    facts, and scene prefab instances are expanded from their source prefab. Parts are components,
//    keyed 'type:<cls>[:<script>]' and 'src:<corresponding source gid>'. The graph is partial:
//    unknown objects become needs.
// μ  κ puts → the leaf wire format { pair, declared, at, value, box? }, values encoded by
//    valueAt (codecs, coordinate frames) in mu.mjs.
import { reconcile } from '../core/reconcile.mjs';
import { cellsOf, domainOf } from '../frontend/figma/figma.mjs';
import { isMasterType } from './model.mjs';
import { parseGid, gidOf, GID_FILE, parseType, objectOf, childrenOf, parentOf, membersOf } from '../backend/unity/unityfile.mjs';
import { fold, mintFileId } from '../backend/unity/ids.mjs';
import { isObject, defines, whole, memberOfDef, rowsAt } from './context.mjs';
import { valueAt, previewLeaves } from './mu.mjs';

const NONE = 'none';

// The whole rows that decide what a node is: at its first name that has any, `none` excludes it;
// at a component root, a row to an object makes it an instance of that object; type rows (other
// than the type:1 anchor) are its components. Within one name, the best-ranked table speaks.
const decide = (ctx, e) => {
  for (const n of e.names) {
    const object = r => n.at === 'component' && !n.key.includes('/') && isObject(ctx, r[2]);
    const rows = best(rowsAt(ctx, n.key).filter(r => whole(r) && (r[2] === NONE || object(r) || (parseType(r[2]) && r[2] !== 'type:1'))));
    const none = rows.find(r => r[2] === NONE);
    if (none) return { kind: NONE, key: n.key, rows: [none] };
    if (n.at === 'component' && !n.key.includes('/')) {
      const o = rows.find(r => isObject(ctx, r[2]));
      if (o) return { kind: 'object', key: n.key, rows: [o], unity: o[2] };
    }
    const types = rows.filter(r => parseType(r[2]) && r[2] !== 'type:1');
    if (types.length) return { kind: 'types', key: n.key, rows: types };
  }
  return { kind: 'types', key: null, rows: [] };
};
const best = rows => {
  if (rows.length < 2) return rows;
  const t = Math.min(...rows.map(r => r.table ?? -1));
  return rows.filter(r => (r.table ?? -1) === t);
};

// A node whose component is bound to a prefab file: an instance of that prefab (λ gives it role `instance`).
const prefabInstanceRoot = (ctx, e) => {
  const d = decide(ctx, e);
  if (d.kind !== 'object') return false;
  const g = parseGid(d.unity);
  return !!g && g.type === GID_FILE;
};

// The editor's components panel for a node.
export const componentsOf = decide;

const SELF = '@self';
const INTO = '@into';
const roleKey = (role, key) => (role ? `${role}:${key}` : key);

// ---- λ -------------------------------------------------------------------------------------

function sourceOf(ctx) {
  const entries = ctx.ws.sessions.flatMap(s => s.index.all.filter(e => !e.internal));
  const idOf = e => e.names[0].key;
  const byId = new Map(entries.map(e => [idOf(e), e]));
  const rootMemo = new Map();
  const instRoot = e => { if (!rootMemo.has(e)) rootMemo.set(e, prefabInstanceRoot(ctx, e)); return rootMemo.get(e); };
  const roleOf = e => { for (let p = e.parent; p; p = p.parent) if (instRoot(p)) return 'member'; return instRoot(e) ? 'instance' : null; };
  const scopeRoot = e => { for (let x = e; x; x = x.parent) if (x.node.component !== undefined && (isMasterType(x.node) || x.node.type === 'INSTANCE')) return x; return null; };
  const nameFor = (e, token) => e.names.find(n => n.at === 'component' && (n.token ?? n.key.split('/')[0]) === token) ?? null;
  const innerName = e => { const x = scopeRoot(e); return x ? nameFor(e, x.node.component) : null; };

  const virtual = new Map();
  const masterOf = (e, n) => {
    const token = n.token ?? n.key.split('/')[0];
    const def = ctx.ws.authoritative.get(token);
    const m = def && memberOfDef(def, n.key);
    if (m && m !== e && !m.internal && byId.has(idOf(m))) return idOf(m);
    const id = `master:${n.key}`;
    if (!virtual.has(id)) {
      const up = n.key.includes('/') && e.parent ? nameFor(e.parent, token) : null;
      virtual.set(id, { id, parent: null, order: virtual.size, names: [{ key: n.key, reach: 'spec' }], facts: {} });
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
    const role = roleOf(e);
    const names = e.names.map(x => {
      const spec = x.at === 'own' || x.at === 'only' || (x.at === 'component' && defines(ctx, e, x));
      const key = x.at === 'type' ? roleKey(role, x.key) : x.at === 'component' && !spec ? `of:${x.key}` : x.key;
      return { key, reach: spec ? 'spec' : 'gen' };
    });
    const facts = Object.fromEntries(cellsOf(e.node).map(c => [c.path, { set: c.v }]));
    facts[SELF] = { set: { $ref: idOf(e) } };
    const order = e.parent ? e.parent.children.indexOf(e) : (rootsSeen.set(e, rootsSeen.size), rootsSeen.get(e));
    nodes.push({ id: idOf(e), parent: e.parent ? idOf(e.parent) : null, order, from, names, facts });
  }
  const typeKeys = new Set(entries.flatMap(e => e.names.filter(x => x.at === 'type').map(x => x.key)));
  return { nodes: [...nodes, ...virtual.values()], byId, idOf, typeKeys };
}

// Unity rows → κ rows. Each κ row remembers the Unity row it came from (μ reports it as `declared`).
function rulesOf(ctx, typeKeys) {
  const tables = [];
  const lowered = [];
  const records = [];
  const emit = (r, k) => { (tables[r.table] ??= []).push(k); lowered.push({ k, row: r, table: r.table }); };
  for (const r of ctx.rows) {
    if (r.table === ctx.recordTable) { records.push(r); continue; }
    const [key, field, target, prop] = r;
    if (whole(r)) {
      if (target === NONE) emit(r, [key, '', 'none', '']);
      else if (isObject(ctx, target)) emit(r, [key, '', `=${target}`, '']);
      else if (parseType(target) && parseType(target).cls !== 1) emit(r, [key, '', `./${target}`, '']);
      continue;
    }
    const attr = field === '' ? SELF : field;
    const type = parseType(target);
    const at = type ? (type.cls === 1 ? '.' : `./${target}`) : `=${target}`;
    emit(r, [key, attr, at, prop]);
    if (!type) emit(r, [`of:${key}`, attr, `./src:${target}`, prop]);
    else emit(r, [`of:${key}`, attr, at, prop]);
    if (typeKeys.has(key)) {
      const d = domainOf(field);
      if (d === 'placement' || d === 'content') emit(r, [`instance:${key}`, attr, at, prop]);
      if (d === 'content') emit(r, [`member:${key}`, attr, at, prop]);
    }
  }
  for (let i = 0; i < tables.length; i++) tables[i] ??= [];
  return { tables, lowered, records };
}

// ---- ρ -------------------------------------------------------------------------------------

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
      for (const c of o.members?.m_Component ?? []) {
        const cid = `${c.component?.$ref ?? ''}`;
        const co = cid && objectOf(f, { ...g, object: cid }, ctx.sourceOf);
        if (!co) continue;
        const cg = emit({ ...g, object: cid });
        parts[typeKey(co.classId, co.members?.m_Script?.guid ?? null)] ??= cg;
        parts[`src:${srcOf(cid) ?? cg}`] = cg;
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
    // A prefab whose root is a PrefabInstance (a variant, or a file that is just a nested
    // instance): its roots are the source prefab's roots, seen as members of that instance.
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

  // A scene prefab instance: its members are the source prefab's objects, renamed into the scene.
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

// ---- κ, then μ --------------------------------------------------------------------------------

// λ × ρ → κ. `place` (add only) roots one source node under an existing target object. `trust`
// (add, tree: requests without an object round) takes scene objects named by rows to exist.
function planOf(ctx, place = null, trust = place != null) {
  const S = sourceOf(ctx);
  const R = rulesOf(ctx, S.typeKeys);
  if (place) {
    const node = S.nodes.find(n => n.id === place.node);
    S.nodes.push({ id: INTO, parent: null, order: S.nodes.length, names: [{ key: INTO, reach: 'spec' }], facts: {} });
    node.parent = INTO;
    node.order = 0;
    (R.tables[0] ??= []).push([INTO, '', `=${place.into}`, '']);
  }
  const specOwner = new Map();
  for (const n of S.nodes) for (const x of n.names) if (x.reach === 'spec' && !specOwner.has(x.key)) specOwner.set(x.key, n.id);
  // Ownership: record rows, plus `made` (the generated gids the editor reads from records files)
  // for every node a specific pair row binds to one of them.
  const made = new Set(ctx.req.made ?? []);
  const records = [
    ...R.records.map(r => [specOwner.get(r[0]), r[2]]),
    ...R.lowered.filter(l => l.k[1] === '' && l.k[2][0] === '=' && made.has(l.k[2].slice(1)) && specOwner.has(l.k[0]))
      .map(l => [specOwner.get(l.k[0]), l.k[2].slice(1)]),
  ].filter(([s]) => s);
  const seeds = new Set([
    ...ctx.rows.filter(r => !parseType(r[2]) && parseGid(r[2])).map(r => r[2]),
    ...(ctx.req.made ?? []), ...Object.keys(ctx.held),
  ]);
  const { nodes: T, loaded } = targetOf(ctx, seeds);
  if (place) T.set(place.into, T.get(place.into) ?? { id: place.into, parent: null, order: 0, from: null, parts: {} });
  if (trust) {
    // `add` and `tree` have no object round (the editor sends no objects): a scene object a row, record or
    // `made` names is taken to exist, with its structure unknown.
    for (const id of seeds) {
      const g = parseGid(id);
      if (g && g.type !== GID_FILE && !T.has(id) && !(id in ctx.held)) T.set(id, { id, parent: null, order: 0, from: null, parts: null });
    }
  }
  // A target that cannot exist is a fault, not a need: its prefab file was read and lacks it, or
  // the editor already answered that it does not exist. Rows and records naming one are dropped.
  // A component is a part of its object, not a node (κ's exists() reads parts the same way).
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

// κ's plan and the Unity writes (μ) it implies. `trust`: see planOf.
function leavesOf(ctx, trust = false) {
  const { S, R, T, out } = planOf(ctx, null, trust);

  const counterpart = new Map(out.plan.pairs.map(([s, t]) => [s, t]));
  const namesOf = new Map(S.nodes.map(n => [n.id, n.names]));
  const byKey = new Map();
  for (const l of R.lowered) { if (!byKey.has(l.k[0])) byKey.set(l.k[0], []); byKey.get(l.k[0]).push(l); }
  const resolve = (k, self) => (k[2] === '.' ? self : k[2].startsWith('./') ? T.get(self)?.parts?.[k[2].slice(2)] ?? null : k[2].slice(1));
  // The Unity row that won this slot: best rank among the node's rows that land on it.
  const declaredOf = (sid, attr, tattr, target) => {
    let best = null;
    (namesOf.get(sid) ?? []).forEach((name, i) => {
      for (const l of byKey.get(name.key) ?? []) {
        if (l.k[1] !== attr || l.k[3] !== tattr || resolve(l.k, counterpart.get(sid)) !== target) continue;
        if (!best || i < best.i || (i === best.i && l.table < best.table)) best = { i, table: l.table, row: l.row };
      }
    });
    return best?.row ?? null;
  };

  const leaves = [];
  const facts = {};
  // sync never creates: a write aimed at a planned create waits for `add`, and says so.
  const waiting = new Set();
  for (const p of out.plan.puts) {
    const target = p.target.node;
    if (target === undefined) { waiting.add(p.target.seed); continue; }
    const [sid, attr] = p.by[0];
    const e = S.byId.get(sid);
    const declared = e && declaredOf(sid, attr, p.attr, target);
    if (!declared) continue;
    const leaf = { pair: [declared[0], declared[1], target, declared[3]], declared, at: sid };
    if (attr === SELF) { if (!counterpart.has(sid)) continue; leaf.value = { $ref: counterpart.get(sid) }; }
    else Object.assign(leaf, valueAt(ctx, e, attr, target));
    if (leaf.value === undefined) continue;
    leaves.push(leaf);
    facts[sid] ??= Object.fromEntries(cellsOf(e.node).map(x => [x.path, x.v]));
  }
  return { S, out, leaves, facts, waiting };
}

export function syncReconcile(ctx) {
  const { out, leaves, facts, waiting } = leavesOf(ctx);
  return {
    leaves, facts,
    needs: [...new Set([...ctx.unseen, ...out.needs, ...leaves.map(l => l.pair[2])])],
    faults: [...(ctx.faults ?? []), ...out.faults, ...[...waiting].sort().map(source => ({ kind: 'awaits-create', source }))],
    pairs: out.plan.pairs,
  };
}

// The rows that map one node's fields, each with the target and value sync writes for it when κ
// resolves one (else the row as declared). Per slot (field, target, property), the best-ranked
// row: name position, then table (Ax7).
export function fieldLeavesOf(ctx, e) {
  const sid = e.names[0].key;
  const mine = leavesOf(ctx, true).leaves.filter(l => l.at === sid);
  const best = new Map();
  e.names.forEach((n, i) => {
    for (const r of ctx.rows) {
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

// `add` through κ: the plan's creates under `top`, in the editor's `added` wire format.
//   - a create copied from a prefab root is a template instance; from a scene object, a copy
//     whose implied members are listed; anything else is a plain object carrying its parts;
//   - implied creates under a template come with it; a COMPONENT_SET is not an object (λ keeps it
//     as a node for pairing; its children are placed under its parent).
// Object ids are minted from the same seeds as the legacy generator.
export function addReconcile(ctx, top, into) {
  const { added, records, faults } = addPlan(ctx, top, into);
  return { added, records, faults };
}

function addPlan(ctx, top, into) {
  const pg = parseGid(into ?? '');
  if (!pg || !(pg.type === '2' || pg.type === GID_FILE)) throw new Error(`generation needs a parent object, got ${into}`);
  const topId = top.names[0].key;
  if (top.internal) throw new Error(`node ${top.node.id} is internal to its document and is not generated`);
  const { S, T, out } = planOf(ctx, { node: topId, into });
  const under = new Set([topId]);
  for (let grew = true; grew;) { grew = false; for (const n of S.nodes) if (!under.has(n.id) && under.has(n.parent)) { under.add(n.id); grew = true; } }
  // Faults inside the subtree, and on the masters its instances copy (a master that cannot pair
  // is why an instance is generated as a plain object).
  const masters = new Set(S.nodes.filter(n => under.has(n.id) && n.from).map(n => n.from));
  const faults = out.faults.filter(x => under.has(x.source) || masters.has(x.source));
  if (out.plan.pairs.some(([sid]) => sid === topId)) throw new Error(`node ${top.node.id} already has a counterpart`);
  // Parents before children, siblings in source order: the editor builds objects in list order.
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
  const sNode = new Map(S.nodes.map(n => [n.id, n]));
  const intoAsset = pg.type === GID_FILE || /^0+$/.test(pg.guid);
  const mint = (parent, seed) => { const g = parseGid(parent); return gidOf(g.type === GID_FILE ? GID_FILE : g.type, g.guid, `${mintFileId(seed)}`, '0'); };
  const unityOf = new Map(), kind = new Map();
  const added = [], records = [];
  for (const c of creates) {
    // Only the new tree: a create under an object that already exists is sync's work, not add's.
    const parentUnity = c.parent.node !== undefined ? (c.parent.node === into ? into : undefined) : unityOf.get(c.parent.seed);
    if (parentUnity === undefined) continue;
    const parentKind = c.parent.seed !== undefined ? kind.get(c.parent.seed) : null;
    const e = S.byId.get(c.seed);
    if (c.implied && parentKind?.template) { kind.set(c.seed, parentKind); continue; }
    if (c.implied && parentKind?.copy) {
      const unity = mint(parentKind.parent, `copy:${parseGid(parentKind.copy).guid}/${c.seed}`);
      parentKind.entry.members.push({ key: c.seed, source: c.from, unity });
      records.push([c.seed, '', unity, '']);
      unityOf.set(c.seed, unity); kind.set(c.seed, parentKind);
      continue;
    }
    if (e?.node.type === 'COMPONENT_SET') { unityOf.set(c.seed, parentUnity); kind.set(c.seed, {}); continue; }
    const name = e?.node.name ?? c.seed;
    // An instance's master may be bound to a prefab root, or to an instance of one inside another
    // prefab: follow the copy edges back to the root it was copied from.
    // Only an instance root (its master is a component, not a member of one) is instantiated.
    // A scene object is copied as it is.
    const sn = sNode.get(c.seed), master = sn?.from ? sNode.get(sn.from) : null;
    let proto = c.from && !c.implied && master && master.parent === null ? c.from : null;
    while (proto && parseGid(proto)?.type === GID_FILE && T.get(proto)?.parent != null && T.get(proto)?.from) proto = T.get(proto).from;
    const from = proto && (parseGid(proto)?.type !== GID_FILE || T.get(proto)?.parent == null) ? parseGid(proto) : null;
    if (from && (from.type === GID_FILE || from.type === '2')) {
      const unity = mint(parentUnity, `instance:${from.guid}/${c.seed}`);
      const entry = { id: e?.node.id ?? c.seed, key: c.seed, name, unity, parent: parentUnity };
      if (from.type === '2') { entry.copy = proto; entry.members = []; } else entry.template = from.guid;
      added.push(entry);
      records.push([c.seed, '', unity, '']);
      unityOf.set(c.seed, unity);
      kind.set(c.seed, from.type === '2' ? { copy: proto, parent: parentUnity, entry } : { template: from.guid });
      continue;
    }
    const unity = mint(parentUnity, `plain:${parseGid(parentUnity).guid}/${c.seed}`);
    const components = ['type:224', ...c.parts.filter(p => p.startsWith('type:') && p !== 'type:224' && p !== 'type:1')];
    added.push({ id: e?.node.id ?? c.seed, key: c.seed, name, unity, parent: parentUnity, components });
    const definition = c.seed === topId && intoAsset && e && isMasterType(e.node);
    records.push([definition ? e.node.component : c.seed, '', unity, '']);
    unityOf.set(c.seed, unity); kind.set(c.seed, {});
  }
  // Legacy lists copy members before the copy's own record; order carries no meaning.
  return { added, records, faults, puts: out.plan.puts };
}

// ---- tree: the editor's node list, paired as κ pairs them ---------------------------------------

// The pair row behind a node's counterpart (a rule row, else its record), or null when derived.
// The editor removes this row to unpair.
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
  return d.index.all.filter(e => !e.internal && (e.frame != null || isMasterType(e.node))).map(e => {
    const sid = S.idOf(e), p = pairOf.get(sid);
    const ab = e.node.absoluteBoundingBox;
    const root = d.index.byId.get(e.frame)?.node.absoluteBoundingBox;
    return {
      id: e.node.id, key: e.names[0].key, names: e.names.map(n => ({ key: n.key, at: n.at })), name: e.node.name, type: e.node.type,
      depth: e.depth, parent: e.parent?.node.id ?? null, unity: p?.t ?? null, pair: p ? rowOf(sid, p) : null,
      rect: ab ? [ab.x - (root?.x ?? 0), ab.y - (root?.y ?? 0), ab.width, ab.height] : [0, 0, e.node.size?.x ?? 0, e.node.size?.y ?? 0],
      visible: e.node.visible !== false, skip: skipOf(e),
    };
  });
}

// ---- preview: what Generate would build, for the editor's preview pane ---------------------------

const HOLDER = 'GlobalObjectId_V1-2-00000000000000000000000000000000-0-0';

// A paired node shows its counterpart; an excluded one is skipped. Otherwise add's plan, with the
// type-addressed writes κ plans on each new plain object (one row per slot, Ax7) in μ's values.
export function previewReconcile(ctx, d, top) {
  const w = top.node.size?.x ?? 0, h = top.node.size?.y ?? 0;
  const tree = new Map(treeReconcile(ctx, d).map(n => [n.id, n]));
  const t = tree.get(top.node.id);
  if (t?.unity) return { paired: t.unity, w, h, added: [], leaves: [] };
  if (t?.skip) return { skipped: true, w: 0, h: 0, added: [], leaves: [] };
  const { added, puts } = addPlan(ctx, top, HOLDER);
  const rowsOf = a => puts.filter(p => p.target.seed === a.key && p.by[0][0] === a.key)
    .map(p => ({ field: p.by[0][1], type: p.target.part ?? 'type:1', property: p.attr }));
  return { w, h, added, leaves: previewLeaves(ctx, d, added, HOLDER, rowsOf) };
}
