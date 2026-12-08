#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));

function parseArgs(argv) {
  const opts = {
    out: path.join(ROOT, '.work', 'sim-shells'),
    instances: 1,
    name: 'shard',
    seedLibrary: null,
    fixtureDoc: null,
    fixtureRules: [],
    clean: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--out' && argv[i + 1]) opts.out = path.resolve(argv[++i]);
    else if (a === '--instances' && argv[i + 1]) opts.instances = Math.max(1, Number.parseInt(argv[++i], 10) || 1);
    else if (a === '--name' && argv[i + 1]) opts.name = argv[++i];
    else if (a === '--seed-library' && argv[i + 1]) opts.seedLibrary = path.resolve(argv[++i]);
    else if (a === '--fixture-doc' && argv[i + 1]) opts.fixtureDoc = path.resolve(argv[++i]);
    else if (a === '--fixture-rules' && argv[i + 1]) {
      opts.fixtureRules = argv[++i].split(/[;|]/).map(s => s.trim()).filter(Boolean).map(p => path.resolve(p));
    } else if (a === '--clean') opts.clean = true;
    else if (a === '--help' || a === '-h') {
      console.log('Usage: node scripts/provision-sim-shell.mjs [--out <dir>] [--instances N] [--name shard] [--seed-library <dir>] [--fixture-doc <zip>] [--fixture-rules <a;b>] [--clean]');
      process.exit(0);
    }
  }
  return opts;
}

const fileUri = p => `file:${path.resolve(p).replace(/\\/g, '/')}`;

function buildManifest() {
  const simDir = process.env.F2U_SIMULATOR_DIR ? path.resolve(process.env.F2U_SIMULATOR_DIR) : null;
  const graphDir = process.env.F2U_FIGMA_GRAPH_DIR ? path.resolve(process.env.F2U_FIGMA_GRAPH_DIR) : null;
  if (!simDir || !fs.existsSync(path.join(simDir, 'package.json'))) {
    throw new Error(`Missing unity-editor-simulator package; set F2U_SIMULATOR_DIR (got ${simDir ?? '<unset>'})`);
  }
  const deps = {
    'com.roundtrip': fileUri(path.join(ROOT, 'unity')),
    'com.hebtcd.editor-simulator': fileUri(simDir),
    ...(graphDir && fs.existsSync(path.join(graphDir, 'package.json')) ? { 'com.roundtrip.figma-graph': fileUri(graphDir) } : {}),
    'com.unity.textmeshpro': '3.0.6',
    'com.unity.ugui': '1.0.0',
    'com.unity.modules.imageconversion': '1.0.0',
    'com.unity.modules.imgui': '1.0.0',
    'com.unity.modules.jsonserialize': '1.0.0',
    'com.unity.modules.screencapture': '1.0.0',
    'com.unity.modules.ui': '1.0.0',
    'com.unity.modules.uielements': '1.0.0',
  };
  return JSON.stringify({ dependencies: deps }, null, 2) + '\n';
}

export function provisionShells(opts) {
  const manifestText = buildManifest();
  const shells = [];
  for (let i = 0; i < opts.instances; i++) {
    const dirName = opts.instances === 1 ? opts.name : `${opts.name}-${i}`;
    const projectDir = path.join(opts.out, dirName);
    if (opts.clean && fs.existsSync(projectDir)) {
      fs.rmSync(projectDir, { recursive: true, force: true });
    }
    fs.mkdirSync(path.join(projectDir, 'Assets', 'Roundtrip'), { recursive: true });
    fs.mkdirSync(path.join(projectDir, 'Packages'), { recursive: true });
    fs.mkdirSync(path.join(projectDir, 'ProjectSettings'), { recursive: true });

    fs.writeFileSync(path.join(projectDir, 'Packages', 'manifest.json'), manifestText, 'utf8');
    fs.writeFileSync(
      path.join(projectDir, 'ProjectSettings', 'ProjectVersion.txt'),
      'm_EditorVersion: 2022.3.54f1\n',
      'utf8',
    );

    if (opts.seedLibrary && fs.existsSync(opts.seedLibrary)) {
      const destLib = path.join(projectDir, 'Library');
      if (!fs.existsSync(destLib)) {
        fs.cpSync(opts.seedLibrary, destLib, { recursive: true });
      }
    }

    let docPath = null;
    if (opts.fixtureDoc && fs.existsSync(opts.fixtureDoc)) {
      const base = path.basename(opts.fixtureDoc);
      docPath = path.join(projectDir, 'Assets', 'Roundtrip', base);
      fs.copyFileSync(opts.fixtureDoc, docPath);
    }

    const rulePaths = [];
    for (const srcRule of opts.fixtureRules ?? []) {
      if (!fs.existsSync(srcRule)) throw new Error(`Missing fixture rule: ${srcRule}`);
      const base = path.basename(srcRule);
      const destRule = path.join(projectDir, 'Assets', 'Roundtrip', base);
      fs.copyFileSync(srcRule, destRule);
      rulePaths.push(`Assets/Roundtrip/${base}`);
    }

    const channelDir = path.join(projectDir, 'Library', 'EditorSimulator', 'roundtrip');
    shells.push({ projectDir, channelDir, docPath, rulePaths });
  }
  return shells;
}

if (import.meta.url === `file:///${process.argv[1].replace(/\\/g, '/')}`) {
  const opts = parseArgs(process.argv.slice(2));
  const shells = provisionShells(opts);
  console.log(JSON.stringify({ ok: true, shells }, null, 2));
}
