import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));
const tablePath = process.env.F2U_DEFAULT_RULES ?? path.join(root, '..', 'unity', 'Templates', 'default.json');
const bytes = fs.readFileSync(tablePath);
const text = bytes.toString('utf8');
const table = JSON.parse(text);
const rows = table.pairs;

const cmpRow = (a, b) => {
  for (let i = 0; i < 4; i++) if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
  return 0;
};
const rowsFor = (key, field = null) => rows.filter(r => r[0] === key && (field === null || r[1] === field));
const propsFor = (key, field) => rowsFor(key, field).map(r => r[3]);

test('SPEC 4.2: default.json is UTF-8 without BOM and keeps pairs as the last payload key', () => {
  assert.notDeepEqual([...bytes.subarray(0, 3)], [0xef, 0xbb, 0xbf], 'default.json must not start with a UTF-8 BOM');
  assert.equal(Object.prototype.hasOwnProperty.call(table, 'format'), false, 'the format key is not persisted');
  assert.equal(Object.keys(table).at(-1), 'pairs');
});

test('SPEC 4.2: every row is exactly four strings with a non-empty unity target', () => {
  assert.ok(Array.isArray(rows));
  assert.ok(rows.length > 0);
  for (const r of rows) {
    assert.ok(Array.isArray(r), `not an array: ${JSON.stringify(r)}`);
    assert.equal(r.length, 4, `wrong arity: ${JSON.stringify(r)}`);
    assert.ok(r.every(x => typeof x === 'string'), `non-string cell: ${JSON.stringify(r)}`);
    assert.notEqual(r[2], '', `empty unity target: ${JSON.stringify(r)}`);
    assert.equal((r[1] === '') === (r[3] === ''), true,
      `whole-row field/property emptiness must agree: ${JSON.stringify(r)}`);
  }
});

test('SPEC 4.1/4.2: unity targets use type grammar and MonoBehaviour rows carry script guids', () => {
  const type = /^type:(\d+)(?::([0-9a-f]{32}))?$/;
  for (const r of rows) {
    const m = type.exec(r[2]);
    assert.ok(m, `default template row target is outside table vocabulary: ${r[2]}`);
    if (m[1] === '114') assert.match(m[2] ?? '', /^[0-9a-f]{32}$/, `class 114 row lacks its script discriminator: ${r[2]}`);
  }
  assert.ok(rows.some(r => r[2] === 'type:114:fe87c0e1cc204ed48ad3b37840f39efc'), 'uGUI Image script guid is absent');
  assert.ok(rows.some(r => r[2] === 'type:114:f4688fdb7df04437aeb418b961361dc5'), 'TMP text script guid is absent');
});

test('SPEC 1/4.2: INSTANCE carries outer-frame fallback rows with zero PREFAB_* pseudo-types', () => {
  const got = rowsFor('INSTANCE').filter(r => r[1] !== '').map(r => `${r[1]}→${r[3]}`).sort();
  const want = [
    'name→m_Name',
    'size.x→m_SizeDelta.x',
    'size.y→m_SizeDelta.y',
    'transform.m00→m_LocalEulerAnglesHint.z',
    'transform.m00→m_LocalRotation',
    'transform.m00→m_LocalScale.x',
    'transform.m02→m_AnchoredPosition.x',
    'transform.m12→m_AnchoredPosition.y',
    'visible→m_IsActive',
  ].sort();
  assert.deepEqual(got, want);
  assert.deepEqual(rows.filter(r => r[0].startsWith('PREFAB_')), [], 'default.json uses native Figma types only');
});

test('SPEC 4.2: documented fan-out examples are present in default.json', () => {
  for (const key of ['FRAME', 'RECTANGLE', 'VECTOR']) {
    assert.deepEqual(new Set(propsFor(key, 'transform.m00')), new Set([
      'm_LocalEulerAnglesHint.z', 'm_LocalRotation', 'm_LocalScale.x',
    ]), `${key} rotation fan-out`);
    assert.deepEqual(new Set(propsFor(key, 'fillPaints')), new Set([
      'm_Color', 'm_Enabled', 'm_Sprite',
    ]), `${key} paint fan-out`);
  }
});

test('SPEC 4.2: TEXT preserves documented production content-slot rows', () => {
  assert.ok(rows.some(r => r[0] === 'TEXT' && r[1] === 'fillPaints' && r[3] === 'm_fontColor'));
  assert.ok(rows.some(r => r[0] === 'TEXT' && r[1] === 'fontSize' && r[3] === 'm_fontSize'));
  assert.ok(rows.some(r => r[0] === 'TEXT' && r[1] === 'fontSize' && r[3] === 'm_fontSizeBase'));
  assert.ok(rows.some(r => r[0] === 'TEXT' && r[1] === 'textData.characters' && r[3] === 'm_text'));
});

test('SPEC 4.2: table rows are deduplicated and serialized in ordinal four-column order', () => {
  const serialized = rows.map(r => JSON.stringify(r));
  assert.equal(new Set(serialized).size, serialized.length, 'duplicate rows present');
  const sorted = [...rows].sort(cmpRow);
  const first = rows.findIndex((r, i) => cmpRow(r, sorted[i]) !== 0);
  assert.equal(first, -1, first >= 0
    ? `first non-ordinal row at index ${first}: actual ${JSON.stringify(rows[first])}, expected ${JSON.stringify(sorted[first])}`
    : 'rows are ordinal');
});

test('SPEC 4.2: checked-in formatting is one row per line at four-space indent', () => {
  const rowLines = text.split(/\r?\n/).filter(line => line.startsWith('    ['));
  assert.equal(rowLines.length, rows.length, 'each pair row should occupy one four-space-indented line');
  assert.ok(rowLines.every(line => /^\s{4}\[".*"\],?$/.test(line)), 'row lines do not match canonical indentation');
});

// unity/Templates/stroke.json: the opt-in table binding rectangle strokes to F2U.FigmaStroke, a
// mirror component (needs the live-graph package). A project adds it to its rule list.
const strokeText = fs.readFileSync(path.join(root, '..', 'unity', 'Templates', 'stroke.json'), 'utf8');
const strokeRows = JSON.parse(strokeText).pairs;
const MIRRORS = ['type:114:514c65f340d84c17288acecd63342375'];

test('item 5: every row onto a mirror component names the Figma field as its property', () => {
  const onto = strokeRows.filter(r => MIRRORS.includes(r[2]) && r[1] !== '');
  assert.ok(onto.length > 0, 'no mirror rows');
  for (const r of onto) assert.equal(r[3], r[1], JSON.stringify(r));
});

test('item 5: stroke.json is a serialized rule table, and no default row targets a mirror', () => {
  assert.deepEqual([...strokeRows].sort(cmpRow), strokeRows);
  assert.equal(new Set(strokeRows.map(r => JSON.stringify(r))).size, strokeRows.length);
  assert.ok(!strokeText.startsWith('﻿'));
  assert.deepEqual(rows.filter(r => MIRRORS.includes(r[2])), [], 'default.json must not need the live-graph package');
});
