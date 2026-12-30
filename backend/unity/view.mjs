import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { mapUnityRefs, parseUnityYaml, unityRefs } from './yaml.mjs';
import { fold, instanceIds } from './ids.mjs';
import { applyModification, GID_FILE, gidOf, insertAddedChildren, removedTargets, resolveModTarget } from './unityfile.mjs';

const GUID = /^guid: ([0-9a-f]{32})\s*$/m;

const walk = (dir, out) => {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (e.isFile() && e.name.endsWith('.meta')) out.push(p);
  }
};

const rel = (root, p) => path.relative(root, p).split(path.sep).join('/');

const stat = p => {
  try { const s = fs.statSync(p); return [s.mtimeMs, s.size, s.ctimeMs]; } catch { return null; }
};

const digest = p => { try { return crypto.createHash('sha1').update(fs.readFileSync(p)).digest('hex'); } catch { return null; } };

export const parsePrefab = (text, p) => {
  const docs = parseUnityYaml(text);
  if (docs.length === 0) return undefined;
  const objects = new Map(docs.map(d => [`${d.fileID}`, {
    classId: d.classId, typeName: d.typeName, stripped: d.stripped, members: unityRefs(d.members),
  }]));
  const alive = docs.filter(d => !d.stripped && d.classId !== 1001);
  const fatherless = d => objects.get(`${d.fileID}`)?.members?.m_Father?.$ref == null;
  const rootTransform = `${alive.find(d => d.classId === 224 && fatherless(d))?.fileID
    ?? alive.find(d => [224, 223, 4].includes(d.classId) && fatherless(d))?.fileID ?? ''}`;
  const rootGameObject = objects.get(rootTransform)?.members?.m_GameObject?.$ref
    ?? `${alive.find(d => d.classId === 1 && fatherless(d))?.fileID ?? ''}`;
  return { path: p, rootGameObject, rootTransform, objects };
};

const packPrefab = entry => ({
  path: entry.path, rootGameObject: entry.rootGameObject, rootTransform: entry.rootTransform,
  objects: Object.fromEntries(entry.objects),
});

const unpackPrefab = e => ({ ...e, objects: new Map(Object.entries(e.objects)) });

const PREFAB_CACHE_V = 4;

const isLocalRef = v => !Array.isArray(v) && typeof v.$ref === 'string' && v.guid === undefined;
const relink = (members, resolve) => mapUnityRefs(members,
  ref => ref.$ref === '0' ? ref : { ...ref, $ref: resolve(ref.$ref) }, isLocalRef);

export const instancesOf = entry => {
  const out = [];
  for (const [fid, o] of entry.objects)
    if (o.classId === 1001 && !o.stripped && o.members?.m_SourcePrefab?.guid !== undefined) {
      const parent = o.members.m_Modification?.m_TransformParent?.$ref;
      out.push({ fid, guid: o.members.m_SourcePrefab.guid,
        parent: parent == null || parent === '0' ? null : `${parent}`,
        mods: o.members.m_Modification?.m_Modifications ?? [],
        removed: removedTargets(o.members) });
    }
  return out;
};

export const expandNested = (entry, sourceOf) => {
  const insts = instancesOf(entry);
  if (insts.length === 0) return entry;
  for (const via of insts) via.source = sourceOf(via.guid);
  return expandInstances(entry, insts);
};

function expandInstances(entry, insts) {
  const objects = new Map();
  const originMap = new Map();
  const viaOriginsByPi = new Map();
  const rawMods = [];
  const rawRemoved = [];
  const rawAdded = [];
  let { rootGameObject, rootTransform } = entry;
  let variantOf;
  for (const via of insts) {
    const { source } = via;
    if (!source) continue;
    const ids = instanceIds(via.fid, source.objects);
    const at = id => ids.get(id) ?? fold([via.fid, id]);
    const viaOrigins = new Map();
    viaOriginsByPi.set(via.fid, viaOrigins);
    for (const [fid, o] of source.objects) {
      const targetId = ids.get(fid);
      const directSrc = gidOf(GID_FILE, via.guid, fid);
      const srcChain = [directSrc, ...(o.srcChain ?? [])];
      objects.set(targetId, { ...o, stripped: false, srcChain, members: relink(o.members, at) });
      viaOrigins.set(`${via.guid}:${fid}`, targetId);
      const cso = o.members?.m_CorrespondingSourceObject;
      if (cso?.guid && cso.$ref != null) viaOrigins.set(`${cso.guid}:${cso.$ref}`, targetId);
    }
    for (const [key, srcFid] of source.originMap ?? []) viaOrigins.set(key, at(srcFid));
    for (const [key, id] of viaOrigins) originMap.set(key, id);
    via.rootTransform = at(source.rootTransform);
    const rt = objects.get(via.rootTransform);
    if (rt && via.parent !== null) rt.members = { ...rt.members, m_Father: { $ref: via.parent } };
    for (const m of via.mods) {
      const targetFid = resolveModTarget(m.target, via.guid, viaOrigins, at);
      rawMods.push({ instance: via.fid, sourceGuid: via.guid, target: m.target, targetFid, propertyPath: m.propertyPath, value: m.value, objectReference: m.objectReference });
      const o = objects.get(targetFid);
      if (!o) continue;
      o.members = applyModification(o.members, m);
      o.mods = [...(o.mods ?? []), m];
    }
    if (entry.rootTransform === '' && via.parent === null) {
      rootGameObject = at(source.rootGameObject);
      rootTransform = via.rootTransform;
      variantOf = via.guid;
    }
  }
  const standIn = ref => {
    const s = ref != null ? entry.objects.get(`${ref}`) : undefined;
    const cso = s?.members?.m_CorrespondingSourceObject;
    const src = cso?.$ref, pi = s?.members?.m_PrefabInstance?.$ref;
    if (!s?.stripped || src == null || pi == null) return null;
    const direct = fold([pi, src]);
    if (objects.has(direct)) return direct;
    if (cso?.guid) {
      const deeper = viaOriginsByPi.get(`${pi}`)?.get(`${cso.guid}:${src}`);
      if (deeper && objects.has(deeper)) return deeper;
    }
    return direct;
  };
  const standInMap = new Map();
  for (const [fid, o] of entry.objects) {
    if (!o.stripped) continue;
    const target = standIn(fid);
    if (target && objects.has(target)) standInMap.set(fid, target);
  }
  for (const [fid, o] of entry.objects) {
    if (o.stripped && standInMap.has(fid)) continue;
    if (!o.stripped || !objects.has(fid)) objects.set(fid, o);
  }
  const addedChildren = new Map();
  const hang = (fid, ref, up, list, item) => {
    const at = standIn(ref);
    const p = at && objects.get(at);
    if (!p || p.stripped) return;
    if (list === 'm_Children') {
      const instance = entry.objects.get(String(ref))?.members?.m_PrefabInstance?.$ref;
      const modification = entry.objects.get(instance)?.members?.m_Modification;
      if (modification?.m_AddedGameObjects?.length) {
        if (!addedChildren.has(at)) addedChildren.set(at, { modification, added: new Map() });
        addedChildren.get(at).added.set(fid, item);
      }
    }
    const items = p.members?.[list] ?? [];
    if (!items.some(x => `${x?.$ref ?? x?.component?.$ref}` === fid)) objects.set(at, { ...p, members: { ...p.members, [list]: [...items, item] } });
    const o = objects.get(fid);
    objects.set(fid, { ...o, addedInPrefab: true, members: { ...o.members, [up]: { $ref: at } } });
    rawAdded.push({ fid, parent: at, list });
  };
  for (const [fid, o] of [...objects]) {
    if (o.stripped) continue;
    if (o.classId === 224 || o.classId === 4) hang(fid, o.members?.m_Father?.$ref, 'm_Father', 'm_Children', { $ref: fid });
    if (o.classId !== 1) hang(fid, o.members?.m_GameObject?.$ref, 'm_GameObject', 'm_Component', { component: { $ref: fid } });
  }
  const remap = id => standInMap.get(id) ?? id;
  if (standInMap.size) {
    for (const [fid, o] of objects)
      if (!o.stripped) objects.set(fid, { ...o, members: relink(o.members, remap) });
  }
  for (const via of insts) {
    if (via.rootTransform && via.parent !== null) {
      const childRt = via.rootTransform;
      const pFid = remap(via.parent);
      const p = objects.get(pFid);
      if (p && !p.stripped && objects.has(childRt)) {
        const kids = p.members?.m_Children ?? [];
        if (!kids.some(x => `${x?.$ref ?? x}` === childRt)) {
          objects.set(pFid, { ...p, members: { ...p.members, m_Children: [...kids, { $ref: childRt }] } });
        }
      }
    }
    for (const r of via.removed) {
      if (!r || r.$ref == null) continue;
      const fid = resolveModTarget(r, via.guid, viaOriginsByPi.get(via.fid), id => fold([via.fid, id]));
      rawRemoved.push({ instance: via.fid, sourceGuid: via.guid, target: r, targetFid: fid });
      if (fid) objects.delete(fid);
    }
  }
  // Nested instances reference their stripped Transform in the insertion
  // list. Resolve it in this host, after removals and alias remapping.
  const removed = new Set(rawRemoved.map(r => r.targetFid).filter(Boolean));
  for (const [id, { modification, added }] of addedChildren) {
    const parent = objects.get(id);
    if (!parent) continue;
    const inherited = parent.members.m_Children.filter(({ $ref }) =>
      !added.has($ref) && !removed.has(objects.get($ref)?.members?.m_GameObject?.$ref));
    const children = insertAddedChildren(inherited, added, modification, remap);
    objects.set(id, { ...parent, members: { ...parent.members, m_Children: children } });
  }
  return {
    ...entry, rootGameObject, rootTransform, objects, originMap,
    provenance: { mods: rawMods, removed: rawRemoved, added: rawAdded },
    ...(variantOf ? { variantOf } : {}),
  };
}

class PrefabMap extends Map {
  constructor() {
    super();
    this.candidates = new Map();
    this.load = null;
    this.digests = new Map();
  }
  hashOf(c, st) {
    const k = `${c.file}:${st[0]}:${st[1]}:${st[2]}`;
    if (!this.digests.has(k)) this.digests.set(k, digest(c.file));
    return this.digests.get(k);
  }
  get(key) {
    const c = this.candidates.get(key);
    if (c && super.has(key)) {
      const st = stat(c.file);
      if (!st || st[0] !== c.m || st[1] !== c.s || st[2] !== c.c || this.hashOf(c, st) !== c.h) {
        super.delete(key);
        if (st) { c.m = st[0]; c.s = st[1]; c.c = st[2]; }
        c.h = st ? this.hashOf(c, st) : null;
        for (const k of [...super.keys()]) super.delete(k);
      }
    }
    let v = super.get(key);
    if (v === undefined && this.candidates.has(key) && this.load) {
      const e = this.load(key);
      if (e) {
        super.set(key, e);
        super.set(key, expandNested(e, g => (g === key ? undefined : this.get(g))));
      } else this.candidates.delete(key);
      v = super.get(key);
    }
    return v;
  }
  has(key) { return super.has(key) || this.candidates.has(key); }
}

const readJsonSafe = filePath => {
  if (!fs.existsSync(filePath)) return null;
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (err) {
    if (err instanceof SyntaxError || err?.code === 'ENOENT') return null;
    throw err;
  }
};

const writeJsonCache = (dir, filePath, payload) => {
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(filePath, JSON.stringify(payload));
  } catch (err) {
    if (!['EACCES', 'EPERM', 'EROFS', 'ENOENT'].includes(err?.code)) throw err;
  }
};

const loadCache = work => {
  if (!work) return null;
  const c = readJsonSafe(path.join(work, 'view-metas.json'));
  return c?.v === 2 ? c : null;
};

export const rootsOf = (projectRoot, packages = []) => {
  const root = path.resolve(projectRoot);
  const roots = [[path.join(root, 'Assets'), root, '']];
  for (const pkg of packages) {
    const abs = path.resolve(pkg);
    const name = readJsonSafe(path.join(abs, 'package.json'))?.name ?? null;
    roots.push([abs, abs, name ? `Packages/${name}/` : '']);
  }
  return roots;
};

export const signOf = (projectRoot, packages = []) => {
  const parts = [];
  for (const [dir, pkgRoot, prefix] of rootsOf(projectRoot, packages)) {
    const found = [];
    walk(dir, found);
    for (const m of found) {
      const st = stat(m);
      if (st) parts.push(`${prefix}${rel(pkgRoot, m)}:${st[0]}:${st[1]}:${st[2]}`);
    }
  }
  return parts.sort().join('\n');
};

export function viewOf(projectRoot, { trust = [], writable = [], work = null, packages = [] } = {}) {
  const root = path.resolve(projectRoot);
  const cache = loadCache(work);
  const guidOfPath = new Map();
  const pathOfGuid = new Map();
  const roots = rootsOf(projectRoot, packages);
  const files = [];
  const sig = [];
  for (const [dir, pkgRoot, prefix] of roots) {
    const found = [];
    walk(dir, found);
    files.push(...found.map(m => [pkgRoot, m, prefix]));
  }
  const metas2 = {};
  let dirty = !cache;
  for (const [pkgRoot, m, prefix] of files) {
    const relM = prefix + rel(pkgRoot, m);
    const st = stat(m);
    if (!st) continue;
    sig.push(`${relM}:${st[0]}:${st[1]}:${st[2]}`);
    const cached = cache?.metas?.[relM];
    let g, h;
    if (cached && cached[0] === st[0] && cached[1] === st[1] && cached[4] === st[2]) {
      g = cached[2];
      h = cached[3];
    } else {
      dirty = true;
      let bytes;
      try { bytes = fs.readFileSync(m); } catch { continue; }
      g = GUID.exec(bytes.toString('utf8'))?.[1];
      if (!g) continue;
      h = crypto.createHash('sha1').update(bytes).digest('hex');
    }
    const p = relM.slice(0, -5);
    guidOfPath.set(p, g);
    if (!pathOfGuid.has(g)) pathOfGuid.set(g, { p, file: m.slice(0, -5) });
    metas2[relM] = [st[0], st[1], g, h, st[2]];
  }
  if (cache && Object.keys(cache.metas ?? {}).length !== Object.keys(metas2).length) dirty = true;
  const knownGuids = new Set([...pathOfGuid.keys(), ...trust]);

  const prefabs = new PrefabMap();
  const prefabDir = work ? path.join(work, 'prefabs') : null;
  prefabs.load = guid => {
    const c = prefabs.candidates.get(guid);
    if (!c) return undefined;
    const cf = prefabDir && path.join(prefabDir, crypto.createHash('md5').update(c.p).digest('hex') + '.json');
    const cc = cf && readJsonSafe(cf);
    if (cc?.v === PREFAB_CACHE_V && cc.m === c.m && cc.s === c.s && cc.h === (c.h ??= digest(c.file)))
      return unpackPrefab(cc.e);
    let text;
    try { text = fs.readFileSync(c.file, 'utf8'); } catch { return undefined; }
    const entry = parsePrefab(text, c.p);
    if (entry && cf) {
      c.h ??= crypto.createHash('sha1').update(text).digest('hex');
      writeJsonCache(prefabDir, cf, { v: PREFAB_CACHE_V, m: c.m, s: c.s, h: c.h, e: packPrefab(entry) });
    }
    return entry;
  };
  for (const [g, loc] of pathOfGuid) {
    if (!loc.p.endsWith('.prefab')) continue;
    const st = stat(loc.file);
    if (!st) continue;
    prefabs.candidates.set(g, { p: loc.p, file: loc.file, m: st[0], s: st[1], c: st[2], h: null });
  }

  if (work && dirty) {
    writeJsonCache(work, path.join(work, 'view-metas.json'), { v: 2, metas: metas2 });
  }
  // A generation batch saves its dependencies one at a time. Accept only a
  // complete list of prefab additions/edits with unambiguous, on-disk GUIDs.
  // Moves, deletions, package changes or other asset types need a full scan.
  function refreshPrefabs(paths) {
    const updates = new Map();
    for (const item of paths) {
      if (typeof item !== 'string') return false;
      const file = path.resolve(root, item.replace(/\.meta$/, ''));
      const p = rel(root, file);
      if (!p.startsWith('Assets/') || !p.endsWith('.prefab')) return false;
      const st = stat(file);
      if (!st) return false;
      let guid;
      try { guid = GUID.exec(fs.readFileSync(file + '.meta', 'utf8'))?.[1]; }
      catch { return false; }
      if (!guid || (guidOfPath.has(p) && guidOfPath.get(p) !== guid)
        || (pathOfGuid.has(guid) && pathOfGuid.get(guid).p !== p)
        || (updates.has(guid) && updates.get(guid).p !== p)) return false;
      updates.set(guid, { p, file, m: st[0], s: st[1], c: st[2], h: null });
    }
    // Expanded parents can contain a changed dependency several levels down.
    prefabs.clear();
    prefabs.digests.clear();
    for (const [guid, info] of updates) {
      knownGuids.add(guid);
      guidOfPath.set(info.p, guid);
      pathOfGuid.set(guid, info);
      prefabs.candidates.set(guid, info);
    }
    return true;
  }
  return {
    knownGuids,
    refreshPrefabs,
    writableFiles: new Set(writable),
    prefabs,
    sign: sig.sort().join('\n'),
    pathOf: guid => pathOfGuid.get(guid)?.p ?? null,
    fileOf: guid => pathOfGuid.get(guid)?.file ?? null,
    paths: () => [...pathOfGuid.values()].map(l => l.p),
    guidOf: relPath => guidOfPath.get(`${relPath}`.split(path.sep).join('/')) ?? null,
  };
}
