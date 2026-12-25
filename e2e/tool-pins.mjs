import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const E2E = path.resolve(fileURLToPath(new URL('.', import.meta.url)));
const ROOT = path.resolve(E2E, '..');

export const ADAPTER = path.resolve(process.env.F2U_ADAPTER ||
  path.join(ROOT, 'node_modules', 'figma-adapter', 'translator', 'translator.bundle.mjs'));

export const TOOL_PINS = {
  'unity-editor-simulator': {
    url: 'https://github.com/HeBtcd/unity-editor-simulator.git',
    sha: '76a2d76ef4f1ce7094b916ed7dcfc13bea153ebc',
    sentinel: 'Editor/Core/CanonicalJson.cs',
    env: 'F2U_SIMULATOR_DIR',
  },
  stylus: {
    url: 'https://github.com/HeBtcd/stylus.git',
    sha: 'afaa951c2873c0e7a81828346ccbedafe8536c8b',
    sentinel: 'Cargo.toml',
    env: 'F2U_STYLUS_DIR',
  },
};

const run = (cmd, args) => {
  const result = spawnSync(cmd, args, { encoding: 'utf8' });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${cmd} ${args.join(' ')} failed (${result.status}): ${result.stderr}`);
  return result.stdout.trim();
};

export const toolDir = name => {
  const pin = TOOL_PINS[name];
  const override = pin?.env ? process.env[pin.env] : null;
  return override ? path.resolve(override) : path.join(ROOT, '.work', 'tools', name);
};

export function ensurePinnedTool(name) {
  const pin = TOOL_PINS[name];
  if (!pin) throw new Error(`unknown pinned tool ${name}`);
  const dir = toolDir(name);
  if (!fs.existsSync(path.join(dir, pin.sentinel))) {
    throw new Error(`${name} not provisioned at ${dir}; run node e2e/tool-pins.mjs --fetch ${name}`);
  }
  if (fs.existsSync(path.join(dir, '.git'))) {
    const head = run('git', ['-C', dir, 'rev-parse', 'HEAD']);
    if (head !== pin.sha) throw new Error(`${name} pin mismatch: ${head} (expected ${pin.sha})`);
  }
  return dir;
}

export function fetchPinnedTool(name) {
  const pin = TOOL_PINS[name];
  if (!pin) throw new Error(`unknown pinned tool ${name}`);
  const dir = toolDir(name);
  if (!fs.existsSync(path.join(dir, '.git'))) {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(path.dirname(dir), { recursive: true });
    run('git', ['clone', '--no-checkout', pin.url, dir]);
  }
  const complete = fs.existsSync(path.join(dir, pin.sentinel));
  if (!complete || run('git', ['-C', dir, 'rev-parse', 'HEAD']) !== pin.sha) {
    run('git', ['-C', dir, 'fetch', 'origin']);
    run('git', ['-C', dir, 'checkout', '--detach', pin.sha]);
    run('git', ['-C', dir, 'reset', '--hard', pin.sha]);
  }
  return ensurePinnedTool(name);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const args = process.argv.slice(2);
  if (args[0] === '--fetch') {
    const names = args.slice(1).length ? args.slice(1) : Object.keys(TOOL_PINS);
    for (const name of names) console.log(`${name}: ${fetchPinnedTool(name)}`);
  } else {
    console.error('usage: node e2e/tool-pins.mjs --fetch [tool...]');
    process.exit(2);
  }
}
