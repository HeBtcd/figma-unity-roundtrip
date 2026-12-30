// Offline, single-root uGUI assets. Preserve external asset references and
// component data. Layout and script execution belong to downstream consumers.
import { expandPrefab } from './expand-prefab.mjs';
import { fail } from './prefab-yaml.mjs';

export { createPrefabResolver } from '../../backend/unity/prefab-resolver.mjs';

const scripts = new Map([
  ['f4688fdb7df04437aeb418b961361dc5', 'TMP'],
  ['fe87c0e1cc204ed48ad3b37840f39efc', 'Image'],
]);

function partKey(doc) {
  if (doc.classId !== 114) return doc.typeName;
  const guid = doc.members.m_Script?.guid;
  return scripts.get(guid) ?? ('MonoBehaviour:' + (guid || doc.fileID));
}

function project(byID,allowWorld,report,nested) {
  const used = new Set(), byRect = new Map();
  for (const { fileID: id, classId, members: m } of byID.values()) {
    if (classId !== 1) continue;
    if (!Array.isArray(m.m_Component) || ![0, 1, true, false].includes(m.m_IsActive))
      fail('invalid GameObject ' + id);
    const name = m.m_Name;
    if (typeof name !== 'string') fail('missing or invalid string m_Name on ' + id);
    const parts = new Map();
    for (const link of m.m_Component) {
      const part = byID.get(link?.component?.fileID);
      if (!part || used.has(part.fileID) || link.component.guid !== undefined
          || part.members.m_GameObject?.guid !== undefined || part.members.m_GameObject?.fileID !== id)
        fail('dangling, repeated or foreign component on ' + id);
      used.add(part.fileID);
      let key = partKey(part);
      if (key==='Transform'&&(part.classId!==4||parts.has(key)))fail('invalid Transform on '+id);
      if (key === 'RectTransform' && (part.classId !== 224 || parts.has(key)))
        fail('invalid RectTransform on ' + id);
      const fields = { ...part.members, $fileID: part.fileID };
      if (key === 'TMP' && typeof fields.m_text !== 'string')
        fail('missing or invalid string m_text on ' + part.fileID);
      if (parts.has(key)) key += '#' + part.fileID;
      parts.set(key, fields);
    }
    if(parts.has('Transform')&&parts.has('RectTransform'))fail('multiple transforms on '+id);
    const rect = parts.get('RectTransform') ?? (allowWorld ? parts.get('Transform') : null);
    if (!rect?.m_Father?.fileID || rect.m_Father.guid !== undefined || !Array.isArray(rect.m_Children))
      fail('RectTransform required on ' + id);
    byRect.set(rect.$fileID, {
      id, attrs: { ...m, m_Name: name, name, active: !!m.m_IsActive }, parts: Object.fromEntries(parts),
    });
  }
  for (const doc of byID.values())
    if (doc.classId !== 1 && !used.has(doc.fileID)) fail('unattached document ' + doc.fileID);

  const rectOf=n=>n.parts.RectTransform??n.parts.Transform;
  const roots = [...byRect.values()].filter(n => rectOf(n).m_Father.fileID === '0');
  if (roots.length !== 1) fail('expected one root, got ' + roots.length);
  if(!nested&&!roots[0].parts.RectTransform)fail('non-UI root '+roots[0].id);
  const nodes = [], seen = new Set();
  const pending = [{ node: roots[0], parent: null, order: 0 }];
  while (pending.length) {
    const { node, parent, order, underWorld } = pending.pop();
    if (seen.has(node.id)) fail('duplicate or cyclic node ' + node.id);
    seen.add(node.id);
    const world=!node.parts.RectTransform;
    if(underWorld&&!world)fail('UI below non-UI transform '+node.id);
    if(!world || (nested&&parent===null))nodes.push({ ...node, parent, order });
    else if(!underWorld&&report)report({target:node.id,propertyPath:'Transform',reason:'non-UI branch omitted: '+node.attrs.name});
    const rect = rectOf(node);
    for (let i = rect.m_Children.length - 1; i >= 0; i--) {
      const child = byRect.get(rect.m_Children[i]?.fileID);
      if (!child || rect.m_Children[i].guid !== undefined || rectOf(child).m_Father.fileID !== rect.$fileID)
        fail('inconsistent child ' + i + ' on ' + node.id);
      pending.push({ node: child, parent: node.id, order: i, underWorld:world });
    }
  }
  if (seen.size !== byRect.size) fail('unreachable nodes');
  return { nodes };
}

// resolvePrefab(guid) synchronously returns the source YAML or undefined.
// Each read owns its expansion cache. The caller may reuse the GUID index.
// Optional guid identifies the input asset for cycle checks. Pass the file
// stem as assetName to model Unity's imported root name. m_Name stays raw.
// Optional fieldTypes[scriptGuid][field] = 'int[]' decodes packed integers.
// Supplying onUnusedOverride(diagnostic) opts into reporting stale property
// and removal records instead of rejecting them. Structural errors still fail.
export function readPrefab(text, options = {}) {
  return expandPrefab(text, options, project);
}
