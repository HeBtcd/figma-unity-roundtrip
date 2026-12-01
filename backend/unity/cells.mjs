export const isRef = v => v != null && typeof v === 'object' && !Array.isArray(v) && '$ref' in v;
export const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
export const join = (a, b) => a === '' ? b : b === '' ? a : `${a}.${b}`;

const isLeaf = v => isRef(v) || v == null || typeof v !== 'object'
  || (!Array.isArray(v) && Object.keys(v).length === 0);

export const leaves = (v, path = '', out = []) => {
  if (isLeaf(v)) { out.push([path, v]); return out; }
  if (Array.isArray(v)) {
    out.push([join(path, 'Array.size'), v.length]);
    v.forEach((x, i) => leaves(x, join(path, `Array.data[${i}]`), out));
    return out;
  }
  for (const [k, x] of Object.entries(v)) leaves(x, join(path, k), out);
  return out;
};

export const steps = path => {
  const out = [];
  const parts = path === '' ? [] : path.split('.');
  for (let i = 0; i < parts.length; i++) {
    if (parts[i] === 'Array' && i + 1 < parts.length) {
      const m = /^data\[(\d+)\]$/.exec(parts[i + 1]);
      if (m) { out.push(+m[1]); i++; continue; }
      if (parts[i + 1] === 'size') { out.push('$size'); i++; continue; }
    }
    out.push(parts[i]);
  }
  return out;
};

export const covers = (p, x) => p === '' || x === p || x.startsWith(`${p}.`);

export const assign = (tree, path, v) => {
  const go = (t, ss) => {
    if (ss.length === 0) return v;
    const [s, ...rest] = ss;
    if (s === '$size') {
      const a = Array.isArray(t) ? [...t] : [];
      if (rest.length === 0 && typeof v === 'number') a.length = v;
      return a;
    }
    if (typeof s === 'number') {
      const a = Array.isArray(t) ? t.slice() : [];
      const x = go(a[s], rest);
      if (x === undefined) delete a[s]; else a[s] = x;
      return a;
    }
    const o = t != null && typeof t === 'object' && !Array.isArray(t) && !isRef(t) ? { ...t } : {};
    const x = go(o[s], rest);
    if (x === undefined) delete o[s]; else o[s] = x;
    return o;
  };
  return go(tree, steps(path));
};

export const explode = (file, obj, member, v, from) => member.startsWith('$')
  ? [{ file, obj, path: member, v, from }]
  : leaves(v, member).map(([path, leaf]) => ({ file, obj, path, v: leaf, from }));

const put = (root, path, v) => {
  const ss = path.startsWith('$') ? [path] : steps(path);
  let t = root;
  for (let i = 0; i < ss.length - 1; i++) {
    const s = ss[i], next = ss[i + 1];
    if (t[s] == null || typeof t[s] !== 'object' || isRef(t[s]))
      t[s] = typeof next === 'number' || next === '$size' ? [] : {};
    t = t[s];
  }
  const s = ss.at(-1);
  if (s === '$size') t.length = v; else t[s] = v;
};

export const memberOf = path => path.startsWith('$') ? path : path.split('.')[0];

export const depth = path => steps(path).length;

export const resolve = claims => {
  const sorted = claims
    .map((c, i) => ({ ...c, i, d: depth(c.path) }))
    .sort((a, b) => a.layer - b.layer || a.d - b.d || a.i - b.i);
  let tree;
  const conflicts = [];
  const last = new Map();
  for (const c of sorted) {
    const key = `${c.layer}|${c.path}`;
    const prev = last.get(key);
    if (prev !== undefined && !prev.fail && !c.fail && !same(prev.v, c.v)) conflicts.push(c.path);
    last.set(key, c);
    tree = assign(tree, c.path, c.fail ? undefined : c.v);
  }
  for (const p of conflicts) tree = assign(tree, p, undefined);
  return { tree, conflicts: [...new Set(conflicts)] };
};
