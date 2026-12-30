const PREF_KEY = new Set(['fileID', 'guid']);

const scalar = (s, key) => {
  const t = s.trim();
  if (t === '') return '';
  if (t.startsWith('"') && t.endsWith('"') && t.length >= 2)
    try { return JSON.parse(t); } catch {
      try { return JSON.parse(t.replace(/\n/g, '\\n')); } catch { return t.slice(1, -1); }
    }
  if (t.startsWith("'") && t.endsWith("'") && t.length >= 2)
    return t.slice(1, -1).replaceAll("''", "'");
  if (PREF_KEY.has(key)) return t;
  if (/^-?\d+$/.test(t)) { const n = Number(t); if (Number.isSafeInteger(n)) return n; }
  else if (/^-?(\d+\.\d*|\.\d+|\d+)([eE][+-]?\d+)?$/.test(t)) return Number(t);
  if (t === 'null' || t === '~' || t === 'Null' || t === 'NULL') return null;
  if (t === 'true' || t === 'True' || t === 'TRUE') return true;
  if (t === 'false' || t === 'False' || t === 'FALSE') return false;
  return t;
};

const flow = (text, key) => {
  const t = text.trim();
  if (t === '{}') return {};
  if (t === '[]') return [];
  if (t.startsWith('{') && t.endsWith('}')) {
    const inner = t.slice(1, -1).trim();
    const out = {};
    if (inner === '') return out;
    for (const part of split(inner)) {
      const i = part.indexOf(':');
      if (i === -1) { out[part.trim()] = ''; continue; }
      const k = part.slice(0, i).trim();
      const v = part.slice(i + 1).trim();
      out[k] = atom(v, k);
    }
    return out;
  }
  if (t.startsWith('[') && t.endsWith(']')) {
    const inner = t.slice(1, -1).trim();
    return inner === '' ? [] : split(inner).map(p => atom(p, key));
  }
  return scalar(t, key);
};

const isQuotedClosed = s => {
  const q = s[0];
  if (q !== '"' && q !== "'") return true;
  for (let i = 1; i < s.length; i++) {
    if (q === '"' && s[i] === '\\') { i++; continue; }
    if (q === "'" && s[i] === "'" && s[i + 1] === "'") { i++; continue; }
    if (s[i] === q) return true;
  }
  return false;
};

const split = inner => {
  const parts = [];
  let depth = 0, cur = '', q = null;
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (q) {
      cur += ch;
      if (q === '"' && ch === '\\' && i + 1 < inner.length) { cur += inner[++i]; continue; }
      if (q === "'" && ch === "'" && inner[i + 1] === "'") { cur += inner[++i]; continue; }
      if (ch === q) q = null;
      continue;
    }
    if (ch === '"' || ch === "'") { q = ch; cur += ch; continue; }
    if (ch === '{' || ch === '[') depth++;
    if (ch === '}' || ch === ']') depth--;
    if (ch === ',' && depth === 0) { parts.push(cur); cur = ''; continue; }
    cur += ch;
  }
  parts.push(cur);
  return parts.map(p => p.trim()).filter(p => p !== '');
};

const atom = (v, key) => {
  const t = v.trim();
  if (t.startsWith('{') || t.startsWith('[')) return flow(t, key);
  return scalar(t, key);
};

const indent = line => {
  let n = 0;
  while (n < line.length && line[n] === ' ') n++;
  return n;
};

const parseMap = (lines, i, base, key, obj) => {
  while (i < lines.length) {
    const line = lines[i];
    if (line.trim() === '') { i++; continue; }
    const ind = indent(line);
    if (ind < base) break;
    const body = line.slice(ind);
    if (body.startsWith('- ')) {
      i++;
      continue;
    }
    if (body === '-') { i++; continue; }
    const m = /^([^:]+):\s*(.*)$/.exec(body);
    if (!m) { i++; continue; }
    const k = m[1].trim(), rest = m[2];
    if (rest !== '') {
      let val = rest.trim();
      const isFlow = val.startsWith('{') || val.startsWith('[');
      const isQuoted = val.startsWith('"') || val.startsWith("'");
      if (!isFlow && !isQuoted) {
        let j = i + 1, cont = '';
        while (j < lines.length && lines[j].trim() !== '' && indent(lines[j]) > ind) {
          cont += ' ' + lines[j].trim(); j++;
        }
        if (cont !== '') { val += cont; i = j - 1; }
      } else if (isQuoted && !isQuotedClosed(val)) {
        let j = i + 1;
        while (j < lines.length && !isQuotedClosed(val)) {
          if (lines[j].trim() === '') { val += '\n'; j++; continue; }
          if (indent(lines[j]) <= ind) break;
          val += ' ' + lines[j].trim();
          j++;
        }
        i = j - 1;
      }
      obj[k] = atom(val, k);
      i++;
      continue;
    }
    const sub = parseValue(lines, i + 1, ind, k);
    obj[k] = sub.v;
    i = sub.i;
  }
  return { v: obj, i };
};

const seqMapEntry = rt => {
  if (rt[0] === '"' || rt[0] === "'") {
    const q = rt[0];
    for (let k = 1; k < rt.length; k++) {
      if (q === '"' && rt[k] === '\\') { k++; continue; }
      if (q === "'" && rt[k] === "'" && rt[k + 1] === "'") { k++; continue; }
      if (rt[k] === q) {
        const cm = /^\s*:(?:\s+(.*)|)$/.exec(rt.slice(k + 1));
        return cm ? [scalar(rt.slice(0, k + 1), ''), cm[1] ?? ''] : null;
      }
    }
    return null;
  }
  const m = /^([^:]+):(?:\s+(.*)|)$/.exec(rt);
  return m ? [m[1].trim(), m[2] ?? ''] : null;
};

const parseSeq = (lines, i, base, key) => {
  const arr = [];
  while (i < lines.length) {
    const line = lines[i];
    if (line.trim() === '') { i++; continue; }
    const ind = indent(line);
    if (ind < base || !line.slice(ind).startsWith('-')) break;
    const body = line.slice(ind);
    const rest = body.slice(1);
    if (rest.trim() === '') {
      let j = i + 1;
      while (j < lines.length && lines[j].trim() === '') j++;
      if (j < lines.length && indent(lines[j]) > ind) {
        const sub = parseValue(lines, j, ind, key);
        arr.push(sub.v); i = sub.i;
      } else {
        arr.push(''); i = j;
      }
      continue;
    }
    const rt = rest.trim();
    if (rt.startsWith('{') || rt.startsWith('[')) { arr.push(atom(rt, key)); i++; continue; }
    const entry = seqMapEntry(rt);
    if (entry) {
      const obj = {};
      const [k, v] = entry;
      if (v !== '') obj[k] = atom(v, k);
      else {
        const sub = parseValue(lines, i + 1, ind + 2, k);
        obj[k] = sub.v; i = sub.i;
        const sub2 = parseMap(lines, i, ind + 2, k, obj);
        i = sub2.i; arr.push(obj); continue;
      }
      const sub = parseMap(lines, i + 1, ind + 2, k, obj);
      i = sub.i; arr.push(obj); continue;
    }
    arr.push(atom(rest.trim(), key));
    i++;
  }
  return { v: arr, i };
};

const parseValue = (lines, i, parentInd, key) => {
  let j = i;
  while (j < lines.length && lines[j].trim() === '') j++;
  if (j >= lines.length) return { v: '', i: j };
  const ind = indent(lines[j]);
  const b = lines[j].slice(ind);
  if (ind === parentInd && (b === '-' || b.startsWith('- '))) return parseSeq(lines, j, ind, key);
  if (ind <= parentInd) return { v: '', i };
  if (b.startsWith('-')) return parseSeq(lines, j, ind, key);
  return parseMap(lines, j, ind, key, {});
};

const parseObject = (lines, i) => {
  const header = lines[i];
  const m = /^--- !u!(\d+) &(-?\d+)( stripped)?\s*$/.exec(header.trim());
  if (!m) throw new Error(`invalid unity yaml object header: ${header}`);
  const doc = { fileID: m[2], classId: Number(m[1]), typeName: '', stripped: m[3] !== undefined, members: {} };
  i++;
  while (i < lines.length && lines[i].trim() === '') i++;
  if (i >= lines.length) return { doc, i };
  const tm = /^([A-Za-z_][A-Za-z0-9_]*):\s*$/.exec(lines[i].trim());
  if (tm) { doc.typeName = tm[1]; i++; }
  const sub = parseMap(lines, i, 2, '', doc.members);
  doc.members = sub.v;
  return { doc, i: sub.i };
};

export function parseUnityYaml(text) {
  const lines = text.split(/\r?\n/);
  const out = [];
  let i = 0;
  while (i < lines.length) {
    if (lines[i].trimStart().startsWith('--- !u!')) {
      const { doc, i: ni } = parseObject(lines, i);
      out.push(doc);
      i = ni;
      continue;
    }
    i++;
  }
  return out;
}

const isUnityRef = v =>
  v != null && typeof v === 'object' && !Array.isArray(v) && 'fileID' in v
  && Object.keys(v).every(k => ['fileID', 'guid', 'type'].includes(k));

export function mapUnityRefs(value, transform, isRef = isUnityRef, copy = true) {
  if (!value || typeof value !== 'object') return value;
  if (isRef(value)) return transform(value);
  const out = copy ? (Array.isArray(value) ? value.slice() : { ...value }) : value;
  for (const key of Object.keys(value)) out[key] = mapUnityRefs(value[key], transform, isRef, copy);
  return out;
}

export const unityRefs = value => mapUnityRefs(value, v => {
  const out = { $ref: v.fileID === 0 || v.fileID === '0' ? null : `${v.fileID}` };
  if (v.guid !== undefined) { out.guid = `${v.guid}`; out.type = v.type ?? 3; }
  return out;
});
