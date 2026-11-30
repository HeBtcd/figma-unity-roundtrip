// Rule rows: the one format policy is written in. Total and domain-free.
//
// A row is four strings [key, field, target, property]. A table is a list of rows; a request
// carries an ordered list of tables (earlier outranks later) or a single flat table.
//
//   target ::= 'none' | family ':' address | address        (a bare address uses the default family)
//
// Backends own the families: `families` maps a family name to a predicate that accepts its
// addresses. This parser never interprets an address. A row it cannot accept becomes a fault,
// never an exception, and never a write target.
//
// Shapes: a whole row has field '' and property ''. A field row has both non-empty. A reference
// row has field '' and a property: it writes a reference to the node's own counterpart.
// A field without a property is malformed. 'none' is only meaningful on a whole row.

const isStr = x => typeof x === 'string';
const FAMILY = /^([a-z][a-z0-9-]*):(.*)$/s;

export const NONE = 'none';

export const tablesOf = input => {
  const xs = Array.isArray(input) ? input : [];
  return xs.length && xs.every(t => Array.isArray(t) && (t.length === 0 || Array.isArray(t[0]))) ? xs : [xs];
};

export const targetOf = (text, families, fallback) => {
  if (!isStr(text) || text === '') return { fault: 'empty target' };
  if (text === NONE) return { none: true };
  const m = FAMILY.exec(text);
  const [family, address] = m ? [m[1], m[2]] : [fallback, text];
  if (!Object.hasOwn(families, family)) return { fault: `no backend for family '${family}'` };
  if (!families[family](address)) return { fault: `not a ${family} address` };
  return { family, address };
};

// → { rows: [{ key, field, property, table, target: { none } | { family, address }, raw }], faults }
export const parseRows = (input, families, fallback) => {
  const rows = [], faults = [];
  tablesOf(input).forEach((table, t) => (Array.isArray(table) ? table : []).forEach(raw => {
    const bad = reason => faults.push({ kind: 'bad-row', table: t, row: raw, reason });
    if (!Array.isArray(raw) || raw.length !== 4 || !raw.every(isStr)) return bad('a row is four strings [key, field, target, property]');
    const [key, field, text, property] = raw;
    if (key === '') return bad('empty key');
    if (field !== '' && property === '') return bad('a field row needs a property');
    const target = targetOf(text, families, fallback);
    if (target.fault) return bad(target.fault);
    if (target.none && (field !== '' || property !== '')) return bad("'none' only applies to a whole row");
    rows.push({ key, field, property, table: t, target, raw });
  }));
  return { rows, faults };
};
