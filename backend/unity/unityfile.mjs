import { parseUnityYaml, unityRefs } from './yaml.mjs';
import { assign } from './cells.mjs';

export const GID_FILE = '1';
export const GID_REF = '3';

const GID = /^GlobalObjectId_V1-(\d)-([0-9a-f]{32})-(-?\d+)-(-?\d+)$/;
export const parseGid = s => {
  const m = GID.exec(`${s ?? ''}`);
  return m ? { type: m[1], guid: m[2], object: m[3], prefab: m[4] } : null;
};
export const gidOf = (type, guid, object, prefab = '0') =>
  `GlobalObjectId_V1-${type}-${guid}-${object}-${prefab}`;

const TYPE_ADDR = /^type:(\d+)(?::([0-9a-f]{32}))?$/;
export const parseType = s => {
  const m = TYPE_ADDR.exec(`${s ?? ''}`);
  return m ? { cls: Number(m[1]), script: m[2] ?? null } : null;
};

// Rule-target families this backend accepts (core/rows.mjs). A bare address is a GlobalObjectId;
// 'type:<cls>[:<script guid>]' names a component type on the counterpart.
export const FAMILIES = { unity: a => !!parseGid(a), type: a => !!parseType(`type:${a}`) };
export const DEFAULT_FAMILY = 'unity';
export const targetText = t => (t.none ? 'none' : t.family === 'type' ? `type:${t.address}` : t.address);

const HEADER = /^--- !u!(\d+) &(-?\d+)( stripped)?\s*$/;

export const fileModel = text => {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split(/\r?\n/);
  const blocks = new Map();
  let cur = null;
  lines.forEach((line, i) => {
    const m = HEADER.exec(line);
    if (!m) return;
    if (cur) cur.end = i;
    cur = { cls: Number(m[1]), id: m[2], stripped: !!m[3], start: i, end: lines.length };
    blocks.set(cur.id, cur);
  });
  return { eol, lines, blocks, parsed: new Map() };
};

export const membersOf = (model, id) => {
  if (model.parsed.has(id)) return model.parsed.get(id);
  const b = model.blocks.get(id);
  if (!b) return undefined;
  const doc = parseUnityYaml(model.lines.slice(b.start, b.end).join('\n'))[0];
  const out = doc ? { typeName: doc.typeName, members: unityRefs(doc.members) } : undefined;
  model.parsed.set(id, out);
  return out;
};

const modsOf = members => members?.m_Modification?.m_Modifications ?? [];

// Source objects an instance removes (m_RemovedComponents, m_RemovedGameObjects): they are not there.
const removedBy = (inst, guid) => new Set([...(inst?.m_Modification?.m_RemovedComponents ?? []), ...(inst?.m_Modification?.m_RemovedGameObjects ?? [])]
  .filter(r => r?.guid === guid && r.$ref != null).map(r => `${r.$ref}`));

const instanceMembers = (model, prefab, object, sourceOf) => {
  const inst = membersOf(model, prefab)?.members;
  const guid = inst?.m_SourcePrefab?.guid;
  const src = guid ? sourceOf(guid) : undefined;
  const base = src?.objects?.get(`${object}`);
  if (!base || removedBy(inst, guid).has(`${object}`)) return undefined;
  let members = base.members;
  for (const m of modsOf(inst)) {
    if (`${m.target?.$ref}` !== `${object}` || m.target?.guid !== guid) continue;
    const ref = m.objectReference;
    const v = ref && typeof ref === 'object' && ref.$ref != null && `${ref.$ref}` !== '0' ? ref : m.value;
    members = assign(members, m.propertyPath, v);
  }
  return { typeName: base.typeName, classId: base.classId, members, guid, source: src };
};

export const objectOf = (model, g, sourceOf) => {
  if (g.prefab === '0') {
    const b = model.blocks.get(g.object);
    const m = membersOf(model, g.object);
    if (b && m && !b.stripped) return { ...m, classId: b.cls, g };
    for (const [id, blk] of model.blocks) {
      if (blk.cls !== 1001 || blk.stripped) continue;
      const member = `${BigInt.asUintN(64, BigInt(g.object) ^ BigInt(id)) & 0x7fffffffffffffffn}`;
      const o = instanceMembers(model, id, member, sourceOf);
      if (o) return { ...o, g: { ...g, object: member, prefab: id } };
    }
    return undefined;
  }
  const o = instanceMembers(model, g.prefab, g.object, sourceOf);
  return o && { ...o, g };
};

export const goOf = (model, g, sourceOf) => {
  const o = objectOf(model, g, sourceOf);
  if (!o) return null;
  if (o.classId === 1) return o.g ?? g;
  const go = o.members?.m_GameObject?.$ref;
  return go ? { ...g, object: `${go}` } : null;
};
const transformOf = (model, goG, sourceOf) => {
  const go = objectOf(model, goG, sourceOf);
  const g = go?.g ?? goG;
  for (const c of go?.members?.m_Component ?? []) {
    const id = `${c.component?.$ref ?? ''}`;
    const o = objectOf(model, { ...g, object: id }, sourceOf);
    if (o && (o.classId === 224 || o.classId === 4)) return { ...g, object: id };
  }
  return null;
};

const unstrip = (model, id) => {
  const b = model.blocks.get(`${id}`);
  if (!b?.stripped) return { object: `${id}`, prefab: '0' };
  const m = membersOf(model, `${id}`)?.members;
  return { object: `${m?.m_CorrespondingSourceObject?.$ref}`, prefab: `${m?.m_PrefabInstance?.$ref}` };
};

// What this file adds to its instances' members: transforms whose m_Father, instances whose
// m_TransformParent, and components whose m_GameObject is a stripped stand-in for a member.
// Keyed by the member (`prefab:object`), in file order.
const addedTo = model => {
  if (model.added) return model.added;
  const kids = new Map(), comps = new Map();
  const put = (m, at, v) => { const k = `${at.prefab}:${at.object}`; if (!m.has(k)) m.set(k, []); m.get(k).push(v); };
  const stand = ref => ref != null && model.blocks.get(`${ref}`)?.stripped ? unstrip(model, ref) : null;
  for (const [id, b] of model.blocks) {
    if (b.stripped || b.cls === 1) continue;
    const m = membersOf(model, id)?.members;
    if (b.cls === 1001) {
      const parent = stand(m?.m_Modification?.m_TransformParent?.$ref);
      if (parent) put(kids, parent, { instance: id });
      continue;
    }
    const father = b.cls === 224 || b.cls === 4 ? stand(m?.m_Father?.$ref) : null;
    if (father) put(kids, father, { object: id });
    const go = stand(m?.m_GameObject?.$ref);
    if (go) put(comps, go, id);
  }
  model.added = { kids, comps };
  return model.added;
};

// The components of a GameObject: its own, plus those this file adds when it is an instance member.
export const componentsOf = (model, g, sourceOf) => {
  const o = objectOf(model, g, sourceOf);
  if (!o) return [];
  const at = o.g ?? g;
  const own = (o.members?.m_Component ?? []).map(c => `${c.component?.$ref ?? ''}`).filter(Boolean).map(object => ({ ...at, object }));
  const added = at.prefab !== '0' ? (addedTo(model).comps.get(`${at.prefab}:${at.object}`) ?? []).map(object => ({ ...at, object, prefab: '0' })) : [];
  return [...own, ...added];
};

export const parentOf = (model, g, sourceOf) => {
  const go = goOf(model, g, sourceOf);
  const tr = go && transformOf(model, go, sourceOf);
  if (!tr) return null;
  const t = objectOf(model, tr, sourceOf);
  let father = t?.members?.m_Father?.$ref;
  let at = { ...tr };
  if (go.prefab !== '0' && (father == null || father === '0')) {
    father = membersOf(model, go.prefab)?.members?.m_Modification?.m_TransformParent?.$ref;
    at = { ...tr, prefab: '0' };
    if (father == null || father === '0') return null;
    const u = unstrip(model, father);
    at = { ...at, ...u };
  } else {
    if (father == null || father === '0') return null;
    at = { ...at, object: `${father}` };
  }
  // A father that is a stripped stand-in resolves to an instance member: keep the prefab objectOf found.
  const p = objectOf(model, at, sourceOf);
  const pgo = p?.members?.m_GameObject?.$ref;
  return pgo ? { ...at, object: `${pgo}`, prefab: p.g?.prefab ?? at.prefab ?? '0' } : null;
};

export const componentOn = (model, g, t, sourceOf) => {
  const go = goOf(model, g, sourceOf);
  if (!go) return null;
  const own = objectOf(model, go, sourceOf);
  for (const c of own?.members?.m_Component ?? []) {
    const id = `${c.component?.$ref ?? ''}`;
    const o = objectOf(model, { ...go, object: id }, sourceOf);
    if (!o || o.classId !== t.cls) continue;
    if (t.cls !== 114) return { ...go, object: id };
    if ((o.members?.m_Script?.guid ?? null) === t.script) return { ...go, object: id };
  }
  return null;
};

export const childrenOf = (model, g, sourceOf) => {
  const go = goOf(model, g, sourceOf);
  const tr = go && transformOf(model, go, sourceOf);
  if (!tr) return null;
  const t = objectOf(model, tr, sourceOf);
  const inInstance = tr.prefab !== '0' && tr.prefab !== 0;
  const out = [];
  // An instance member's children: the source's, then the ones this file adds under it.
  const rootOf = inst => {
    const guid = membersOf(model, inst)?.members?.m_SourcePrefab?.guid;
    const rt = guid ? sourceOf(guid)?.rootTransform : undefined;
    return rt ? { $ref: rt, at: inst } : null;
  };
  const added = inInstance ? (addedTo(model).kids.get(`${tr.prefab}:${tr.object}`) ?? [])
    .map(a => (a.instance ? rootOf(a.instance) : { $ref: a.object, at: '0' })).filter(Boolean) : [];
  for (const c of [...(t?.members?.m_Children ?? []), ...added]) {
    const cid = `${c?.$ref ?? c ?? ''}`;
    if (!cid || cid === '0') continue;
    let cg;
    if (c?.at) cg = { ...tr, object: cid, prefab: c.at };
    else if (inInstance) cg = { ...tr, object: cid };
    else {
      const blk = model.blocks.get(cid);
      if (blk && !blk.stripped) cg = { ...tr, object: cid, prefab: '0' };
      else {
        const m = membersOf(model, cid)?.members;
        const src = m?.m_CorrespondingSourceObject?.$ref;
        const pi = m?.m_PrefabInstance?.$ref;
        if (src == null || pi == null) continue;
        cg = { ...tr, object: `${src}`, prefab: `${pi}` };
      }
    }
    const cgo = goOf(model, cg, sourceOf);
    const co = cgo && objectOf(model, cgo, sourceOf);
    const name = co?.members?.m_Name;
    if (name != null) out.push({ g: cgo, name: `${name}` });
  }
  return out;
};
