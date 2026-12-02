const isRef = v => v != null && typeof v === 'object' && !Array.isArray(v) && '$ref' in v;

const steps = path => {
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
