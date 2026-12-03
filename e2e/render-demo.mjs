import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { runClosedLoop, assertClosedLoop } from './closed-loop.mjs';
import { ensurePinnedTool } from './tool-pins.mjs';

const E2E = path.resolve(fileURLToPath(new URL('.', import.meta.url)));
const ROOT = path.resolve(E2E, '..');
const WALK_SHA256 = 'c9f4247140ab0ce06308666d0500cd2f696fcf1100bb1ff1e5088a5ac6cbbc68';

const run = (cmd, args, options = {}) => {
  const result = spawnSync(cmd, args, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], ...options });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${cmd} ${args.join(' ')} failed (${result.status}): ${result.stderr}`);
  return result.stdout;
};
const sha256 = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const gitHead = dir => run('git', ['-C', dir, 'rev-parse', 'HEAD']).trim();

const args = process.argv.slice(2);
if (!(args.length === 0 || (args.length === 2 && args[0] === '--out-dir'))) {
  throw new Error('usage: node e2e/render-demo.mjs [--out-dir media/closed-loop]');
}
const outDir = path.resolve(ROOT, args[1] ?? 'media/closed-loop');
const stylusRoot = ensurePinnedTool('stylus');
const simulatorRoot = ensurePinnedTool('unity-editor-simulator');
const adapter = path.join(stylusRoot, 'adapters', 'walk-to-stylus', 'bin', 'walk-to-stylus.mjs');
const stylus = process.env.STYLUS_BIN ?? path.join(stylusRoot, 'target', 'release', process.platform === 'win32' ? 'stylus.exe' : 'stylus');
if (!fs.existsSync(stylus)) {
  run('cargo', ['build', '--release', '--locked', '--manifest-path', path.join(stylusRoot, 'Cargo.toml')]);
}
if (!fs.existsSync(adapter) || !fs.existsSync(stylus)) {
  throw new Error(`pinned stylus tool is incomplete at ${stylusRoot}`);
}

fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(outDir, { recursive: true });
const result = await runClosedLoop({ emitDir: outDir });
try {
  assertClosedLoop(result);
  const walk = path.join(outDir, 'walk.jsonl');
  const walkHash = sha256(walk);
  if (walkHash !== WALK_SHA256) throw new Error(`walk hash changed: ${walkHash}`);

  const pointer = path.join(outDir, 'pointer.jsonl');
  const reportPath = path.join(outDir, 'walk-report.json');
  run(process.execPath, [adapter, walk, '--coords', 'pixels', '--refused', 'move_only', '--out', pointer, '--report', reportPath]);
  const report = JSON.parse(fs.readFileSync(reportPath, 'utf8'));
  if (report.eventCount !== 7 || report.warnings.length !== 0) throw new Error(`unexpected projection report ${JSON.stringify(report)}`);

  const mp4 = path.join(outDir, 'roundtrip-closed-loop.mp4');
  const renderOut = run(stylus, [
    'render', pointer,
    '--frames', path.join(outDir, 'frames'),
    '--step-duration', '0.5',
    '--duration', '4',
    '--fps', '30',
    '--coords', 'pixels',
    '--out', mp4,
  ]);
  const summary = JSON.parse(renderOut);
  if (summary.width !== 640 || summary.height !== 360 || summary.frames !== 120) throw new Error(`unexpected render summary ${renderOut}`);

  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'f2u-demo-media-'));
  try {
    const palette = path.join(work, 'palette.png');
    const gif = path.join(outDir, 'roundtrip-closed-loop.gif');
    run('ffmpeg', ['-y', '-v', 'error', '-i', mp4, '-vf', 'fps=12,scale=320:-1:flags=lanczos,palettegen', palette]);
    run('ffmpeg', ['-y', '-v', 'error', '-i', mp4, '-i', palette, '-lavfi', 'fps=12,scale=320:-1:flags=lanczos[x];[x][1:v]paletteuse', gif]);
    const probe = JSON.parse(run('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=codec_name,width,height,nb_frames,duration', '-of', 'json', mp4]));
    const stream = probe.streams?.[0];
    if (stream?.codec_name !== 'h264' || stream.width !== 640 || stream.height !== 360 || `${stream.nb_frames}` !== '120') {
      throw new Error(`unexpected mp4 probe ${JSON.stringify(probe)}`);
    }
    const files = ['walk.jsonl', 'pointer.jsonl', 'walk-report.json', 'roundtrip-closed-loop.mp4', 'roundtrip-closed-loop.gif'];
    const frames = fs.readdirSync(path.join(outDir, 'frames')).filter(x => x.endsWith('.png')).sort();
    const manifest = {
      generatedBy: 'node e2e/render-demo.mjs',
      truthfulSubstitute: 'headless file-backed editor driven through unity-editor-simulator kernel decisions; not a real Unity Editor host',
      pins: {
        'unity-editor-simulator': gitHead(simulatorRoot),
        stylus: gitHead(stylusRoot),
      },
      structuralDigest: result.digestAfterThird,
      walkSha256: walkHash,
      files: Object.fromEntries(files.map(file => [file, { sha256: sha256(path.join(outDir, file)), bytes: fs.statSync(path.join(outDir, file)).size }])),
      frames: Object.fromEntries(frames.map(file => [`frames/${file}`, { sha256: sha256(path.join(outDir, 'frames', file)), bytes: fs.statSync(path.join(outDir, 'frames', file)).size }])),
    };
    fs.writeFileSync(path.join(outDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
    process.stdout.write(`generated ${mp4}\ngenerated ${gif}\nmanifest ${path.join(outDir, 'manifest.json')}\n`);
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
} finally {
  result.cleanup();
}
