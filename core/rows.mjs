const isStr = x => typeof x === 'string';
const FAMILY = /^([a-z][a-z0-9-]*):(.*)$/s;

export const NONE = 'none';
export const PASS = 'pass';

export const tablesOf = input => {
  const xs = Array.isArray(input) ? input : [];
  return xs.length && xs.every(t => Array.isArray(t) && (t.length === 0 || Array.isArray(t[0]))) ? xs : [xs];
};

export const targetOf = (text, families, fallback) => {
  if (!isStr(text) || text === '') return { fault: 'empty target' };
  if (text === NONE) return { none: true };
  if (text === PASS) return { pass: true };
  const m = FAMILY.exec(text);
  const [family, address] = m ? [m[1], m[2]] : [fallback, text];
  if (!Object.hasOwn(families, family)) return { fault: `no backend for family '${family}'` };
  if (!families[family](address)) return { fault: `not a ${family} address` };
  return { family, address };
};

export const parseConstField = field => {
  if (typeof field !== 'string' || !field.startsWith('=')) return null;
  const raw = field.slice(1);
  try {
    const value = JSON.parse(raw);
    if (value === null || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value)) || typeof value === 'string') {
      return { ok: true, value };
    }
    return { ok: false, reason: `invalid constant '${field}'` };
  } catch {
    return { ok: false, reason: `invalid constant '${field}'` };
  }
};

export const parseRows = (input, families, fallback) => {
  const rows = [], faults = [];
  tablesOf(input).forEach((table, t) => (Array.isArray(table) ? table : []).forEach(raw => {
    const bad = reason => faults.push({ kind: 'bad-row', table: t, row: raw, reason });
    if (!Array.isArray(raw) || raw.length !== 4 || !raw.every(isStr)) return bad('a row is four strings [key, field, target, property]');
    const [key, field, text, property] = raw;
    if (key === '') return bad('empty key');
    const cst = parseConstField(field);
    if (cst && !cst.ok) return bad(cst.reason);
    if (field !== '' && property === '') return bad('a field row needs a property');
    const target = targetOf(text, families, fallback);
    if (target.fault) return bad(target.fault);
    if ((target.none || target.pass) && (field !== '' || property !== ''))
      return bad(`'${target.none ? NONE : PASS}' only applies to a whole row`);
    rows.push({ key, field, property, table: t, target, raw });
  }));
  return { rows, faults };
};

// A document may narrow one shared table without changing its priority, other
// tables, or the user's records. Match the entire row, never an asset prefix.
export function patchRows({ rows, remove = [], add = [] }, families, fallback) {
  if (![rows, remove, add].every(Array.isArray)) throw new TypeError('patch-rules expects arrays of rows');
  const key = row => JSON.stringify(row);
  const omitted = new Set(remove.map(key));
  const kept = [], removed = [], added = [];
  for (const row of rows) (omitted.has(key(row)) ? removed : kept).push(row);
  const seen = new Set(kept.map(key));
  for (const row of add) {
    const id = key(row);
    if (seen.has(id)) continue;
    seen.add(id);
    kept.push(row);
    added.push(row);
  }
  const { faults } = parseRows([kept, remove], families, fallback);
  if (faults.length) return { ok: false, rows, removed: [], added: [], faults };
  return { ok: true, rows: kept, removed, added, faults };
}
