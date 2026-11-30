import fs from 'node:fs';
import { workspace, projectView, framesOf, isMasterType } from './model.mjs';
import { cellsOf, kindOf, domainOf } from './figma.mjs';
import { valueOf } from './value.mjs';
import { FAMILIES, DEFAULT_FAMILY, targetText, parseGid, gidOf, GID_FILE, GID_REF, parseType, fileModel, objectOf, goOf, membersOf, parentOf, componentOn, childrenOf } from './unityfile.mjs';
import { fold, mintFileId } from './compiler/ids.mjs';
import { parseRows, tablesOf } from './rows.mjs';

// Rows are parsed once at the boundary (core/rows.mjs): a row the Unity backend cannot address
// becomes a fault and never reaches a write.
// Records ([key, '', gid, ''], request `records`) are ownership facts, not rules: they rank below
// every rule table, so an explicit row always outranks a record (owner decision; SPEC I-E12).
const rowsOf = (pairs, records) => {
  const tables = tablesOf(pairs);
  const { rows, faults } = parseRows([...tables, Array.isArray(records) ? records : []], FAMILIES, DEFAULT_FAMILY);
  const out = [];
  for (const r of rows) {
    if (r.table === tables.length && (r.field !== '' || r.property !== '' || r.target.family !== 'unity')) {
      faults.push({ kind: 'bad-record', row: r.raw, reason: 'a record is [key, "", gid, ""]' });
      continue;
    }
    out.push(Object.assign([r.key, r.field, targetText(r.target), r.property], { table: r.table }));
  }
  return { rows: out, faults };
};

const upper = rows => {
  if (rows.length < 2) return rows;
  const t = Math.min(...rows.map(r => r.table ?? -1));
  return rows.filter(r => (r.table ?? -1) === t);
};

export const contextOf = (req, opts = {}) => {
  const { rows, faults } = rowsOf(req.pairs, req.records);
  const ws = workspace({ work: req.work, docs: req.docs ?? [], fresh: req.refresh === true, adapter: opts?.adapter ?? null });
  let view = projectView(req.project, req.work, req.packages, req.refresh === true);
  const byKey = new Map();
  for (const r of rows) {
    if (!byKey.has(r[0])) byKey.set(r[0], []);
    byKey.get(r[0]).push(r);
  }
  const files = new Map();
  const unityFile = guid => {
    if (files.has(guid)) return files.get(guid);
    let abs = view.fileOf(guid);
    if (!abs) { view = projectView(req.project, req.work, req.packages, true); abs = view.fileOf(guid); }
    const f = abs && fs.existsSync(abs) ? { abs, rel: view.pathOf(guid), model: fileModel(fs.readFileSync(abs, 'utf8')) } : null;
    files.set(guid, f);
    return f;
  };
  const objectsOf = new Map();
  for (const r of rows)
    if (r[1] === '' && r[3] === '' && isObject({ view: () => view }, r[2])) {
      if (!objectsOf.has(r[2])) objectsOf.set(r[2], []);
      objectsOf.get(r[2]).push(r[0]);
    }
  return {
    req, ws, rows, faults, byKey, unityFile, view: () => view, sourceOf: guid => view.prefabs.get(guid),
    held: req.objects ?? {}, unseen: new Set(), generated: new Set(req.made ?? []), memo: new Map(), objectsOf, made: new Map(),
  };
};

const whole = r => r[1] === '' && r[3] === '';

const isObject = (ctx, u) => {
  const g = parseGid(u);
  if (!g) return false;
  if (g.type === '2') return true;
  return g.type === GID_FILE && `${ctx.view().pathOf(g.guid) ?? ''}`.endsWith('.prefab');
};

const rowsAt = (ctx, key) => [...(ctx.made.has(key) ? [[key, '', ctx.made.get(key), '']] : []), ...(ctx.byKey.get(key) ?? [])];

const tokenOf = key => key.split('/')[0];

export const memberOfDef = (def, key) => {
  if (!key.includes('/')) return def;
  const want = `${def.node.address.split(';')[0]};${key.split('/').slice(1).join('/')}`;
  return (def.scope?.all ?? []).find(x => x.node.address === want) ?? null;
};

const scopeRoot = (e, token) => {
  let x = e;
  while (x) { if (x.names.some(n => n.key === token)) return x; x = x.parent; }
  return e;
};

const defines = (ctx, e, n) => {
  if (n.at === 'own' || n.at === 'only') return true;
  if (n.at !== 'component') return false;
  const def = ctx.ws.authoritative.get(n.token ?? tokenOf(n.key));
  return !!def && memberOfDef(def, n.key) === e;
};

const pathOf = (root, e) => {
  const steps = [];
  let x = e;
  while (x && x !== root) {
    const sibs = x.parent?.children ?? [];
    const same = sibs.filter(s => s.node?.name === x.node?.name);
    steps.unshift({ name: x.node?.name, ord: Math.max(0, same.indexOf(x)) });
    x = x.parent;
  }
  return x === root ? steps : null;
};

const structuralIn = (ctx, rootUnity, path) => {
  if (!path?.length) return null;
  const g0 = parseGid(rootUnity);
  if (!g0 || g0.type !== GID_FILE) return null;
  const f = ctx.unityFile(g0.guid)?.model;
  if (!f) return null;
  const emit = g => (g.prefab && g.prefab !== '0'
    ? gidOf(GID_FILE, g0.guid, `${fold([g.prefab, g.object])}`, '0')
    : gidOf(g0.type, g0.guid, `${g.object}`, '0'));
  let cur = { ...g0 };
  let strict = true;
  for (const step of path) {
    if (step.name == null) { strict = false; break; }
    const kids = (childrenOf(f, cur, ctx.sourceOf) ?? []).filter(k => k.name === step.name);
    const pick = kids[step.ord] ?? null;
    if (!pick) { strict = false; break; }
    cur = pick.g;
  }
  if (strict) return emit(cur);
  const rootGo = goOf(f, g0, ctx.sourceOf);
  if (!rootGo || rootGo.prefab === '0') return null;
  const last = path[path.length - 1];
  if (last.name == null) return null;
  const found = [];
  const visit = (g, d) => {
    if (d > 12 || found.length > 64) return;
    for (const k of childrenOf(f, g, ctx.sourceOf) ?? []) {
      if (k.name === last.name) found.push(k);
      visit(k.g, d + 1);
    }
  };
  visit(rootGo, 0);
  const pick = found.length === 1 && last.ord === 0 ? found[0] : null;
  return pick ? emit(pick.g) : null;
};

// Recursion follows master-member and scope-root edges. It stops only on a cycle (a node already
// on the active path), never at a depth. An answer computed while a cycle was cut short depends on
// where the query started, so it is not memoized (finding #1).
export const corr = (ctx, e) => {
  if (ctx.memo.has(e)) return ctx.memo.get(e);
  const active = (ctx.active ??= new Set());
  if (active.has(e)) { ctx.cut = (ctx.cut ?? 0) + 1; return null; }
  active.add(e);
  const cutBefore = ctx.cut ?? 0;
  try { return corrOf(ctx, e, cutBefore); } finally { active.delete(e); }
};
const corrOf = (ctx, e, cutBefore) => {
  let out = null;
  for (const n of e.names) {
    if (!defines(ctx, e, n)) continue;
    const r = rowsAt(ctx, n.key).find(r => whole(r) && isObject(ctx, r[2]));
    if (r) { out = { unity: r[2], pair: r }; break; }
  }
  if (!out)
    for (const n of e.names) {
      if (n.at !== 'component' || !n.key.includes('/')) continue;
      const token = n.token ?? tokenOf(n.key);
      const b = scopeRoot(e, token);
      if (!b || b === e) continue;
      const def = ctx.ws.authoritative.get(token);
      const m = def && memberOfDef(def, n.key);
      const memberUnity = m && m !== e
        ? corr(ctx, m)?.unity ?? null
        : !m ? rowsAt(ctx, n.key).find(r => whole(r) && isObject(ctx, r[2]))?.[2] ?? null : null;
      if (!memberUnity) continue;
      const cb = corr(ctx, b);
      const hit = cb ? correspond(ctx, memberUnity, cb.unity) : null;
      if (hit) { out = { unity: hit, pair: null }; break; }
    }
  if (!out)
    for (const n of e.names) {
      if (n.at !== 'component') continue;
      const token = n.token ?? tokenOf(n.key);
      const root = scopeRoot(e, token);
      if (!root || root === e) continue;
      const cr = corr(ctx, root);
      if (!cr) continue;
      const hit = structuralIn(ctx, cr.unity, pathOf(root, e));
      if (hit) { out = { unity: hit, pair: null }; break; }
    }
  if ((ctx.cut ?? 0) === cutBefore) ctx.memo.set(e, out);
  return out;
};

// Nested prefab sources are followed until a file repeats on the path (a corrupt cycle).
const memberIn = (ctx, guid, anchor, want, wantFid, seen = new Set()) => {
  const f = seen.has(guid) ? null : ctx.unityFile(guid)?.model;
  if (!f) return null;
  for (const [id, b] of f.blocks) {
    if (b.cls !== 1001 || b.stripped) continue;
    const src = membersOf(f, id)?.members?.m_SourcePrefab?.guid;
    const member = `${BigInt.asUintN(64, BigInt(anchor) ^ BigInt(id)) & 0x7fffffffffffffffn}`;
    if (!src || !ctx.sourceOf(src)?.objects?.has(member)) continue;
    if (src === want) return fold([id, wantFid]);
    const inner = memberIn(ctx, src, member, want, wantFid, new Set([...seen, guid]));
    if (inner != null) return fold([id, inner]);
  }
  return null;
};

const correspond = (ctx, member, anchor) => {
  const g = parseGid(member), og = parseGid(anchor);
  if (!g || !og || g.type === '2') return null;
  if (og.type === GID_FILE && og.prefab === '0') {
    const fid = memberIn(ctx, og.guid, og.object, g.guid, g.object);
    return fid != null ? gidOf(GID_FILE, og.guid, fid, '0') : null;
  }
  if (og.type !== '2' || og.prefab === '0') return null;
  const inst = ctx.unityFile(og.guid)?.model;
  const src = (inst && objectOf(inst, { type: '2', guid: og.guid, object: og.prefab, prefab: '0' }, ctx.sourceOf)
    ?.members?.m_SourcePrefab?.guid) ?? ctx.held[anchor]?.source;
  if (src == null && !ctx.held[anchor]) ctx.unseen.add(anchor);
  return src === g.guid ? gidOf('2', og.guid, g.object, og.prefab) : null;
};

const typeOfTarget = (ctx, u) => {
  const t = parseType(u);
  if (t) return t;
  const g = parseGid(u);
  const f = g && ctx.unityFile(g.guid)?.model;
  const o = f && objectOf(f, g, ctx.sourceOf);
  if (!o) { if (g) ctx.unseen.add(u); return null; }
  return { cls: o.classId, script: o.classId === 114 ? o.members?.m_Script?.guid ?? null : null };
};

const typeOn = (ctx, anchor, t) => {
  if (t.cls === 1) return anchor;
  const og = parseGid(anchor);
  if (!og) return null;
  const held = ctx.held[anchor];
  if (held?.comps) {
    const c = held.comps.find(c => c.cls === t.cls && (t.cls !== 114 || (c.script ?? null) === t.script));
    return c ? gidOf(og.type, og.guid, c.object, og.prefab ?? '0') : null;
  }
  const f = ctx.unityFile(og.guid)?.model;
  if (!f) { ctx.unseen.add(anchor); return null; }
  const hit = componentOn(f, og, t, ctx.sourceOf);
  if (!hit) { if (!objectOf(f, og, ctx.sourceOf)) ctx.unseen.add(anchor); return null; }
  if (og.type === GID_FILE && hit.prefab && hit.prefab !== '0')
    return gidOf(GID_FILE, og.guid, `${fold([hit.prefab, hit.object])}`, '0');
  return gidOf(og.type, og.guid, hit.object, hit.prefab ?? '0');
};

export const refOf = (ctx, key) => {
  for (const r of rowsAt(ctx, key ?? '')) {
    if (!whole(r)) continue;
    const g = parseGid(r[2]);
    if (!g || g.type === '2') continue;
    return { $ref: g.object, guid: g.guid, type: GID_REF };
  }
  return undefined;
};

const frameOf = (ctx, e, target, step = () => null, w = null) => {
  const g = parseGid(target);
  const held = ctx.held[target];
  const f = !held && g ? ctx.unityFile(g.guid) : null;
  const p = !held && f ? parentOf(f.model, g, ctx.sourceOf) : null;
  const parent = held ? held.parent : p ? gidOf(g.type, g.guid, p.object, p.prefab) : null;
  const keys = new Set(parent ? ctx.objectsOf.get(parent) ?? [] : []);
  if (!keys.size) return { x: null, w };
  let x = e.parent;
  while (x && !x.names.some(n => keys.has(n.key))) { w = step(x.node.transform, w); x = x.parent; }
  return { x, w };
};

const composed = (ctx, e, target, cells) => {
  const K = ['m00', 'm01', 'm02', 'm10', 'm11', 'm12'];
  const I = { m00: 1, m01: 0, m02: 0, m10: 0, m11: 1, m12: 0 };
  const of = t => Object.fromEntries(K.map(k => [k, typeof t?.[k] === 'number' ? t[k] : I[k]]));
  const mul = (A, B) => ({
    m00: A.m00 * B.m00 + A.m01 * B.m10, m01: A.m00 * B.m01 + A.m01 * B.m11, m02: A.m00 * B.m02 + A.m01 * B.m12 + A.m02,
    m10: A.m10 * B.m00 + A.m11 * B.m10, m11: A.m10 * B.m01 + A.m11 * B.m11, m12: A.m10 * B.m02 + A.m11 * B.m12 + A.m12,
  });
  const out = new Map(cells);
  const { x, w } = frameOf(ctx, e, target, (t, w) => mul(of(t), w), I);
  if (x && w !== I) {
    const t = mul(w, of(Object.fromEntries(K.map(k => [k, out.get(`transform.${k}`)]))));
    for (const k of K) out.set(`transform.${k}`, t[k]);
  }
  if (!e.parent) { out.set('transform.m02', 0); out.set('transform.m12', 0); }
  return out;
};

const prefabInstanceRoot = (ctx, e) => {
  const d = decide(ctx, e);
  if (d.kind !== 'object') return false;
  const g = parseGid(d.unity);
  return !!g && g.type === GID_FILE;
};

const inGeneratedPrefabInstance = (ctx, e) => {
  for (let p = e.parent; p; p = p.parent) {
    if (!prefabInstanceRoot(ctx, p)) continue;
    const cp = corr(ctx, p);
    if (cp && inGenerated(ctx, cp.unity)) return true;
  }
  return false;
};

const typeRuleAllowed = (ctx, e, unity, field) => {
  const d = domainOf(field);
  if (inGenerated(ctx, unity))
    return !prefabInstanceRoot(ctx, e) || d === 'placement' || d === 'content';
  return d === 'content' && inGeneratedPrefabInstance(ctx, e);
};

export const landings = (ctx, e) => {
  const at = [];
  for (const n of e.names) {
    const fields = new Set();
    for (const r of rowsAt(ctx, n.key)) {
      if (whole(r)) continue;
      if (!fields.has(r[1])) { fields.add(r[1]); at.push([r[1], n]); }
    }
  }
  const c = corr(ctx, e);
  const cells = new Map(cellsOf(e.node).map(x => [x.path, x.v]));
  const out = [];
  for (const [field, n] of at)
    for (const r of upper(rowsAt(ctx, n.key).filter(r => r[1] === field && !whole(r)))) {
      const row = { pair: r, declared: r, at: e.names[0].key };
      let target = null;
      if (!parseType(r[2]) && defines(ctx, e, n)) target = r[2];
      else {
        if (!parseType(r[2]) && n.at === 'component' && n.key.includes('/')) {
          const b = scopeRoot(e, n.token ?? tokenOf(n.key));
          const cb = b && b !== e ? corr(ctx, b) : null;
          if (cb) target = correspond(ctx, r[2], cb.unity);
        }
        if (!target && c && (n.at !== 'type' || typeRuleAllowed(ctx, e, c.unity, field))) {
          const t = typeOfTarget(ctx, r[2]);
          target = t ? typeOn(ctx, c.unity, t) : null;
        }
      }
      if (target) row.pair = [r[0], r[1], target, r[3]];
      if (target && field === '') { if (c) row.value = { $ref: c.unity }; }
      else if (target && cells.has(field)) {
        const own = field.startsWith('transform.') ? composed(ctx, e, target, cells) : cells;
        const v = valueOf(kindOf(field), own.get(field), {
          cells: own, asset: refOf(ctx, e.node.component), component: e.node.component,
          font: k => refOf(ctx, k), image: hash => refOf(ctx, `image:${hash}`),
        });
        if (v.missing === undefined) row.value = v.v;
        const box = /^(transform|size)\./.test(field) ? frameOf(ctx, e, target).x?.node.size : null;
        if (box) row.box = [box.x, box.y];
      }
      out.push(row);
    }
  return out;
};

const live = ctx => ctx.ws.sessions.flatMap(s => s.index.all.filter(e => !e.internal && !skipOf(ctx, e)));

export const inGenerated = (ctx, u) => ctx.generated.has(u);

export const sync = ctx => {
  const leaves = [];
  const facts = {};
  for (const e of live(ctx)) {
    const ls = landings(ctx, e).filter(l => l.value !== undefined);
    if (!ls.length) continue;
    leaves.push(...ls);
    facts[e.names[0].key] = Object.fromEntries(cellsOf(e.node).map(x => [x.path, x.v]));
  }
  return { leaves, facts, needs: [...new Set([...ctx.unseen, ...leaves.map(l => l.pair[2])])], faults: ctx.faults ?? [] };
};

export const tree = (ctx, d) => d.index.all.filter(e => !e.internal && (e.frame != null || isMasterType(e.node))).map(e => {
  const c = corr(ctx, e);
  const ab = e.node.absoluteBoundingBox;
  const root = d.index.byId.get(e.frame)?.node.absoluteBoundingBox;
  return {
    id: e.node.id, key: e.names[0].key, names: e.names.map(n => ({ key: n.key, at: n.at })), name: e.node.name, type: e.node.type,
    depth: e.depth, parent: e.parent?.node.id ?? null, unity: c?.unity ?? null, pair: c?.pair ?? null,
    rect: ab ? [ab.x - (root?.x ?? 0), ab.y - (root?.y ?? 0), ab.width, ab.height] : [0, 0, e.node.size?.x ?? 0, e.node.size?.y ?? 0],
    visible: e.node.visible !== false, skip: skipOf(ctx, e),
  };
});

const refsOf = (ctx, e, c, cells) => {
  const keys = [];
  if (c.path === 'componentId' && e.node.component) keys.push(e.node.component);
  const ask = k => { keys.push(k); return undefined; };
  valueOf(kindOf(c.path), c.v, { cells, component: e.node.component, font: ask, image: hash => ask(`image:${hash}`) });
  return [...new Set(keys)].map(key => ({ key, rows: rowsAt(ctx, key).filter(whole) }));
};

export const fields = (ctx, e) => {
  const ls = landings(ctx, e);
  const all = cellsOf(e.node);
  const cells = new Map(all.map(x => [x.path, x.v]));
  return all.map(c => ({
    path: c.path, value: c.v, kind: kindOf(c.path),
    pairs: ls.filter(l => l.declared[1] === c.path).map(l => ({ key: l.declared[0], unity: l.pair[2], property: l.declared[3], value: l.value, declared: l.declared })),
    refs: refsOf(ctx, e, c, cells),
  }));
};

export const NONE = 'none';
export const decide = (ctx, e) => {
  for (const n of e.names) {
    const object = r => n.at === 'component' && !n.key.includes('/') && isObject(ctx, r[2]);
    const rows = upper(rowsAt(ctx, n.key).filter(r => whole(r) && (r[2] === NONE || object(r) || (parseType(r[2]) && r[2] !== 'type:1'))));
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

export const skipOf = (ctx, e) => {
  for (let x = e; x; x = x.parent) { const d = decide(ctx, x); if (d.kind === NONE) return d.key; }
  return null;
};

export const componentsAt = (ctx, e) => decide(ctx, e);

const componentsOf = (ctx, e) => [...new Set(['type:224', ...decide(ctx, e).rows.map(r => r[2])])];

export const generate = (ctx, d, top, into) => {
  const pg = parseGid(into ?? '');
  if (!pg || !(pg.type === '2' || pg.type === GID_FILE)) throw new Error(`generation needs a parent object, got ${into}`);
  if (corr(ctx, top)) throw new Error(`node ${top.node.id} already has a counterpart`);
  if (skipOf(ctx, top)) throw new Error(`node ${top.node.id} is marked not to generate`);
  const intoAsset = pg.type === GID_FILE || /^0+$/.test(pg.guid);
  const added = [], records = [];
  const place = (e, parent, seed) => {
    const g = parseGid(parent);
    const fid = `${mintFileId(seed)}`;
    return g.type === GID_FILE ? gidOf(GID_FILE, g.guid, fid, '0') : gidOf(g.type, g.guid, fid, '0');
  };
  const visit = (e, parent) => {
    if (e.node.type === 'COMPONENT_SET') { for (const c of e.children) visit(c, parent); return; }
    ctx.memo.clear();
    if (corr(ctx, e)) return;
    const d = decide(ctx, e);
    if (d.kind === NONE) return;
    const own = e.names[0].key;
    const definition = isMasterType(e.node) && e === top && intoAsset;
    if (d.kind === 'object' && !definition) {
      const proto = d.unity;
      const pgid = parseGid(proto);
      const unity = place(e, parent, `instance:${pgid.guid}/${own}`);
      const entry = { id: e.node.id, key: own, name: e.node.name ?? own, unity, parent };
      if (pgid.type === '2') {
        entry.copy = proto;
        entry.members = [];
        const walk = x => {
          for (const c of x.children) {
            const n = c.names.find(n => n.at === 'component' && n.key.includes('/') && tokenOf(n.key) === (e.node.component ?? ''));
            const def = n && ctx.ws.authoritative.get(tokenOf(n.key));
            const m = def && memberOfDef(def, n.key);
            const cm = m && corr(ctx, m);
            if (cm) {
              const unity = place(c, parent, `copy:${pgid.guid}/${c.names[0].key}`);
              entry.members.push({ key: c.names[0].key, source: cm.unity, unity });
              records.push([c.names[0].key, '', unity, '']);
            }
            walk(c);
          }
        };
        walk(e);
      } else entry.template = pgid.guid;
      added.push(entry);
      ctx.made.set(own, unity);
      records.push([own, '', unity, '']);
      return;
    }
    const unity = place(e, parent, `plain:${parseGid(parent).guid}/${own}`);
    added.push({ id: e.node.id, key: own, name: e.node.name ?? own, unity, parent, components: componentsOf(ctx, e) });
    const key = definition ? e.node.component : own;
    ctx.made.set(key, unity);
    records.push([key, '', unity, '']);
    for (const c of e.children) visit(c, unity);
  };
  visit(top, into);
  return { added, records };
};

export const preview = (ctx, d, top) => {
  const c = corr(ctx, top);
  const w = top.node.size?.x ?? 0, h = top.node.size?.y ?? 0;
  if (c) return { paired: c.unity, w, h, added: [], leaves: [] };
  if (skipOf(ctx, top)) return { skipped: true, w: 0, h: 0, added: [], leaves: [] };
  const into = 'GlobalObjectId_V1-2-00000000000000000000000000000000-0-0';
  const { added } = generate(ctx, d, top, into);
  for (const a of added) {
    ctx.generated.add(a.unity);
    if (!ctx.objectsOf.has(a.unity)) ctx.objectsOf.set(a.unity, []);
    ctx.objectsOf.get(a.unity).push(a.key);
    ctx.held[a.unity] = { parent: a.parent };
  }
  const leaves = [];
  for (let i = 0; i < added.length; i++) {
    const a = added[i];
    if (a.template || a.copy) continue;
    const e = d.index.byId.get(a.id);
    if (!e) continue;
    const at = [];
    for (const n of e.names) {
      const seen = new Set();
      for (const r of rowsAt(ctx, n.key)) {
        if (whole(r)) continue;
        if (!seen.has(r[1])) { seen.add(r[1]); at.push([r[1], n]); }
      }
    }
    const cells = new Map(cellsOf(e.node).map(x => [x.path, x.v]));
    for (const [field, n] of at) {
      for (const r of upper(rowsAt(ctx, n.key).filter(r => r[1] === field && !whole(r)))) {
        if (!parseType(r[2]) || !cells.has(field)) continue;
        const own = field.startsWith('transform.') ? composed(ctx, e, a.unity, cells) : cells;
        if (a.parent === into && field.startsWith('transform.')) {
          own.set('transform.m02', 0);
          own.set('transform.m12', 0);
        }
        const v = valueOf(kindOf(field), own.get(field), {
          cells: own, asset: refOf(ctx, e.node.component), component: e.node.component,
          font: k => refOf(ctx, k), image: hash => refOf(ctx, `image:${hash}`),
        });
        if (v.missing !== undefined || v.v === undefined) continue;
        const box = /^(transform|size)\./.test(field) ? frameOf(ctx, e, a.unity).x?.node.size : null;
        leaves.push({
          index: i, type: r[2], field: r[1], property: r[3], value: v.v,
          ...(box ? { box: [box.x, box.y] } : {}),
        });
      }
    }
  }
  return { w, h, added, leaves };
};

export const docsOf = ctx => ctx.ws.sessions.map(({ session, doc, index }) => ({
  source: session.source, id: session.documentId, name: session.file, nodes: index.all.length,
  ...(session.noIdentity ? { noIdentity: true } : {}),
  frames: framesOf(doc).map(f => ({ id: f.id, name: f.name, w: f.size?.x ?? 0, h: f.size?.y ?? 0,
    preview: session.previews[session.ident.address(f.id)] ?? null })),
}));
