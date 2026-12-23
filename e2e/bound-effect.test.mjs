import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { dispatch } from '../shell/cli.mjs';

test('sync resolves tied rows using complete bound effects, independent of source order', t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fur-effects-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const doc = path.join(tmp, 'design.json');
  const object = 'GlobalObjectId_V1-2-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-100-0';
  const frame = (id, sign) => ({ id, type: 'FRAME', name: 'Test', visible: true, size: { x: 50, y: 40 },
    transform: { m00: 0, m01: -sign, m02: 0, m10: sign, m11: 0, m12: 0 }, children: [] });
  function run(ids, a, b, node) {
    const children = [frame('1:1', a), frame('1:2', b)];
    const document = { id: '0:0', type: 'DOCUMENT', name: 'Doc', children: [{ id: '0:1', type: 'CANVAS', name: 'Page', children }] };
    fs.writeFileSync(doc, JSON.stringify({ _origin: { fileKey: 'TEST' }, document }));
    const rows = ids.map(id => ['TEST;' + id, 'transform.m00', 'type:224', 'm_LocalRotation']);
    const pairs = [[['TEST;1:1', '', object, ''], ['TEST;1:2', '', object, ''], ...rows]];
    const objects = { [object]: { parent: null, comps: [{ cls: 224, object: '112' }] } };
    return dispatch({ command: node ? 'fields' : 'sync', node, project: tmp, work: tmp, docs: [doc], pairs, objects, refresh: true });
  }
  const ids = ['1:1', '1:2'];
  const single = run([ids[0]], 1, -1);
  assert.equal(single.leaves[0].value.m01, -1);
  for (const res of [run(ids, 1, -1), run(ids.toReversed(), 1, -1), run(ids, -1, 1)]) {
    assert.deepEqual(res.faults.map(f => f.kind), ['conflict']);
    assert.equal(res.faults[0].slot.attr, 'm_LocalRotation');
    assert.deepEqual(res.leaves, []);
    assert.deepEqual(res.ops, []);
  }
  const equal = run(ids, 1, 1);
  assert.deepEqual(equal.faults, []);
  assert.equal(equal.leaves.length, 1);
  assert.equal(equal.leaves[0].contributors.length, 2);
  assert.deepEqual(equal.leaves[0].value, single.leaves[0].value);
  assert.deepEqual(equal.ops, single.ops);
  for (const id of ids) {
    const fields = run(ids.toReversed(), 1, 1, id).fields;
    const pairs = fields.find(f => f.path === 'transform.m00').pairs;
    assert.equal(pairs.length, 1);
    assert.equal(pairs[0].unity, equal.leaves[0].pair[2]);
    assert.deepEqual(pairs[0].value, equal.leaves[0].value);
    assert.deepEqual(pairs[0].contributors, equal.leaves[0].contributors);
    assert.deepEqual([...pairs[0].declared], ['TEST;' + id, 'transform.m00', 'type:224', 'm_LocalRotation']);
  }
  const remaining = run([ids[1]], 1, 1, ids[1]).fields.find(f => f.path === 'transform.m00');
  assert.equal(remaining.pairs[0].contributors, undefined);
  assert.deepEqual(remaining.pairs[0].value, single.leaves[0].value);
});
