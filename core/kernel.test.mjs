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
    assert.deepEqual(w.typeWrites({ pairs: [[typeRow]], made: [OBJ] }), []);
  } finally { w.done(); }
});

test('κ place row: a node whose parent has no counterpart is created under the place it names', async () => {
  const { reconcile } = await import('../core/reconcile.mjs');
  const S = { nodes: [
    { id: 'r', parent: null, names: [{ key: 'r', reach: 'spec' }] },
    { id: 'x', parent: 'r', names: [{ key: 'x', reach: 'spec' }] },
    { id: 'y', parent: 'x', names: [{ key: 'y', reach: 'spec' }] },
    { id: 'p', parent: null, names: [{ key: 'p', reach: 'spec' }] },
    { id: 'z', parent: 'p', names: [{ key: 'z', reach: 'spec' }] },
  ] };
  const T = { nodes: [{ id: 'T' }, { id: 'P' }] };
  const out = reconcile(S, T, [[['x', '', '^T', ''], ['p', '', '=P', ''], ['z', '', '^T', '']]], { records: [] });
  const c = Object.fromEntries(out.plan.creates.map(c => [c.seed, c.parent]));
  assert.deepEqual(c.x, { node: 'T' }, 'x is placed under T');
  assert.deepEqual(c.y, { seed: 'x' }, 'its subtree follows it');
  assert.ok(out.faults.some(f => f.kind === 'unplaced' && f.source === 'r'), 'its unplaced parent is still reported');
  assert.equal(c.z, undefined, 'a place other than its parent\'s counterpart is not taken');
  assert.ok(out.faults.some(f => f.kind === 'conflict' && f.source === 'z'), 'and is a conflict');
  const dead = reconcile(S, { nodes: [], complete: true }, [[['x', '', '^T', '']]], { records: [] });
  assert.ok(dead.faults.some(f => f.kind === 'dead-target' && f.source === 'x'), 'a place that does not exist is a fault');
});

test('detachment suppresses inferred pairs and duplicate creation while allowing explicit rebinding', async () => {
  const { reconcile } = await import('./reconcile.mjs');
  const source = { nodes: [{id:'page'}, {id:'template'}, {id:'x', parent:'page', from:'template', names:[{key:'x', reach:'spec'}]}, {id:'y', parent:'page'}] };
  const target = { nodes: [{id:'P'}, {id:'M'}, {id:'X', parent:'P', from:'M'}] };
  const plan = (detached, rules = []) => reconcile(source, target, rules, {records:[['page','P'],['template','M']], detached}).plan;
  assert.ok(plan([]).pairs.some(([s,t,k]) => s==='x' && t==='X' && k==='derived'));
  const held = plan(['x']);
  assert.ok(!held.pairs.some(([s]) => s==='x'));
  assert.deepEqual(held.creates.map(c=>c.seed), ['y']);
  assert.ok(plan(['x'], [[['x','','=X','']]]).pairs.some(([s,t]) => s==='x' && t==='X'));
});
