import test from 'node:test';
import assert from 'node:assert/strict';
import { parseRows, tablesOf } from './rows.mjs';

// A toy backend: the parser must work for any family table, not only Unity's.
const FAMILIES = { obj: a => /^o\d+$/.test(a), kind: a => /^[a-z]+$/.test(a) };
const reasons = input => parseRows(input, FAMILIES, 'obj').faults.map(f => f.reason);

test('rows: whole rows, field rows, explicit and bare families, none', () => {
  const { rows, faults } = parseRows([[['k', '', 'o1', ''], ['k', 'f', 'obj:o2', 'p'], ['k', 'f', 'kind:text', 'p'], ['k', '', 'none', '']], [['j', 'f', 'o3', 'q']]], FAMILIES, 'obj');
  assert.deepEqual(faults, []);
  assert.deepEqual(rows.map(r => [r.key, r.table, r.target]), [
    ['k', 0, { family: 'obj', address: 'o1' }], ['k', 0, { family: 'obj', address: 'o2' }],
    ['k', 0, { family: 'kind', address: 'text' }], ['k', 0, { none: true }], ['j', 1, { family: 'obj', address: 'o3' }]]);
});

test('rows: every row the backend cannot address is a fault, never a target', () => {
  assert.deepEqual(reasons([[['k', 'f', 'none', 'p'], ['k', 'f', 'oops', 'p'], ['k', 'f', '', 'p'], ['k', 'f', 'noesis:Button', 'p'], ['k', 'f', 'kind:9', 'p'], ['k', 'f', 'o1', ''], ['', '', 'o1', ''], [1, 2, 3, 4], 'row', null]]), [
    "'none' only applies to a whole row", 'not a obj address', 'empty target', "no backend for family 'noesis'", 'not a kind address',
    'a field row needs a property', 'empty key',
    'a row is four strings [key, field, target, property]', 'a row is four strings [key, field, target, property]', 'a row is four strings [key, field, target, property]']);
});

test('rows: a reference row (no field, a property) is kept; none on it is not', () => {
  const { rows, faults } = parseRows([['k', '', 'o1', 'ref'], ['k', '', 'none', 'ref']], FAMILIES, 'obj');
  assert.deepEqual(rows.map(r => [r.field, r.property, r.target]), [['', 'ref', { family: 'obj', address: 'o1' }]]);
  assert.deepEqual(faults.map(f => f.reason), ["'none' only applies to a whole row"]);
});

test('rows: a flat table is one table; junk input is no tables', () => {
  assert.deepEqual(tablesOf([['k', '', 'o1', '']]), [[['k', '', 'o1', '']]]);
  for (const junk of [null, undefined, 5, 'x', {}]) assert.deepEqual(parseRows(junk, FAMILIES, 'obj').rows, []);
});
