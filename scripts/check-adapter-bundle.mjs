#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const bundle = path.resolve(process.argv[2] ?? path.join('node_modules', 'figma-adapter', 'translator', 'translator.bundle.mjs'));
if (!fs.existsSync(bundle)) {
  console.error(`bundle missing: ${bundle}`);
  process.exit(1);
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'f2u-adapter-reloc-'));
const copy = path.join(dir, 'translator.bundle.mjs');
try {
  fs.copyFileSync(bundle, copy);
  const mod = await import(pathToFileURL(copy).href);
  if (typeof mod.resolveDesign !== 'function') {
    console.error(`bundle ${bundle}: missing resolveDesign export`);
    process.exit(1);
  }
  console.log(`bundle ${path.relative(process.cwd(), bundle) || bundle}: valid and relocatable (${fs.statSync(bundle).size} B)`);
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
