import { relOf, rowsAt, whole } from './context.mjs';
import { isMasterType } from './model.mjs';

// A bound project prefab seals its implementation. Assigned slot contents
// are separate placements and may require their own component dependencies.
function visitSlots(e, visit) {
  if (e.node.componentPropertyReferences?.slotContentId != null) e.children.forEach(visit);
  else for (const child of e.children) visitSlots(child, visit);
}

// Unity identifies handlers that can coexist with a visual component.
// A declaration containing any replacement type keeps normal precedence.
export function additiveRule(req, rule) {
  return Array.isArray(req.additiveTypes) && rule.kind === 'types' && rule.rows.length > 0
    && rule.rows.every(row => req.additiveTypes.includes(row[2]));
}

// The regular type rules already write changed instance members and clear
// retired overrides. Promoting those rows to explicit prefab properties would
// also write inherited values. Bridge only definition-only root properties.
function rootFields(ctx, master, rule) {
  const allowed = new Set(rule.rows.map(r => r[2]));
  const replaces = rule.key && rule.key !== master.node.type && !additiveRule(ctx.req, rule);
  const slot = r => JSON.stringify([r[2], r[3]]);
  const properties = key => rowsAt(ctx, key).filter(r => r.target.family === 'type' && !whole(r));
  const covered = new Set(['INSTANCE', ...master.names.filter(n => n.at === 'component').map(n => n.key)]
    .flatMap(properties).map(slot));
  const fields = [];
  for (const row of properties(master.node.type)) {
    const [, field, type, property] = row;
    if (covered.has(slot(row)) || (replaces
      && type !== 'type:1' && type !== 'type:224' && !allowed.has(type))) continue;
    covered.add(slot(row));
    fields.push(['', field, type, property]);
  }
  return fields;
}

// Read-only preflight. Key identity, exclusions and all definitions are scoped
// to this document. An add(componentRoot) later uses the same private master.
export function planComponents(ctx, top, componentsOf, roots = [top], privateDefinitions = false) {
  const { components = [], expandedKeys = [], pairs = [] } = ctx.req;
  if (!Array.isArray(components) || !Array.isArray(expandedKeys))
    throw new TypeError('components and expandedKeys must be arrays');
  if (top.internal && !privateDefinitions) throw new Error(`node ${top.node.id} is internal to its document`);
  const expanded = new Set(expandedKeys);
  for (const table of pairs) {
    if (!Array.isArray(table?.remove)) continue;
    for (const row of table.remove) {
      if (whole(row) && /^(?:unity:)?GlobalObjectId_V1-1-/.test(row[2])
        && table.rows.some(r => r[0] === row[0] && whole(r) && r[2] === row[2])) expanded.add(row[0]);
    }
  }
  const masters = new Map();
  const definitions = new Set();
  for (const e of top.scope.all) {
    if (!isMasterType(e.node)) continue;
    definitions.add(e.node.id);
    const key = e.node.component;
    if (!masters.has(key) || (e.internal && !masters.get(key).internal)) masters.set(key, e);
  }
  const generated = new Set(ctx.req.generatedComponents);
  // An old generated member is not a binding for a replacement in this slot.
  const declarations = e => e.names.filter(n => n.at !== 'type' && !(n.key !== n.token && generated.has(n.token)))
    .flatMap(n => rowsAt(ctx, n.key)).filter(whole);
  const bound = rows => rows.some(r => r.table !== ctx.recordTable && r.target.family === 'unity');
  const inline = (e, rows) => e.names.some(n => expanded.has(n.key)) || rows.some(r => r.target.pass);
  const ordered = [], warnings = new Set(), done = new Set(), visiting = [], cyclic = new Set();
  function requireComponent(key, explicit = false) {
    if (done.has(key) || expanded.has(key) || generated.has(key) || bound(rowsAt(ctx, key).filter(whole))) return;
    const loop = visiting.indexOf(key);
    if (loop >= 0) {
      for (const item of visiting.slice(loop)) cyclic.add(item);
      warnings.add(`Recursive component dependency: ${[...visiting.slice(loop), key].join(' -> ')}`);
      return;
    }
    const master = masters.get(key);
    if (!master) {
      if (explicit) throw new Error(`Missing component definition: ${key}`);
      warnings.add(`Missing component definition: ${key}`);
      return;
    }
    const rows = declarations(master);
    if (bound(rows) || inline(master, rows) || rows.some(r => r.target.none)) return;
    visiting.push(key);
    // Definitions own all defaults, even when no live instance uses them.
    master.children.forEach(visit);
    visiting.pop();
    done.add(key);
    if (!cyclic.has(key)) {
      const setKey = master.node.componentSet;
      const rule = componentsOf(ctx, master, ctx.rowIndex);
      ordered.push({ key, ...(setKey ? { setKey } : {}), fields: rootFields(ctx, master, rule) });
    }
  }
  const seen = new Map();
  function visit(e) {
    const prior = seen.get(e.node.id);
    if (prior && prior !== e) throw new Error(`Ambiguous source member: ${e.node.id}`);
    seen.set(e.node.id, e);
    const rows = declarations(e);
    if (rows.some(r => r.target.none)) return;
    if (bound(rows) && !generated.has(e.node.component)) {
      if (e.node.type === 'INSTANCE') visitSlots(e, visit);
      return;
    }
    if (e.node.type === 'INSTANCE' && !inline(e, rows)) {
      const key = e.node.component;
      // The local ~document/node fallback is not a portable component key.
      if (key && !key.startsWith('~')) requireComponent(key);
      else if (e.node.componentId && !definitions.has(e.node.componentId))
        throw new Error(`Missing component definition: ${e.node.componentId} at ${e.node.id}`);
    }
    // A live instance can contain swaps and slot children absent from the
    // definition. They are dependencies of this placement as well.
    e.children.forEach(visit);
  }
  for (const key of components) if (key) requireComponent(key, true);
  roots.forEach(visit);
  return { components: ordered, warnings: [...warnings] };
}

const projectTemplate = (ctx, e, generated) => e.names.some(n => n.at === 'component' && n.key === n.token
  && !generated.has(n.key) && rowsAt(ctx, n.key).some(r => whole(r) && r.target.family === 'unity'));

// Keep the largest set of unchanged siblings that can stay inherited.
// Insertions do not disturb the relative order of the surrounding defaults.
function retainedMembers(live, defaults) {
  const order = new Map([...defaults.keys()].map((id, index) => [id, index]));
  const tails = [], previous = new Map();
  for (const [id, child] of live) {
    const original = defaults.get(id);
    if (!original || child.node.type !== original.node.type || child.node.component !== original.node.component) continue;
    let lo = 0, hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (order.get(tails[mid]) < order.get(id)) lo = mid + 1;
      else hi = mid;
    }
    previous.set(id, tails[lo - 1]);
    tails[lo] = id;
  }
  const retained = new Set();
  for (let id = tails.at(-1); id !== undefined; id = previous.get(id)) retained.add(id);
  return retained;
}

// Resolve identities in the two source trees, before lowering to Unity IDs.
// A component property or role may span different wrappers in two variants.
// Ambiguous keys on either side convey no identity, regardless of child order.
function replacementMembers(original, replacement, hostKey, definition) {
  const descendants = root => {
    const all = [];
    function walk(e) { all.push(e); e.children.forEach(walk); }
    root.children.forEach(walk);
    return all;
  };
  const binding = (e, token) => e.names.find(n => n.token === token)?.key;
  const member = token => e => relOf(e.names.find(n => n.token === token));
  const sourceKey = member(original.node.component), targetKey = member(replacement.node.component);
  const compact = !Array.isArray(original.node.children) && definition;
  const before = descendants(compact || original), after = descendants(replacement);
  if (!before.length || !after.length) return [];
  // Plugin snapshots may expose the semantic metadata only on the master.
  const defaults = definition && !compact ? index(descendants(definition), sourceKey) : null;
  const metadata = (e, key) => e.node[key] ?? defaults?.get(sourceKey(e))?.node[key];
  // Require unanimous, reciprocal evidence. A later signal can invalidate
  // a proposed pair but cannot win by visiting one variant first.
  const pairs = new Map(), reverse = new Map();
  function propose(map, a, b) {
    map.set(a, map.has(a) && map.get(a) !== b ? null : b);
  }
  function index(entries, identify) {
    const unique = new Map();
    for (const e of entries) {
      const key = identify(e);
      if (key) unique.set(key, unique.has(key) ? null : e);
    }
    return unique;
  }
  function join(left, right = left) {
    const targets = index(after, right);
    for (const [key, source] of index(before, left)) {
      const target = targets.get(key);
      if (!source || !target) continue;
      propose(pairs, source, target);
      propose(reverse, target, source);
    }
  }
  join(sourceKey, targetKey);
  const role = x => typeof x === 'string' && x;
  join(e => role(metadata(e, 'role')), e => role(e.node.role));
  const properties = values => {
    const refs = Object.entries(values ?? {})
      .filter(([, value]) => typeof value === 'string' && value).sort(([a], [b]) => a.localeCompare(b));
    return refs.length && JSON.stringify(refs);
  };
  join(e => properties(metadata(e, 'componentPropertyReferences')), e => properties(e.node.componentPropertyReferences));
  return [...pairs].filter(([a, b]) => {
    if (!b || reverse.get(b) !== a) return false;
    const left = role(metadata(a, 'role')), right = role(b.node.role);
    const oldRefs = properties(metadata(a, 'componentPropertyReferences')), newRefs = properties(b.node.componentPropertyReferences);
    return (!left || !right || left === right) && (!oldRefs || !newRefs || oldRefs === newRefs);
  }).map(([a, b]) => [
    compact ? binding(original, hostKey) + ';' + sourceKey(a) : binding(a, hostKey),
    binding(b, replacement.node.component),
  ]);
}

export function placementStructure(ctx, entries) {
  const generated = new Set(ctx.req?.generatedComponents);
  const expanded = new Set(), inserted = new Set(), hosts = new Map(), inherited = new Map();
  if (!generated.size) return { expanded, inserted, hosts, inherited };

  function sealed(e) {
    for (const child of e.children) {
      if (e.node.componentPropertyReferences?.slotContentId != null) visit(child);
      else {
        if (child.node.type === 'INSTANCE' && generated.has(child.node.component)) expanded.add(child);
        sealed(child);
      }
    }
  }

  // Walk the actual definition of this host, including any nested variants
  // it configured itself. Only a new placement starts a new source asset.
  function visit(e) {
    if (projectTemplate(ctx, e, generated)) return sealed(e);
    const key = e.node.component;
    const def = e.node.type === 'INSTANCE' && generated.has(key)
      && (ctx.ws.authoritative.get(key) ?? ctx.ws.internalMasters.get(key));
    if (!def) return e.children.forEach(visit);
    const host = { key, removals: [], additions: [], complete: true };
    hosts.set(e, host);
    // Older saved templates deliberately omitted some defaults. They must
    // still mount into their holes, never remove an unrelated sibling.
    const legacy = new Set(ctx.req.prefabSlots?.[key]);
    const member = x => relOf(x.names.find(n => n.token === key));
    function compare(node, original) {
      if (!Array.isArray(node.node.children) || !Array.isArray(original.node.children)) {
        if (node.children.length || original.children.length || node === e) host.complete = false;
        return;
      }
      const live = new Map(node.children.map(c => [member(c), c]));
      if (live.size !== node.children.length)
        throw new Error(`Ambiguous instance member under ${node.node.id}`);
      const defaults = new Map();
      if (!legacy.has('*' + member(original))) {
        for (const child of original.children) {
          const id = member(child);
          if (defaults.has(id)) throw new Error(`Ambiguous default member ${key}/${id}`);
          if (!legacy.has(id)) defaults.set(id, child);
        }
      }
      const retained = retainedMembers(live, defaults);
      for (const id of defaults.keys()) {
        if (retained.has(id)) continue;
        const original = defaults.get(id), replacement = live.get(id);
        const token = replacement?.node.component;
        const master = original.node.type === 'INSTANCE' && replacement?.node.type === 'INSTANCE'
          && generated.has(token) && (ctx.ws.authoritative.get(token) ?? ctx.ws.internalMasters.get(token));
        const members = master && replacementMembers(original, master, key,
          ctx.ws.authoritative.get(original.node.component) ?? ctx.ws.internalMasters.get(original.node.component));
        host.removals.push({ binding: `${key}/${id}`, replacement, members });
      }
      for (const [id, child] of live) {
        if (!retained.has(id)) {
          inserted.add(child);
          host.additions.push(child);
          visit(child);
        } else {
          inherited.set(child, e);
          if (projectTemplate(ctx, child, generated)) sealed(child);
          else compare(child, defaults.get(id));
        }
      }
    }
    compare(e, def);
  }
  for (const e of entries) if (!e.parent) visit(e);
  return { expanded, inserted, hosts, inherited };
}
