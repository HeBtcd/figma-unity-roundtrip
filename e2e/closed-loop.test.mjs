import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { runClosedLoop, assertClosedLoop } from './closed-loop.mjs';

test('simulator-driven headless closed loop edits, binds, reapplies, and reaches a structural fixpoint', async () => {
  const emitDir = fs.mkdtempSync(path.join(os.tmpdir(), 'f2u-closed-walk-'));
  const result = await runClosedLoop({ emitDir });
  try {
    assertClosedLoop(result);
    assert.equal(result.digestAfterThird, 'c64c46787699ade4f3ed1617b5d8a8813846a4791cdd21e86f00185275029e84');

    const walkPath = path.join(emitDir, 'walk.jsonl');
    const frames = fs.readdirSync(path.join(emitDir, 'frames')).filter(x => x.endsWith('.png')).sort();
    assert.equal(frames.length, 9);
    for (const frame of frames) {
      const bytes = fs.readFileSync(path.join(emitDir, 'frames', frame));
      assert.deepEqual([...bytes.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
    }
    const ticks = fs.readFileSync(walkPath, 'utf8').trim().split('\n').map(line => JSON.parse(line));
    assert.equal(ticks.length, 9);
    assert.ok(ticks.every((tick, i) => tick.protocol === 'unity-editor-simulator.walk' && tick.tick === i));
    assert.equal(ticks[7].answer.status, 'refused');
    assert.equal(ticks[7].answer.refused.reason, 'disabled');
    const walkHash = crypto.createHash('sha256').update(fs.readFileSync(walkPath)).digest('hex');
    assert.equal(walkHash, 'c9f4247140ab0ce06308666d0500cd2f696fcf1100bb1ff1e5088a5ac6cbbc68');
  } finally {
    result.cleanup();
    fs.rmSync(emitDir, { recursive: true, force: true });
  }
});
