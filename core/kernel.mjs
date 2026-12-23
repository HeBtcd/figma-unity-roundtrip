// One mapping invocation. Project code chooses the roles and relationships;
// composition validates the forest, references and complete winning effects.
import { compose, forestOf, isObj, keyOf } from './composition.mjs';

class Rejection extends Error {}

export function check(condition, code = 'LINK') {
  if (!condition) throw new Rejection(code);
}

export const node = (key, name, fields, children) => ({ key, name, fields, children });
export const ref = (id, part) => ({ $ref: part === undefined ? { id } : { id, part } });

function uniqueIndex(records, field) {
  const index = new Map();
  for (const item of records) {
    const id = item?.[field];
    check(keyOf(id) && !index.has(id), 'IDENTITY');
    index.set(id, item);
  }
  return index;
}

function reader(records) {
  const byId = uniqueIndex(records, 'id');
  return (id, part, parent) => {
    const found = byId.get(id);
    check(found && (part == null || Object.hasOwn(found.parts ?? {}, part)));
    if (parent !== undefined) check(found.parent === parent);
    return found;
  };
}

// Lower a tree without teaching project code how to number children or write
// individual fields. Flat recipes retain sibling order, compact snapshots use
// preorder so they can be consumed directly without a second traversal.
export function lowerTree(root, describe, { preorder = false } = {}) {
  const keys = new Set(), fragments = [];
  function visit(source, parent, position) {
    const { key, attrs, parts = {}, children, needs } = describe(source);
    check(keyOf(key) && !keys.has(key), 'IDENTITY');
    keys.add(key);
    check(isObj(attrs) && isObj(parts) && (children === undefined || Array.isArray(children)), 'SOURCE');
    const writes = Object.entries(attrs).map(([attr, set]) => ({ id: key, attr, set }));
    for (const [part, values] of Object.entries(parts)) {
      check(isObj(values), 'SOURCE');
      for (const [attr, set] of Object.entries(values)) writes.push({ id: key, part, attr, set });
    }
    const shape = { id: key, parent, order: preorder ? fragments.length : position, parts: Object.keys(parts) };
    const fragment = { nodes: [shape], writes };
    if (needs !== undefined) fragment.needs = needs;
    fragments.push(fragment);
    children?.forEach((child, i) => visit(child, key, i));
  }
  visit(root, null, 0);
  return fragments;
}

// For targets with physical aliases pass these raw fragments directly to
// planFragments, before ANY slot arbitration takes place.
export function fragmentsOf(root, direction = 'forward') {
  const reverse = direction === 'reverse';
  check(reverse || direction === 'forward', 'SOURCE');
  return lowerTree(root, decl => {
    const { key, name, fields, children } = decl ?? {};
    check(typeof name === 'string' && isObj(fields), 'SOURCE');
    if (!reverse) return { key, attrs: { name }, parts: fields, children };
    check(!Object.hasOwn(fields, 'name') && !Object.hasOwn(fields, 'children'), 'SOURCE');
    const attrs = { name, ...fields };
    if (children !== undefined) attrs.children = [];
    return { key, attrs, children };
  }, { preorder: true });
}

// Both profiles use this materializer. The caller chooses the endpoint fields
// and whether leaf nodes carry an explicit empty children array.
export function rootsOf(tree, project = n => ({ id: n.id, ...n.attrs, children: [] })) {
  const byId = new Map(tree.nodes.map(n => [n.id, project(n)]));
  const roots = [];
  for (const { id, parent } of tree.nodes) {
    const dest = parent === null ? roots : byId.get(parent).children;
    dest.push(byId.get(id));
  }
  return roots;
}

const scalar = v => typeof v === 'string' || typeof v === 'boolean' || Number.isFinite(v);

// In a complete snapshot each key has exactly one physical owner. Record
// aliases, inherited fields and explicit clears belong to planFragments.
function edits(fragments, previous, claims, overrides) {
  const fields = new Map(), locked = new Set();
  const address = (key, field) => JSON.stringify([key, field]);
  for (const { writes } of fragments) {
    for (const w of writes) {
      if (!w.part || !scalar(w.set)) continue;
      const path = address(w.id, w.part + '.' + w.attr);
      check(!fields.has(path), 'TARGET');
      fields.set(path, w);
      w.rank = [1, 0]; // Any explicit override outranks the default.
    }
  }
  for (const { key, field } of claims) {
    const w = fields.get(address(key, field));
    const parts = previous.get(key)?.parts;
    check(w && parts && Object.hasOwn(parts, w.part) && Object.hasOwn(parts[w.part] ?? {}, w.attr), 'ORPHAN');
    const value = parts[w.part][w.attr];
    check(scalar(value) && typeof value === typeof w.set, 'ORPHAN');
    w.set = value;
    locked.add(w);
  }
  const writes = [];
  for (const { key, field, rank, value } of overrides) {
    const w = fields.get(address(key, field));
    check(w && Number.isInteger(rank) && scalar(value) && typeof value === typeof w.set, 'TARGET');
    if (!locked.has(w)) writes.push({ ...w, rank: [0, rank], set: value });
  }
  if (writes.length) fragments.push({ writes });
}

function snapshot(tree, previous, manual) {
  const idOf = key => previous.get(key)?.id ?? key;
  function bind(value) {
    if (Array.isArray(value)) return value.map(bind);
    if (!isObj(value)) return value;
    if (Object.hasOwn(value, '$ref') && Object.keys(value).length === 1) {
      const { id, part } = value.$ref;
      // A part reference retains the selector; a plain node reference is an ID.
      return part === undefined ? idOf(id) : { id: idOf(id), part };
    }
    return Object.fromEntries(Object.entries(value).map(([key, v]) => [key, bind(v)]));
  }
  const result = tree.nodes.map(({ id: key, parent, attrs, parts }) => ({
    key, id: idOf(key), parent: parent === null ? null : idOf(parent), name: attrs.name, parts: bind(parts),
  }));
  for (const item of manual) result.push(item);
  uniqueIndex(result, 'key');
  uniqueIndex(result, 'id');
  const faults = [];
  forestOf(result, 'snapshot', faults);
  check(!faults.length, 'ORPHAN');
  return result;
}

// The flat recipe API retains its detailed report, including needs and clears.
export const translateFragments = (source, recipe, environment = {}) => compose(recipe(source, environment));

export function translate(mapping, input) {
  try {
    const { source, direction, policy, old = [], claims = [], overrides = [],
      isManual = row => row.key.startsWith('manual/') } = input;
    const forward = direction === 'forward';
    check(forward || direction === 'reverse', 'SOURCE');
    check(Array.isArray(old) && Array.isArray(claims) && Array.isArray(overrides), 'SOURCE');
    check(forward || (!old.length && !claims.length && !overrides.length), 'TARGET');
    const previous = uniqueIndex(old, 'key');
    const occupied = uniqueIndex(old, 'id');
    const manual = old.filter(isManual);
    for (const item of manual) previous.delete(item.key);
    const loss = [];
    const result = translateFragments(source, data => {
      const plan = mapping(data, { policy, loss, read: forward ? null : reader(data) });
      const fragments = fragmentsOf(plan, direction);
      // A newly generated key must never take over a removed object's ID.
      for (const { nodes: [{ id }] } of fragments) {
        if (!previous.has(id)) check(!occupied.has(id), 'IDENTITY');
      }
      if (claims.length || overrides.length) edits(fragments, previous, claims, overrides);
      return fragments;
    });
    if (!result.tree) {
      const kind = result.faults[0]?.kind;
      check(false, kind === 'conflict' ? 'CONFLICT' : kind === 'unpaired-ref' ? 'LINK' : 'SOURCE');
    }
    if (!forward) return { tree: rootsOf(result.tree, n => n.attrs)[0], loss };
    return { nodes: snapshot(result.tree, previous, manual), loss };
  } catch (e) {
    if (!(e instanceof Rejection)) throw e;
    return { error: e.message };
  }
}
