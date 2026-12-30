// Shared declaration validation, forest construction and slot arbitration.
export { arr, byCanon, declarations, forestOf, isObj, isStr, keyOf, lexLess, sameRank };

const isStr = x => typeof x === 'string';
const isObj = x => x != null && typeof x === 'object' && !Array.isArray(x);
const arr = x => (Array.isArray(x) ? x : []);
function sortKeys(v) {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (!isObj(v)) return v;
  const obj = Object.create(null);
  for (const key of Object.keys(v).sort()) obj[key] = sortKeys(v[key]);
  return obj;
}
export const canon = v => JSON.stringify(sortKeys(v));
// Large documents can produce many equivalent diagnostics. Canonicalize each
// entry once, retaining the input order for equal keys and the original values.
const byCanon = xs => {
  const items = [...xs];
  if (items.length < 2) return items;
  return items.map(value => ({ value, key: canon(value) }))
    .sort((a, b) => a.key < b.key ? -1 : a.key > b.key ? 1 : 0)
    .map(item => item.value);
};
const lexLess = (a, b) => a[0] < b[0] || (a[0] === b[0] && a[1] < b[1]);
const sameRank = (a, b) => a[0] === b[0] && a[1] === b[1];


const forestOf = (raw, side, faults) => {
  const count = new Map();
  for (const n of arr(raw)) if (isObj(n) && isStr(n.id)) count.set(n.id, (count.get(n.id) ?? 0) + 1);
  const byId = new Map();
  for (const n of arr(raw)) {
    if (!isObj(n) || !isStr(n.id)) { faults.push({ kind: 'malformed', side }); continue; }
    if (count.get(n.id) > 1) { if (!byId.has(n.id)) faults.push({ kind: 'duplicate', side, node: n.id }); byId.set(n.id, null); continue; }
    byId.set(n.id, n);
  }
  for (const [id, n] of byId) if (n === null) byId.delete(id);
  const kids = new Map([...byId.keys()].map(id => [id, []]));
  const roots = [];
  for (const n of byId.values()) {
    if (n.parent == null) roots.push(n.id);
    else if (kids.has(n.parent)) kids.get(n.parent).push(n.id);
    else faults.push({ kind: 'dangling', side, node: n.id });
  }
  const live = new Set();
  const stack = [...roots];
  while (stack.length) { const id = stack.pop(); live.add(id); stack.push(...kids.get(id)); }
  for (const id of byId.keys()) if (!live.has(id) && byId.get(id).parent != null && byId.has(byId.get(id).parent))
    faults.push({ kind: 'unreachable', side, node: id });
  const nodes = new Map();
  for (const id of live) {
    const n = byId.get(id);
    nodes.set(id, { raw: n, id, parent: n.parent ?? null, order: typeof n.order === 'number' ? n.order : 0, kids: kids.get(id).filter(k => live.has(k)) });
  }
  for (const n of nodes.values()) n.kids.sort((a, b) => nodes.get(a).order - nodes.get(b).order);
  return nodes;
};

// Fresh tree construction. Rules may read the whole input, but exchange only
// declarations and complete effects. No source or target vocabulary here.
const keyOf = v => isStr(v) && v.length > 0;

export class Rejection extends Error {}

export function check(condition, code = 'LINK') {
  if (!condition) throw new Rejection(code);
}

// A nested tree has unique keys. Preserve sibling order by default or
// number all nodes in preorder when the flat result needs traversal order.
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

// Allocate every node before connecting edges. A child may sort before its parent.
export function rootsOf(tree, project = n => ({ id: n.id, ...n.attrs, children: [] })) {
  const byId = new Map(tree.nodes.map(n => [n.id, project(n)]));
  const roots = [];
  for (const { id, parent } of tree.nodes) {
    const dest = parent === null ? roots : byId.get(parent).children;
    dest.push(byId.get(id));
  }
  return roots;
}

const validPath = p => Array.isArray(p) && p.length === 2 && isStr(p[0]) && isStr(p[1]);
const jsonData = v => v == null ? v === null
  : Array.isArray(v) ? Array.from(v).every(jsonData)
  : isObj(v) ? (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null)
    && Object.values(v).every(jsonData)
  : isStr(v) || typeof v === 'boolean' || Number.isFinite(v);

// Fragments are bags, not ordered programs. Node order is explicit data.
// An incomplete result never exposes an applicable partial tree.
function declarations(fragments) {
  const faults = [], needs = new Set(), skeleton = new Map(), writes = [];
  if (!Array.isArray(fragments)) throw new TypeError('expected a fragment array');
  for (const f of fragments) {
    if (!isObj(f) || !['nodes', 'writes', 'needs', 'faults'].every(k => !(k in f) || Array.isArray(f[k])))
      throw new TypeError('invalid fragment');
    for (const x of arr(f.needs)) needs.add(x);
    for (const x of arr(f.faults)) faults.push(x);
    for (const n of arr(f.nodes)) {
      if (!keyOf(n?.id) || (n.parent != null && !keyOf(n.parent)) ||
          !Number.isFinite(n.order ?? 0) || !Array.isArray(n.parts ?? []) || !Array.from(n.parts ?? []).every(keyOf)) {
        faults.push({ kind: 'malformed', side: 'declaration' });
        continue;
      }
      const { id } = n, parent = n.parent ?? null, order = n.order ?? 0;
      if (!skeleton.has(id)) skeleton.set(id, { id, parents: new Set(), orders: new Set(), parts: new Set() });
      const node = skeleton.get(id);
      node.parents.add(parent);
      node.orders.add(order);
      for (const p of n.parts ?? []) node.parts.add(p);
    }
    for (const w of arr(f.writes)) writes.push(w);
  }
  const nodes = [];
  for (const n of skeleton.values()) {
    if (n.parents.size !== 1 || n.orders.size !== 1) {
      faults.push({ kind: 'conflict', side: 'structure', node: n.id, parents: byCanon([...n.parents]), orders: byCanon([...n.orders]) });
      continue;
    }
    nodes.push({ id: n.id, parent: [...n.parents][0], order: [...n.orders][0], attrs: {},
      parts: Object.fromEntries([...n.parts].sort().map(p => [p, {}])) });
  }
  const forest = forestOf(nodes, 'target', faults);
  const addressable = a => isObj(a) && forest.has(a.id)
    && (a.part === undefined || (keyOf(a.part) && Object.hasOwn(forest.get(a.id).raw.parts, a.part)));
  const refsValid = v => Array.isArray(v) ? v.every(refsValid) : !isObj(v) ? true
    : Object.hasOwn(v, '$ref') && Object.keys(v).length === 1
      ? addressable(v.$ref) : Object.values(v).every(refsValid);
  const candidates = [];
  for (const w of writes) {
    const rank = w?.rank ?? [0, 0];
    const origins = w?.origins ?? [[w?.id, w?.attr]];
    if (!keyOf(w?.attr) || !Array.isArray(rank) || rank.length !== 2 || !Array.from(rank).every(Number.isFinite)
        || !Array.isArray(origins) || !origins.length || !Array.from(origins).every(validPath)
        || (Object.hasOwn(w, 'unset') && typeof w.unset !== 'boolean')
        || (Object.hasOwn(w, 'set') === (w.unset === true)) || (w.unset !== true && !jsonData(w.set))) {
      faults.push({ kind: 'malformed', side: 'write' });
      continue;
    }
    if (!addressable(w)) {
      faults.push({ kind: 'dangling', side: 'write', node: w.id, part: w.part ?? null, attr: w.attr });
      continue;
    }
    if (!refsValid(w.set)) {
      faults.push({ kind: 'unpaired-ref', node: w.id, attr: w.attr });
      continue;
    }
    const target = w.part === undefined ? { seed: w.id } : { seed: w.id, part: w.part };
    candidates.push({ target, attr: w.attr, rank, origins, intent: w.unset ? 'unset' : { set: JSON.parse(canon(w.set)) } });
  }
  nodes.sort((a, b) => a.order - b.order || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return { nodes, forest, candidates, faults, needs };
}

export const translateFragments = (source, recipe, environment = {}) => compose(recipe(source, environment));

export function compose(fragments) {
  const { nodes, forest, candidates, faults, needs } = declarations(fragments);
  const resolved = resolveSlots(candidates);
  for (const f of resolved.faults) faults.push(f);
  const report = { ...resolved, faults: byCanon(faults), needs: [...needs].sort() };
  if (faults.length || needs.size) return { ...report, tree: null };
  for (const { target: { seed, part }, attr, v } of resolved.puts) {
    const node = forest.get(seed).raw;
    Object.defineProperty(part === undefined ? node.attrs : node.parts[part], attr,
      { value: v, enumerable: true, configurable: true, writable: true });
  }
  return { ...report, tree: { nodes } };
}

// Batches form a bag. Repeated rows are observable in both winners and diagnostics.
export const joinSlots = (...batches) => batches.flat();

// Input is already bound and authorized. Each candidate has target, attr,
// rank [name index, table index], intent ('unset' or {set: effect}), and
// by [source, field] or origins (a list of such pairs for a computed effect).
// The effect must contain everything needed for equality at the target.
export function* rankSlots(candidates) {
  const slots = new Map();
  for (const c of candidates) {
    const key = canon([c.target, c.attr]);
    if (!slots.has(key)) slots.set(key, []);
    slots.get(key).push(c);
  }
  for (const cands of slots.values()) {
    const { target, attr } = cands[0];
    const active = cands.filter(c => !c.fromInherited);
    const pool = active.length ? active : cands;
    const best = pool.reduce((b, c) => (lexLess(c.rank, b) ? c.rank : b), pool[0].rank);
    const top = pool.filter(c => sameRank(c.rank, best));
    yield { target, attr, cands, active, best, top };
  }
}

export function resolveSlots(candidates, evaluate) {
  const originsOf = c => c.origins ?? [c.by];
  const puts = [], clears = [], suppressed = [], faults = [];
  for (const { target, attr, cands, active, best, top } of rankSlots(candidates)) {
    const topBy = top.length === 1 && !top[0].origins ? [top[0].by] : byCanon(top.flatMap(originsOf));
    for (const l of cands) {
      const inherited = l.fromInherited && active.length;
      if (!inherited && sameRank(l.rank, best)) continue;
      for (const [source, field] of originsOf(l)) {
        const info = { source, attr: field, target, tattr: attr, rank: l.rank };
        suppressed.push(inherited
          ? { kind: 'inherited', ...info }
          : { kind: 'shadowed', ...info, winnerRank: best, by: topBy });
      }
    }
    let intent = top[0].intent;
    if (top.length > 1) {
      const intents = top.map(c => evaluate ? evaluate(c) : c.intent);
      if (new Set(intents.map(canon)).size > 1) {
        faults.push({ kind: 'conflict', slot: { target, attr } });
        continue;
      }
      intent = intents[0];
    }
    if (intent === 'unset') clears.push({ target, attr, by: topBy });
    else puts.push({ target, attr, v: intent.set, by: topBy });
  }

  return { puts: byCanon(puts), clears: byCanon(clears), suppressed: byCanon(suppressed), faults: byCanon(faults) };
}
