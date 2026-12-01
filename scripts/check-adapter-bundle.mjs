#!/usr/bin/env node
// Fails when figma-adapter's committed bundle differs from what its sources build to, so the
// tests that import the bundle test the sources. Needs esbuild in <adapter>/node_modules:
//   cd figma-adapter && npm install --no-save --no-audit --no-fund esbuild@0.28.2
// Usage: node scripts/check-adapter-bundle.mjs [adapter-dir]   (default: figma-adapter)
// This file is a guard: change it only in a guard-only commit (AGENTS.md "Hard constraints").
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const adapter = path.resolve(process.argv[2] ?? 'figma-adapter');
const { BUNDLES, buildBundle } = await import(pathToFileURL(path.join(adapter, 'build', 'bundles.mjs')).href);
const text = file => fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');

let stale = 0;
for (const [name, { out }] of Object.entries(BUNDLES)) {
  const fresh = path.join(os.tmpdir(), `f2u-bundle-${name}-${process.pid}.mjs`);
  try {
    try { await buildBundle(name, fresh); }
    catch (e) { console.error(`bundle ${name}: cannot build (${e.message})`); process.exit(2); }
    const want = text(fresh).split('\n'), have = text(out).split('\n');
    const line = want.findIndex((l, i) => l !== have[i]);
    if (line < 0 && want.length === have.length) { console.log(`bundle ${name}: matches its sources`); continue; }
    stale++;
    const at = line < 0 ? Math.min(want.length, have.length) : line;
    console.error(`bundle ${name}: ${path.relative(process.cwd(), out)} is not built from its sources (first difference at line ${at + 1}).`);
    console.error(`  rebuild: cd ${path.relative(process.cwd(), adapter) || '.'} && node build/bundles.mjs, and commit the bundle with the source change.`);
  } finally {
    fs.rmSync(fresh, { force: true });
  }
}
process.exit(stale ? 1 : 0);
