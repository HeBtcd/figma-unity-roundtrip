import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { createServer, dispatch, loadAdapter } from '../shell/cli.mjs';
import { contextOf } from '../shell/context.mjs';
import { fieldsOf } from '../shell/mu.mjs';
import { addReconcile, leavesOf, planOf, previewReconcile, syncReconcile } from '../shell/unity-sync.mjs';
import { fixture, renderDocument, stringify } from '../render/figma-render.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const templates = path.join(root, 'unity', 'Templates');
const adapter = await loadAdapter(path.join(root, 'node_modules/figma-adapter/translator/translator.bundle.mjs'));
const parent = 'GlobalObjectId_V1-2-00000000000000000000000000000000-100-0';

function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'f2u-cache-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const project = path.join(dir, 'project'), work = path.join(dir, 'work');
  fs.mkdirSync(path.join(project, 'Assets'), { recursive: true });
  fs.mkdirSync(work);
  const doc = path.join(project, 'Assets', 'default.zip');
  fs.copyFileSync(path.join(templates, 'default.zip'), doc);
  const pairs = [JSON.parse(fs.readFileSync(path.join(templates, 'default.json'), 'utf8')).pairs];
  const base = { project, work, docs: [doc], pairs, records: [], made: [] };
  const opts = { adapter, trustCache: true, rowCache: {}, unityFileCache: new Map(), planCache: new Map() };
  return { base, doc, opts, context: extra => contextOf({ ...base, ...extra }, opts) };
}

test('the field angle follows the matrix without replacing the binding cell or width and height pairs', () => {
  const bindings = [
    ['transform.m00', 'm_LocalEulerAnglesHint.z'], ['transform.m00', 'm_LocalRotation'],
    ['transform.m00', 'm_LocalScale.x'], ['size.x', 'm_SizeDelta.x'], ['size.y', 'm_SizeDelta.y'],
  ];
  const rows = bindings.map(([path, prop]) => ['FRAME', path, 'type:224', prop]);
  const leaves = rows.map(row => ({ declared: row, pair: row }));
  for (const [m00, m01, m10, m11, angle] of [
    [1, 0, 0, 1, '0°'], [-1, 0, 0, 1, '0°'],
    [0, -1, 1, 0, '-90°'], [0, 1, -1, 0, '90°'],
    [0, -1, -1, 0, '-90°'], [0.5, Math.sqrt(3) / 2, -Math.sqrt(3) / 2, 0.5, '60°'],
  ]) {
    const node = { type: 'FRAME', size: { x: 1536, y: 508 }, transform: { m00, m01, m10, m11 } };
    const fields = fieldsOf({}, { node }, leaves);
    const rotation = fields.find(f => f.path === 'transform.m00');
    assert.equal(rotation.value, m00);
    assert.equal(rotation.kind, 'rotation');
    assert.equal(rotation.displayValue, angle);
    assert.deepEqual(fields.flatMap(f => f.pairs.map(p => [f.path, p.property])), bindings);
  }
});

test('tree and fields reuse the workspace after generation, bounded by trust mode', t => {
  const { base, context, opts } = setup(t);
  const added = dispatch({ ...base, command: 'add', node: '1:2', into: parent }, { adapter });
  base.records = added.records;
  const child = added.added[0].unity;
  base.made.push(child);

  const plan = planOf(context(), null, true);
  const fields = leavesOf(context(), true);
  assert.ok(fields.out === plan.out);
  assert.ok(leavesOf(context({ made: [child] }), true) === fields);
  const strict = syncReconcile(context());
  assert.ok(strict.needs.includes(child));
  assert.deepEqual(syncReconcile(context()), strict, 'unresolved objects survive a hit');
  assert.ok(leavesOf(context()) !== fields);

  for (const extra of [
    { objects: { [child]: null } },
    { claims: [{ target: child, prop: 'm_Name', reason: 'manual' }] },
    { generated: 'Assets/Other' },
    { writtenOverrides: [['key', child, 'm_Name']] },
    { records: [] }, { pairs: [] }, { refresh: true },
  ]) {
    const before = leavesOf(context(), true);
    assert.ok(leavesOf(context(extra), true) !== before, JSON.stringify(extra));
  }
  let last = planOf(context(), null, true);
  for (let i = 0; i < 12; i++) {
    base.made[0] = parent.replace('-100-', '-' + (200 + i) + '-');
    const next = planOf(context(), null, true);
    assert.ok(next !== last && next.T.has(base.made[0]));
    last = next;
  }
  assert.ok(opts.planCache.size <= 2);
});

test('a changed prefab invalidates the generated workspace without a new row table', t => {
  const { base, context } = setup(t);
  const prefab = path.join(base.project, 'Assets', 'Box.prefab');
  for (const suffix of ['', '.meta']) fs.copyFileSync(path.join(templates, 'Box.prefab' + suffix), prefab + suffix);
  const id = 'GlobalObjectId_V1-1-5b0c2a11a11a4b0b8f2a01b0c2a11b01-1001-0';
  base.made.push(id);
  const initial = planOf(context(), null, true);
  assert.ok(initial.T.has(id));
  assert.ok(planOf(context(), null, true) === initial);
  fs.writeFileSync(prefab, fs.readFileSync(prefab, 'utf8').replaceAll('1001', '70101'));
  const changed = planOf(context(), null, true);
  assert.ok(changed !== initial && !changed.T.has(id));
});

test('preview and add leave the shared rows and scene snapshot untouched', t => {
  const { context } = setup(t);
  const ctx = context({ objects: Object.freeze({}) });
  const d = ctx.ws.sessions[0], node = d.index.byId.get('1:2');
  const rows = structuredClone(ctx.objectsOf);
  const first = previewReconcile(ctx, d, node);
  assert.equal(first.added.length, 1);
  assert.deepEqual(previewReconcile(ctx, d, node), first);
  assert.equal(addReconcile(ctx, node, parent).added.length, 1);
  assert.deepEqual(context().objectsOf, rows);
});

test('warm server responses match standalone commands when records change', t => {
  const { base } = setup(t);
  const server = createServer({ adapter });
  const added = dispatch({ ...base, command: 'add', node: '1:2', into: parent }, { adapter });
  for (const workspace of [base, { ...base, records: added.records, made: [added.added[0].unity] }, base]) {
    server.handle({ ...workspace, command: 'workspace/didChange' });
    for (const command of ['tree', 'fields', 'preview', 'sync']) {
      const req = { command, node: '1:2' };
      const expected = dispatch({ ...workspace, ...req }, { adapter });
      for (let i = 0; i < 2; i++) {
        const { epoch, ...actual } = server.handle(req);
        assert.deepEqual(actual, expected, command);
      }
    }
  }
});

test('IR reuses the resolved export and honors stamps, explicit refresh and invalidation', t => {
  const { base, doc } = setup(t);
  let reads = 0;
  const counted = { ...adapter, resolveDesign: design => { reads++; return adapter.resolveDesign(design); } };
  const server = createServer({ adapter: counted });
  server.handle({ ...base, command: 'workspace/didChange' });
  assert.ok(server.handle({ command: 'status' }).ok);
  assert.ok(server.handle({ command: 'tree' }).ok);
  const req = { command: 'render-ir', docPath: doc, frameId: '1:1' };
  const expected = dispatch(req, { adapter }).ir;
  const compare = extra => assert.deepEqual(server.handle({ ...req, ...extra }).ir, expected);
  compare();
  assert.equal(reads, 1, 'status, tree and first sketch resolve the zip only once');
  fs.utimesSync(doc, Date.now() / 1000, Date.now() / 1000 + 5);
  compare();
  assert.equal(reads, 2);
  compare({ refresh: true });
  assert.equal(reads, 3);
  server.handle({ command: 'workspace/didChange', invalidatedPaths: ['Assets/default.zip'] });
  compare();
  assert.equal(reads, 4);
});

test('target-only refresh verifies complete exports while explicit source refresh always resolves', t => {
  const { base, doc } = setup(t);
  let reads = 0;
  const counted = { ...adapter, resolveDesign: design => { reads++; return adapter.resolveDesign(design); } };
  const server = createServer({ adapter: counted });
  function change(extra = {}) { server.handle({ ...base, command: 'workspace/didChange', ...extra }); }
  function tree() {
    const { epoch, ...out } = server.handle({ command: 'tree' });
    assert.ok(out.ok, out.error);
    return out;
  }
  change();
  const first = tree();
  change({ refresh: true, verifyExports: true });
  assert.deepEqual(tree(), first);
  change({ invalidatedPaths: ['Assets/out.prefab'] });
  assert.deepEqual(tree(), first);
  assert.equal(reads, 1);
  change({ refresh: true });
  change({ refresh: true, verifyExports: true });
  assert.deepEqual(tree(), first);
  assert.equal(reads, 2);
  change({ invalidatedPaths: [doc] });
  assert.deepEqual(tree(), first);
  assert.equal(reads, 3);
  fs.utimesSync(doc, Date.now() / 1000, Date.now() / 1000 + 5);
  change({ refresh: true, verifyExports: true });
  assert.deepEqual(tree(), first);
  assert.equal(reads, 4);
  fs.rmSync(doc);
  change({ refresh: true, verifyExports: true });
  assert.equal(server.handle({ command: 'tree' }).ok, false);
});

test('IR cache stays bounded and instance expansion preserves the fixed snapshot', t => {
  const { base } = setup(t);
  const irCache = new Map(), server = createServer({ irCache });
  const sample = fixture();
  const fixed = stringify(renderDocument(sample));
  assert.equal(createHash('sha256').update(fixed).digest('hex').slice(0, 16), 'f03111389e9d6610');
  const doc = i => path.join(base.work, i + '.json');
  const read = i => assert.equal(stringify(server.handle({ command: 'render-ir', docPath: doc(i) }).ir), fixed);
  for (let i = 0; i < 9; i++) {
    fs.writeFileSync(doc(i), JSON.stringify(sample));
    if (i === 8) read(0);
    read(i);
  }
  assert.equal(irCache.size, 8);
  assert.ok(irCache.has(doc(0)) && !irCache.has(doc(1)));
});
