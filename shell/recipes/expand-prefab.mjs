import { fold } from '../../backend/unity/ids.mjs';
import { fail, prefabDocuments } from './prefab-yaml.mjs';
import { applyOverrides } from './prefab-overrides.mjs';

const isID = id => typeof id === 'string' && /^-?[1-9]\d*$/.test(id);
const isGUID = guid => typeof guid === 'string' && /^[0-9a-f]{32}$/i.test(guid);
const local = ref => ref?.guid === undefined && (isID(ref?.fileID) || ref?.fileID === '0');

function contextual(where, fn) {
  try { return fn(); }
  catch (error) {
    fail(where + ' → ' + String(error.message ?? error).replace(/^readPrefab: /, ''));
  }
}

// Source references live in the source file. objectReference values and
// references on ordinary documents live in the containing file. Remap each
// exactly once, including references inside user-defined script arrays.
function relink(value, resolve, copy = true) {
  if (!value || typeof value !== 'object') return value;
  const out = copy ? (Array.isArray(value) ? value.slice() : { ...value }) : value;
  if (Object.hasOwn(value, 'fileID') && Object.keys(value).every(k => ['fileID', 'guid', 'type'].includes(k))) {
    if (value.guid === undefined && value.fileID !== '0') out.fileID = resolve(value.fileID);
  } else {
    for (const key of Object.keys(value)) out[key] = relink(value[key], resolve, copy);
  }
  return out;
}

function closeReferences(objects, removed) {
  for (const [id, doc] of objects) {
    relink(doc.members, ref => {
      if (removed?.has(ref)) return '0';
      if (!objects.has(ref)) fail('dangling local reference ' + ref + ' on ' + id);
      return ref;
    }, false);
  }
}

function instance(doc, sourceOf, onUnusedOverride) {
  const { m_SourcePrefab: prefab, m_Modification: mod } = doc.members;
  if (doc.stripped || doc.typeName !== 'PrefabInstance' || !isGUID(prefab?.guid) || !isID(prefab.fileID))
    fail('invalid template source on instance ' + doc.fileID);
  if (!local(mod?.m_TransformParent) || !Array.isArray(mod.m_Modifications))
    fail('invalid instance modification ' + doc.fileID);
  for (const [key, value] of Object.entries(mod)) {
    if (['m_TransformParent', 'serializedVersion', 'm_Modifications'].includes(key)) continue;
    if (!['m_RemovedComponents', 'm_RemovedGameObjects', 'm_AddedComponents', 'm_AddedGameObjects'].includes(key)
        || !Array.isArray(value)) fail('unsupported instance modification ' + key + ' on ' + doc.fileID);
  }
  const guid = prefab.guid.toLowerCase(), label = 'instance ' + doc.fileID + ' source ' + guid;
  const source = contextual(label, () => sourceOf(guid));
  const ids = new Map();
  for (const id of source.objects.keys()) ids.set(id, fold([doc.fileID, id]));

  function unused(mod, reason) {
    if (typeof onUnusedOverride !== 'function') fail(reason);
    onUnusedOverride({ instance: doc.fileID, sourceGuid: guid, target: { ...mod.target },
      propertyPath: mod.propertyPath, reason });
  }
  const assigned = new Set();
  function target(ref, purpose, optional, strippedID) {
    const sentinel = purpose.startsWith('removed ') && ref?.fileID === '0' && ref.guid === undefined;
    if (!sentinel && (!isGUID(ref?.guid) || !isID(ref.fileID))) fail('invalid ' + purpose + ' target');
    const key = ref.guid?.toLowerCase() + ':' + ref.fileID;
    const src = ref?.guid?.toLowerCase() === guid
      ? ref.fileID : source.origins.get(key);
    if (src === null) fail('ambiguous ' + purpose + ' target ' + key);
    if (!ids.has(src)) {
      const why = 'unresolved ' + purpose + ' target ' + key;
      if (!optional) fail(why);
      return unused(optional, why);
    }
    // A serialized stand-in overrides Unity's default derived fileID.
    // Its explicit ID must also be used when another asset instantiates us.
    if (strippedID !== undefined) {
      if (assigned.has(src)) fail('repeated stripped target ' + key);
      ids.set(src, strippedID);
      assigned.add(src);
    }
    return ids.get(src);
  }
  return { label, guid, source, mod, ids, target, unused };
}

function markRemoved(via, objects, removed) {
  const remove = id => {
    if (removed.has(id)) return;
    const doc = objects.get(id);
    removed.add(id);
    if (doc.classId === 1) {
      for (const link of doc.members.m_Component) remove(link.component.fileID);
    } else if (doc.classId === 224) {
      for (const link of doc.members.m_Children) remove(objects.get(link.fileID).members.m_GameObject.fileID);
    }
  };
  for (const ref of via.mod.m_RemovedComponents ?? []) {
    const id = via.target(ref, 'removed component', { target: ref, propertyPath: 'm_RemovedComponents' });
    if (!id) continue;
    if ([1, 224].includes(objects.get(id).classId)) fail('cannot remove transform or GameObject as a component ' + id);
    remove(id);
  }
  for (const ref of via.mod.m_RemovedGameObjects ?? []) {
    const id = via.target(ref, 'removed GameObject', { target: ref, propertyPath: 'm_RemovedGameObjects' });
    if (!id) continue;
    if (objects.get(id).classId !== 1 || id === via.ids.get(via.source.root.id))
      fail('invalid removed GameObject ' + id);
    remove(id);
  }
}

// These Unity components disallow multiple instances. An explicitly
// added one supersedes an inherited one of the same type. Never generalize
// this to arbitrary scripts, which can legitimately occur more than once.
const singletonScripts = new Set([
  '8a8695521f0d02e499659fee002a26c2', // uGUI GridLayoutGroup
  '7b743370ac3e4ec2a1668f5455a8ef8a', // TMP_Dropdown
  'fe87c0e1cc204ed48ad3b37840f39efc', // uGUI Image
  'f4688fdb7df04437aeb418b961361dc5', // TextMeshProUGUI
]);
function supersede(items, doc, objects, removed) {
  const script = doc.members.m_Script?.guid;
  if (![95, 225].includes(doc.classId) && !singletonScripts.has(script)) return;
  const index = items.findIndex(({ component }) => {
    const prior = objects.get(component.fileID);
    return prior.classId === doc.classId && prior.members.m_Script?.guid === script;
  });
  if (index !== -1) {
    const [prior] = items.splice(index, 1);
    objects.delete(prior.component.fileID);
    removed.add(prior.component.fileID);
  }
}

function addRecords(via, objects, removed) {
  for (const [kind, list, owner, cls] of [
    ['m_AddedGameObjects', 'm_Children', 'm_Father', 224],
    ['m_AddedComponents', 'm_Component', 'm_GameObject', 1],
  ]) {
    for (const { targetCorrespondingSourceObject, addedObject, insertIndex } of via.mod[kind] ?? []) {
      const parent = via.target(targetCorrespondingSourceObject, kind);
      const id = local(addedObject) && addedObject.fileID;
      const doc = objects.get(id), host = objects.get(parent);
      if (host?.classId !== cls || doc?.members[owner]?.fileID !== parent
          || (cls === 224 ? doc.classId !== 224 : [1, 224].includes(doc.classId)))
        fail('inconsistent ' + kind + ' ' + id + ' on ' + parent);
      const items = host.members[list];
      if (!Number.isInteger(insertIndex) || insertIndex < -1 || insertIndex > items.length)
        fail('invalid ' + kind + ' insertIndex ' + insertIndex + ' on ' + parent);
      if (items.some(item => (item.component ?? item).fileID === id)) fail('repeated ' + kind + ' ' + id);
      if (cls === 1) supersede(items, doc, objects, removed);
      const link = { fileID: id };
      items.splice(insertIndex === -1 ? items.length : insertIndex, 0, cls === 224 ? link : { component: link });
    }
  }
}

function expand(raw, sourceOf, fieldTypes, onUnusedOverride) {
  const instances = new Map(), objects = new Map(), origins = new Map();
  const put = doc => {
    const id = doc.fileID;
    if (id === '0' || objects.has(id)) fail('expanded fileID collision ' + id);
    objects.set(id, doc);
  };
  for (const doc of raw.values()) {
    if (doc.classId === 1001) instances.set(doc.fileID, instance(doc, sourceOf, onUnusedOverride));
  }
  for (const doc of raw.values()) {
    if (!doc.stripped) continue;
    const pi = doc.members.m_PrefabInstance;
    const via = local(pi) && instances.get(pi.fileID);
    if (!via) fail('orphan stripped document ' + doc.fileID);
    contextual(via.label, () => via.target(doc.members.m_CorrespondingSourceObject, 'stripped ' + doc.fileID, undefined, doc.fileID));
  }
  for (const doc of raw.values()) {
    if (!doc.stripped && doc.classId !== 1001) put(doc);
  }
  for (const via of instances.values()) contextual(via.label, () => {
    for (const [src, id] of via.ids) {
      const base = via.source.objects.get(src);
      const members = relink(base.members, ref => {
        if (!via.ids.has(ref)) fail('dangling local reference ' + ref + ' on ' + src);
        return via.ids.get(ref);
      });
      if (src === via.source.root.parts.RectTransform.$fileID)
        members.m_Father = { fileID: via.mod.m_TransformParent.fileID };
      put({ ...base, fileID: id, members });
    }
  });
  for (const [id, strip] of raw) {
    if (!strip.stripped) continue;
    const doc = objects.get(id);
    const script = strip.members.m_Script?.guid;
    if (doc.classId !== strip.classId
        || doc.typeName !== strip.typeName || (script && script !== doc.members.m_Script?.guid))
      fail('inconsistent stripped document ' + id + ' on instance ' + strip.members.m_PrefabInstance.fileID);
  }

  const removed = new Set();
  for (const via of instances.values()) contextual(via.label, () => {
    markRemoved(via, objects, removed);
    applyOverrides(via, objects, fieldTypes, removed);
  });
  if (removed.size) {
    for (const id of removed) objects.delete(id);
    for (const { classId, members } of objects.values()) {
      if (classId === 1) members.m_Component = members.m_Component.filter(item => !removed.has(item.component.fileID));
      if (classId === 224) members.m_Children = members.m_Children.filter(item => !removed.has(item.fileID));
    }
  }

  // Index descendants per enclosing instance. More than one match means
  // only a folded ID relative to the immediate source can disambiguate.
  function remember(key, id) {
    if (id !== null && !objects.has(id)) return;
    origins.set(key, origins.has(key) && origins.get(key) !== id ? null : id);
  }
  for (const via of instances.values()) contextual(via.label, () => {
    addRecords(via, objects, removed);
    for (const [src, id] of via.ids) remember(via.guid + ':' + src, id);
    for (const [key, src] of via.source.origins) remember(key, src === null ? null : via.ids.get(src));
  });
  closeReferences(objects, removed);
  return { objects, origins };
}

export function expandPrefab(text, { resolvePrefab, guid, fieldTypes, onUnusedOverride, assetName }, project) {
  if (guid !== undefined && !isGUID(guid)) fail('invalid asset GUID');
  if (onUnusedOverride !== undefined && typeof onUnusedOverride !== 'function')
    fail('expected onUnusedOverride callback');
  const cache = new Map(), loading = new Set(guid ? [guid.toLowerCase()] : []);
  function sourceOf(id) {
    if (loading.has(id)) fail('cyclic prefab dependency ' + id);
    if (cache.has(id)) return cache.get(id);
    const yaml = resolvePrefab(id);
    if (yaml == null) fail('missing prefab dependency ' + id);
    loading.add(id);
    const source = read(yaml);
    loading.delete(id);
    cache.set(id, source);
    return source;
  }
  function read(yaml) {
    const raw = prefabDocuments(yaml, fieldTypes);
    const linked = [...raw.values()].find(d => d.stripped || d.classId === 1001);
    if (linked && typeof resolvePrefab !== 'function')
      fail('template or stripped document ' + linked.fileID + ' requires instance expansion with resolvePrefab');
    const result = linked ? expand(raw, sourceOf, fieldTypes, onUnusedOverride) : { objects: raw, origins: new Map() };
    const tree = project(result.objects);
    if (!linked) closeReferences(raw);
    return { ...result, tree, root: tree.nodes[0] };
  }
  const { tree, root } = read(text);
  if (assetName !== undefined) {
    if (typeof assetName !== 'string' || !assetName) fail('invalid assetName');
    root.attrs.name = assetName;
  }
  return tree;
}
