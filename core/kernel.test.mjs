import test from 'node:test';
import assert from 'node:assert/strict';
import { inGenerated } from '../shell/kernel.mjs';

const ROOT = 'GlobalObjectId_V1-1-aaaa0000000000000000000000000000-1001-0';
const MEMBER = 'GlobalObjectId_V1-1-aaaa0000000000000000000000000000-2002-0';
const PLAIN = 'GlobalObjectId_V1-1-aaaa0000000000000000000000000000-3003-0';

test('generated objects pass the gate directly', () => {
  const ctx = { generated: new Set([ROOT, PLAIN]) };
  assert.equal(inGenerated(ctx, ROOT), true, 'nested PrefabInstance root is generation-owned');
  assert.equal(inGenerated(ctx, PLAIN), true, 'plain generated GameObject is generation-owned');
});

test('internal prefab members never pass, regardless of ancestry', () => {
  const ctx = { generated: new Set([ROOT]) };
  assert.equal(inGenerated(ctx, MEMBER), false, 'member of a spawned instance is encapsulated');
  assert.equal(inGenerated(ctx, null), false);
  assert.equal(inGenerated(ctx, undefined), false);
});

test('hand-paired pre-existing objects do not pass', () => {
  const ctx = { generated: new Set() };
  assert.equal(inGenerated(ctx, ROOT), false);
});
