import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const idOf = guid => typeof guid === 'string' ? guid
  : guid?.sessionID !== undefined && guid.localID !== undefined ? `${guid.sessionID}:${guid.localID}` : undefined;
const pathOf = override => (override.guidPath?.guids ?? []).map(idOf).join(';');
const walk = function* (node) {
  yield node;
  for (const child of node.children ?? []) yield* walk(child);
};

// Old compact plugin files recorded the SLOT property but omitted its assigned
// content ID. The local .fig copy stores that ID in the property's varValue.
export function restoreExportSlots(snapshot, localCopy) {
  const original = new Map(Array.from(walk(localCopy.document), n => [n.id, n]));
  const exported = [...walk(snapshot.document)];
  const present = new Map(exported.map(n => [n.id, n]));
  const sourceKey = localCopy._origin?.fileKey ?? localCopy._fig?.meta?.file_key;
  if (sourceKey && snapshot._origin?.fileKey && sourceKey !== snapshot._origin.fileKey)
    throw new Error('The local copy and plugin snapshot have different file keys');
  const sourceName = localCopy._fig?.meta?.file_name;
  if (sourceName && snapshot._origin?.rootName && sourceName !== snapshot._origin.rootName)
    throw new Error('The local copy and plugin snapshot have different document names');
  const keyById = new Map();
  for (const n of exported) {
    const keys = [
      ...Object.keys(n.componentProperties ?? {}),
      ...Object.keys(n.componentPropertyDefinitions ?? {}),
      ...Object.values(n.componentPropertyReferences ?? {}),
    ];
    for (const key of keys) {
      if (typeof key === 'string' && key.includes('#')) keyById.set(key.split('#').pop(), key);
    }
  }
  for (const id of snapshot._origin?.selection ?? []) {
    const node = present.get(id), source = original.get(id);
    if (!source || !node || node.name !== source.name || node.type !== source.type)
      throw new Error(`Local copy does not match selected node ${id} in the plugin snapshot`);
  }

  const slots = { ...snapshot.slotContents };
  const dependencies = [];
  const pending = [];
  const reserve = id => {
    if (slots[id]) return;
    const source = original.get(id);
    if (!source?.isSlotContent) throw new Error(`Missing assigned slot content ${id} in the local copy`);
    slots[id] = structuredClone(source);
    pending.push(slots[id]);
  };
  const addAssignments = (destination, source, allProperties) => {
    for (const assignment of source.componentPropAssignments ?? []) {
      const key = keyById.get(idOf(assignment.defID)) ?? idOf(assignment.defID);
      const slotId = idOf(assignment.varValue?.value?.slotContentIdValue?.guid);
      if (slotId) {
        reserve(slotId);
        (destination.componentProperties ??= {})[key] = {
          ...destination.componentProperties?.[key], type: 'SLOT', value: slotId,
        };
      } else if (allProperties) {
        const raw = assignment.value ?? {};
        const value = raw.boolValue ?? raw.textValue?.characters ?? idOf(raw.guidValue);
        if (value !== undefined && value !== null) {
          const type = raw.boolValue !== undefined ? 'BOOLEAN' : raw.textValue ? 'TEXT' : 'INSTANCE_SWAP';
          const alias = idOf(assignment.varValue?.value?.alias?.guid);
          (destination.componentProperties ??= {})[key] = {
            type, value, ...(alias ? { boundVariables: { value: { type: 'VARIABLE_ALIAS', id: `VariableID:${alias}` } } } : {}),
          };
        }
      }
    }
  };
  const enrich = (node, source, fromLocal) => {
    if (!source || node.type !== 'INSTANCE') return;
    if (fromLocal) {
      delete node.componentPropAssignments;
      node.componentProperties = {};
    }
    addAssignments(node, source, fromLocal);
    for (const patch of source.symbolData?.symbolOverrides ?? []) {
      if (!patch.componentPropAssignments?.some(a => fromLocal || a.varValue?.value?.slotContentIdValue)) continue;
      const overrides = ((node.symbolData ??= {}).symbolOverrides ??= []);
      let target = overrides.find(o => pathOf(o) === pathOf(patch));
      if (!target) overrides.push(target = { guidPath: patch.guidPath });
      if (fromLocal) delete target.componentPropAssignments;
      addAssignments(target, patch, fromLocal);
    }
  };
  for (const n of exported) enrich(n, original.get(n.id), false);

  for (let i = 0; i < pending.length; i++) {
    for (const n of walk(pending[i])) {
      enrich(n, original.get(n.id), true);
      for (const paint of [...(n.fillPaints ?? []), ...(n.strokePaints ?? [])]) {
        for (const ref of [paint.image, paint.imageThumbnail, paint.animatedImage]) {
          const hash = ref?.hash;
          if (hash && !snapshot.images?.[hash])
            throw new Error(`Restored node ${n.id} needs image ${hash}; include the local copy's corresponding image in the snapshot`);
        }
      }
      if (n.type !== 'INSTANCE') continue;
      const overrides = n.symbolData?.symbolOverrides ?? [];
      const refs = [
        n.componentId,
        ...overrides.map(o => idOf(o.overriddenSymbolID)),
        ...[n, ...overrides].flatMap(member => Object.values(member.componentProperties ?? {})
          .filter(p => p.type === 'INSTANCE_SWAP').map(p => p.value)),
      ];
      for (const id of refs) {
        if (!id || present.has(id)) continue;
        const master = original.get(id);
        if (!master) throw new Error(`Restored instance ${n.id} requires missing master ${id}`);
        const dependency = structuredClone(master);
        for (const child of walk(dependency)) present.set(child.id, child);
        dependencies.push(dependency);
        pending.push(dependency);
      }
    }
  }
  if (dependencies.length) {
    let page = snapshot.document.children.find(n => n.id === '0:dependencies');
    if (!page) snapshot.document.children.push(page = { type: 'CANVAS', name: 'Internal Only Canvas', id: '0:dependencies', children: [] });
    page.children.push(...dependencies);
  }
  snapshot.slotContents = slots;
  return snapshot;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const [snapshot, localCopy, out] = process.argv.slice(2);
  if (!out) throw new Error('Usage: node scripts/restore-export-slots.mjs <plugin.design.json> <fig2design.json> <output.design.json>');
  const read = p => JSON.parse(fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, ''));
  const result = restoreExportSlots(read(snapshot), read(localCopy));
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, JSON.stringify(result));
  console.log(`Restored ${Object.keys(result.slotContents).length} slot content trees`);
}
