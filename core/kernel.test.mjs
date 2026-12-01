// Ownership (Ax6, SPEC I-K1/I-K7) through the real command: rows matched through a generic name
// write only targets the system owns: objects it generated (`made`, bound by a specific pair row)
// or whose record still matches the pairing. A hand-paired object is never written that way.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { dispatch } from '../shell/cli.mjs';

const OBJ = `GlobalObjectId_V1-2-${'a'.repeat(32)}-100-0`;
const typeRow = ['TEXT', 'name', 'type:1', 'm_Name'];

const world = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'f2u-own-'));
  const project = path.join(dir, 'proj'), work = path.join(dir, 'work'), doc = path.join(dir, 'design.json');
  fs.mkdirSync(path.join(project, 'Assets'), { recursive: true });
  fs.mkdirSync(work, { recursive: true });
  const at = { m00: 1, m01: 0, m02: 0, m10: 0, m11: 1, m12: 0 };
  fs.writeFileSync(doc, JSON.stringify({ _origin: { fileKey: 'OWN' }, document: { id: '0:0', type: 'DOCUMENT', name: 'Doc', children: [
    { id: '0:1', type: 'CANVAS', name: 'Page', children: [
      { id: '1:2', type: 'TEXT', name: 'Label', visible: true, size: { x: 10, y: 20 }, transform: at, textData: { characters: 'hi' }, children: [] }] }] } }));
  const typeWrites = ({ pairs, records = [], made = [] }) => {
    const a = dispatch({ command: 'sync', project, work, docs: [doc], pairs, records, made, objects: { [OBJ]: { parent: null, comps: [] } }, refresh: true });
    assert.equal(a.ok, true, a.error);
    return a.leaves.filter(l => l.declared[0] === 'TEXT' && l.pair[2] === OBJ).map(l => l.pair[3]);
  };
  return { typeWrites, done: () => fs.rmSync(dir, { recursive: true, force: true }) };
};

test('a generated object (made, bound by a specific pair row) takes generic type rows', () => {
  const w = world();
  try {
    assert.deepEqual(w.typeWrites({ pairs: [[['OWN;1:2', '', OBJ, ''], typeRow]], made: [OBJ] }), ['m_Name']);
  } finally { w.done(); }
});

test('an object whose record still matches the pairing is owned', () => {
  const w = world();
  try {
    assert.deepEqual(w.typeWrites({ pairs: [[typeRow]], records: [['OWN;1:2', '', OBJ, '']] }), ['m_Name']);
  } finally { w.done(); }
});

test('a hand-paired object is not owned: no record and not made, so generic type rows never write it', () => {
  const w = world();
  try {
    assert.deepEqual(w.typeWrites({ pairs: [[['OWN;1:2', '', OBJ, ''], typeRow]] }), []);
    // `made` alone is not ownership: a specific pair row must bind the node to the generated object.
    assert.deepEqual(w.typeWrites({ pairs: [[typeRow]], made: [OBJ] }), []);
  } finally { w.done(); }
});
