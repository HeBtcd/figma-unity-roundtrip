#!/usr/bin/env node
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { provisionShells } from './provision-sim-shell.mjs';

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const UNITY = process.env.UNITY_BIN;
const ADAPTER = process.env.F2U_ADAPTER || path.resolve(ROOT, 'node_modules', 'figma-adapter', 'translator', 'translator.bundle.mjs');
const FIXTURE_DIR = process.env.F2U_FIXTURE_DIR;
const FIXTURE_DOC = process.env.F2U_FIXTURE_DOC || (FIXTURE_DIR ? path.join(FIXTURE_DIR, 'fixture.zip') : null);
const SRC_RULES = process.env.F2U_FIXTURE_RULES || (FIXTURE_DIR ? path.join(FIXTURE_DIR, 'rules.json') : null);
const DOC_RULES = process.env.F2U_DOC_RULES || (FIXTURE_DIR ? path.join(FIXTURE_DIR, 'doc-rules.json') : null);
const ISO_ROOT = path.join(ROOT, '.work', 'sim-isolation');
if (!UNITY || !FIXTURE_DOC || !SRC_RULES || !DOC_RULES) {
  throw new Error('Set UNITY_BIN and F2U_FIXTURE_DOC, F2U_FIXTURE_RULES, F2U_DOC_RULES (or F2U_FIXTURE_DIR) to run check-sim-isolation.mjs');
}

const sha256 = p => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const centerOf = rect => [
  Math.round((rect.x + rect.width * 0.5) * 10) / 10,
  Math.round((rect.y + rect.height * 0.5) * 10) / 10,
];

class ChannelClient {
  constructor(shard, name) {
    this.shard = shard;
    this.name = name;
    this.inPath = path.join(shard.channelDir, 'in.jsonl');
    this.outPath = path.join(shard.channelDir, 'out.jsonl');
    this.logPath = path.join(shard.projectDir, 'unity-isolation.log');
    this.nextId = 1;
    this.seen = 0;
    this.proc = null;
    this.exited = false;
  }

  start(rectStr) {
    fs.rmSync(this.shard.channelDir, { recursive: true, force: true });
    fs.mkdirSync(this.shard.channelDir, { recursive: true });
    this.proc = spawn(UNITY, [
      '-batchmode',
      '-projectPath', this.shard.projectDir,
      '-executeMethod', 'F2U.SimulatorBridge.RoundtripSimulatorHost.StartFromCommandLine',
      '-logFile', this.logPath,
    ], {
      env: {
        ...process.env,
        F2U_ADAPTER: ADAPTER,
        F2U_SIMULATOR_DOC: this.shard.docPath,
        F2U_SIMULATOR_RULES: this.shard.rulePaths.join(';'),
        F2U_SIMULATOR_WINDOW_RECT: rectStr,
      },
      stdio: 'ignore',
    });
    this.proc.on('exit', () => { this.exited = true; });
  }

  async send(req, timeoutMs = 30000) {
    const id = this.nextId++;
    fs.appendFileSync(this.inPath, JSON.stringify({ id, ...req }) + '\n', 'utf8');
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (fs.existsSync(this.outPath)) {
        const lines = fs.readFileSync(this.outPath, 'utf8').split(/\r?\n/).filter(Boolean);
        while (this.seen < lines.length) {
          const entry = JSON.parse(lines[this.seen++]);
          if (entry.id === id) return entry.result;
        }
      }
      await sleep(50);
    }
    throw new Error(`[${this.name}] timed out waiting for ${req.op} (id=${id})`);
  }

  async waitReady(timeoutMs = 120000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (this.exited) throw new Error(`[${this.name}] Unity exited prematurely. Log: ${this.logPath}`);
      try {
        const res = await this.send({ op: 'find', name: 'f2u-root' }, 5000);
        const d = res.data?.els?.[0]?.data;
        if (d && d.busy === false && d.totalCount === 2635) return d;
      } catch {
        // still booting
      }
      await sleep(800);
    }
    throw new Error(`[${this.name}] timed out waiting for RoundtripWindow ready. Log: ${this.logPath}`);
  }

  stop() {
    if (this.proc?.pid && !this.exited) {
      spawnSync('taskkill', ['/PID', String(this.proc.pid), '/T', '/F'], { stdio: 'ignore' });
    }
  }
}

const INTERACTIVE_TYPES = new Set([
  'Button', 'Toggle', 'ToolbarMenu', 'ToolbarButton', 'ToolbarToggle', 'ToolbarSearchField',
]);
const ROOT_NAMED_SECTIONS = new Set(['f2u-topbar', 'f2u-tree-pane', 'f2u-batch-bar']);

function assertAllInteractiveNamed(snapshotEls, label) {
  const byAt = new Map(snapshotEls.map(e => [e.at, e]));
  const underNamedRoot = at => {
    const parts = at ? at.split('.') : [];
    for (let len = parts.length; len >= 1; len--) {
      const anc = byAt.get(parts.slice(0, len).join('.'));
      if (anc && ROOT_NAMED_SECTIONS.has(anc.name)) return true;
    }
    return false;
  };
  const unnamed = snapshotEls.filter(e =>
    e.visible
    && e.display === 'Flex'
    && INTERACTIVE_TYPES.has(e.type)
    && underNamedRoot(e.at)
    && !e.cls.some(c => c.startsWith('unity-') && (c.includes('__') || c === 'unity-text-input'))
    && !e.name);
  assert.equal(
    unnamed.length,
    0,
    `[${label}] found unnamed interactive controls: ${JSON.stringify(unnamed.map(e => ({ at: e.at, type: e.type, cls: e.cls })))}`,
  );
}

const srcRulesHash = sha256(SRC_RULES);
const srcDocRuleHash = sha256(DOC_RULES);

const seedLib = path.join(ROOT, '.work', 'sim-shells', 'smoke', 'Library');
const shards = provisionShells({
  out: ISO_ROOT,
  instances: 2,
  name: 'iso',
  seedLibrary: fs.existsSync(seedLib) ? seedLib : null,
  fixtureDoc: FIXTURE_DOC,
  fixtureRules: [SRC_RULES, DOC_RULES],
  clean: true,
});

const aDocRulePath = path.join(shards[0].projectDir, 'Assets', 'Roundtrip', path.basename(DOC_RULES));
const bDocRulePath = path.join(shards[1].projectDir, 'Assets', 'Roundtrip', path.basename(DOC_RULES));
const bRuleHashBefore = sha256(bDocRulePath);

const clientA = new ChannelClient(shards[0], 'shard-A');
const clientB = new ChannelClient(shards[1], 'shard-B');

try {
  clientA.start('40,40,1200,760');
  clientB.start('80,80,1200,760');

  const [readyA, readyB] = await Promise.all([clientA.waitReady(), clientB.waitReady()]);
  console.log('Both Unity shards ready concurrently:', JSON.stringify({ A: readyA.totalCount, B: readyB.totalCount }));

  // 1. Named interactive control gate on live snapshot
  const [snapA, snapB] = await Promise.all([
    clientA.send({ op: 'snapshot', includeElements: true }),
    clientB.send({ op: 'snapshot', includeElements: true }),
  ]);
  assertAllInteractiveNamed(snapA.data.els, 'shard-A');
  assertAllInteractiveNamed(snapB.data.els, 'shard-B');
  console.log('Unnamed interactive control check passed on both shards (0 unnamed).');

  // 2. Concurrent mutually conflicting actions
  const [filterA, filterB] = await Promise.all([
    clientA.send({ op: 'find', name: 'f2u-tree-filter' }),
    clientB.send({ op: 'find', name: 'f2u-tree-filter' }),
  ]);

  await Promise.all([
    clientA.send({ op: 'menu', at: filterA.data.els[0].at, item: 'Excluded' }),
    clientB.send({ op: 'menu', at: filterB.data.els[0].at, item: 'Unpaired' }),
  ]);

  // Trigger a real rule mutation + Save in A while resizing differently in A and B
  const listA = (await clientA.send({ op: 'find', name: 'f2u-tree-list' })).data.els[0].worldBound;
  const rowsA = (await clientA.send({ op: 'find', name: 'f2u-tree-row' })).data.els.filter(r =>
    r.visible && r.display === 'Flex' && r.worldBound.height > 4
    && r.worldBound.y >= listA.y + 4 && (r.worldBound.y + r.worldBound.height) <= listA.y + listA.height - 4);
  const exclRowA = rowsA[0];
  await clientA.send({ op: 'event', at: '', type: 'move', point: centerOf(exclRowA.worldBound) });
  const exclBtnA = (await clientA.send({ op: 'find', under: exclRowA.at, name: 'f2u-row-exclude' })).data.els[0];
  assert.equal(exclBtnA.display, 'Flex');
  await clientA.send({ op: 'event', at: exclBtnA.at, type: 'click' });

  // Wait for A's pendingRuleFiles === 1 while B selects a row and resizes
  let rootAAfterEdit = null;
  for (let i = 0; i < 40; i++) {
    rootAAfterEdit = (await clientA.send({ op: 'find', name: 'f2u-root' })).data.els[0].data;
    if (!rootAAfterEdit.busy && rootAAfterEdit.pendingRuleFiles > 0) break;
    await sleep(100);
  }
  assert.ok(rootAAfterEdit.pendingRuleFiles >= 1, `Expected shard-A pendingRuleFiles >= 1, got ${JSON.stringify(rootAAfterEdit)}`);

  // In B: click a tree row and resize B differently from A
  const listB = (await clientB.send({ op: 'find', name: 'f2u-tree-list' })).data.els[0].worldBound;
  const rowsB = (await clientB.send({ op: 'find', name: 'f2u-tree-row' })).data.els.filter(r =>
    r.visible && r.display === 'Flex' && r.worldBound.height > 4
    && r.worldBound.y >= listB.y + 4 && (r.worldBound.y + r.worldBound.height) <= listB.y + listB.height - 4);
  assert.ok(rowsB.length >= 1, 'Expected at least 1 Unpaired row in shard-B');

  const [saveBtnA, rszA, rszB, clickB] = await Promise.all([
    clientA.send({ op: 'find', name: 'f2u-top-save' }),
    clientA.send({ op: 'resize', width: 460, height: 700 }),
    clientB.send({ op: 'resize', width: 1200, height: 760 }),
    clientB.send({ op: 'event', at: '', type: 'click', point: centerOf(rowsB[0].worldBound) }),
  ]);
  assert.equal(rszA.data.windowRect.width, 460);
  assert.equal(rszB.data.windowRect.width, 1200);
  assert.equal(clickB.ok, true);

  // Save pending rule edit on shard A and wait for Save + Reload to settle
  await clientA.send({ op: 'event', at: saveBtnA.data.els[0].at, type: 'click' });
  let dA = null;
  for (let i = 0; i < 60; i++) {
    dA = (await clientA.send({ op: 'find', name: 'f2u-root' })).data.els[0].data;
    if (!dA.busy && dA.pendingRuleFiles === 0) break;
    await sleep(100);
  }

  const finalB = await clientB.send({ op: 'find', name: 'f2u-root' });
  const dB = finalB.data.els[0].data;

  // 3. Zero cross-contamination assertions
  assert.equal(dA.pendingRuleFiles, 0, 'shard-A pendingRuleFiles should flush to 0 after Save');
  assert.equal(dB.pendingRuleFiles, 0, 'shard-B must have 0 pendingRuleFiles');
  assert.equal(dB.selectedCount, 1, 'shard-B must keep its own selectedCount=1');
  assert.equal(dA.selectedCount, 0, 'shard-A must keep its own selectedCount=0');
  assert.notEqual(dA.shownCount, dB.shownCount, `Filters must stay isolated: A=${dA.shownCount}, B=${dB.shownCount}`);

  // Verify A mutated its own file on disk, while B and source files remained byte-identical
  assert.notEqual(sha256(aDocRulePath), srcDocRuleHash, 'shard-A rule copy should reflect A save');
  assert.equal(sha256(bDocRulePath), bRuleHashBefore, 'shard-B rule copy must be untouched');
  assert.equal(sha256(SRC_RULES), srcRulesHash, 'Source rules file must be untouched');
  assert.equal(sha256(DOC_RULES), srcDocRuleHash, 'Source doc rules file must be untouched');

  console.log('ISOLATION VERIFIED:', JSON.stringify({
    shardA: { shownCount: dA.shownCount, selectedCount: dA.selectedCount, pending: dA.pendingRuleFiles, width: 460 },
    shardB: { shownCount: dB.shownCount, selectedCount: dB.selectedCount, pending: dB.pendingRuleFiles, width: 1200 },
  }));
} finally {
  clientA.stop();
  clientB.stop();
}
