import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const E2E = path.resolve(fileURLToPath(new URL('.', import.meta.url)));
const ROOT = path.resolve(E2E, '..');

export const TOOL_PINS = {
  'unity-editor-simulator': {
    url: 'https://github.com/HeBtcd/unity-editor-simulator.git',
    sha: 'bd953be78ca4c12ac5ada8c3a9f24719331c8e50',
    sentinel: 'Editor/Core/CanonicalJson.cs',
  },
  stylus: {
    url: 'https://github.com/HeBtcd/stylus.git',
    sha: 'c0a772bf8e423a87fb7dcee705738866e86d1252',
    sentinel: 'Cargo.toml',
  },
};

const run = (cmd, args) => {
  const result = spawnSync(cmd, args, { encoding: 'utf8' });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${cmd} ${args.join(' ')} failed (${result.status}): ${result.stderr}`);
  return result.stdout.trim();
};

export const toolDir = name => path.join(ROOT, '.work', 'tools', name);

export function ensurePinnedTool(name) {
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
  const head = run('git', ['-C', dir, 'rev-parse', 'HEAD']);
  if (head !== pin.sha) throw new Error(`${name} pin mismatch: ${head}`);
  return dir;
}
