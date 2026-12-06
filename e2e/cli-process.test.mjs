import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const CLI = path.join(ROOT, 'shell', 'cli.mjs');
const ADAPTER = path.join(ROOT, 'node_modules', 'figma-adapter', 'translator', 'translator.bundle.mjs');
const DOC = path.join(ROOT, 'unity', 'Templates', 'default.zip');
const DEFAULT_ROWS = JSON.parse(fs.readFileSync(path.join(ROOT, 'unity', 'Templates', 'default.json'), 'utf8')).pairs;
const TMP_TEXT = 'f4688fdb7df04437aeb418b961361dc5';
const PARENT = 'GlobalObjectId_V1-2-00000000000000000000000000000000-100-0';

const cli = req => {
  const run = spawnSync(process.execPath, [CLI, '--adapter', ADAPTER], {
    cwd: ROOT,
    input: JSON.stringify(req),
    encoding: 'utf8',
  });
  assert.equal(run.error, undefined);
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stderr, '');
  const lines = run.stdout.trim().split('\n').filter(Boolean);
  assert.equal(lines.length, 1, 'cli writes exactly one JSON answer');
  return JSON.parse(lines[0]);
};

test('black-box cli process: status, tree, preview, add and sync are deterministic', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'f2u-cli-e2e-'));
  try {
    const project = path.join(dir, 'project');
    const work = path.join(dir, 'work');
    fs.mkdirSync(path.join(project, 'Assets'), { recursive: true });
    fs.mkdirSync(work, { recursive: true });
    const base = { project, work, docs: [DOC], pairs: [DEFAULT_ROWS], records: [], refresh: true };

    const status = cli({ ...base, command: 'status' });
    assert.equal(status.ok, true, status.error);
    assert.equal(status.docs.length, 1);
    assert.ok(status.docs[0].nodes > 0);
    assert.ok(status.docs[0].frames.some(f => f.id === '1:1'));

    const tree = cli({ ...base, command: 'tree' });
    assert.equal(tree.ok, true, tree.error);
    assert.deepEqual(cli({ ...base, command: 'tree' }), tree);
    assert.deepEqual(tree.nodes.slice(0, 5).map(n => n.id), ['1:1', '1:24', '1:23', '1:21', '1:22']);
    assert.ok(tree.nodes.every(n => n.names.every(x => x.reach === 'spec' || x.reach === 'gen')));

    const preview = cli({ ...base, command: 'preview', node: '1:2' });
    assert.equal(preview.ok, true, preview.error);
    assert.deepEqual(cli({ ...base, command: 'preview', node: '1:2' }), preview);
    assert.equal(preview.added.length, 1);
    assert.ok(preview.leaves.length > 0, 'preview plans writes on the generated object');

    const addRequest = { ...base, command: 'add', node: '1:2', into: PARENT };
    const added = cli(addRequest);
    assert.equal(added.ok, true, added.error);
    assert.deepEqual(cli(addRequest), added);
    assert.equal(added.added.length, 1);
    assert.equal(added.records.length, 1);
    const child = added.added[0].unity;
    assert.equal(added.records[0][2], child);

    const objects = {
      [PARENT]: { parent: null, comps: [{ cls: 224, object: 101 }] },
      [child]: { parent: PARENT, comps: [{ cls: 224, object: 102 }, { cls: 114, object: 103, script: TMP_TEXT }] },
    };
    const syncRequest = { ...base, command: 'sync', records: added.records, made: [child], objects };
    const sync = cli(syncRequest);
    assert.equal(sync.ok, true, sync.error);
    assert.deepEqual(cli(syncRequest), sync);
    assert.ok(sync.leaves.length > 0, 'sync resolves component parts and plans writes');
    assert.ok(sync.pairs.some(([s, t, via]) => s === added.records[0][0] && t === child && via === 'record'));
    assert.equal(sync.faults.filter(f => f.kind === 'missing-part').length, 0);

    const secondAdd = cli({ ...syncRequest, command: 'add', node: '1:2', into: PARENT });
    assert.equal(secondAdd.ok, false);
    assert.match(secondAdd.error, /already has a counterpart/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
