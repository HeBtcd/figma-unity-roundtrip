import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { loadPrefab, IMAGE_SCRIPT, TMP_SCRIPT } from './prefab-file.mjs';
import { ensurePinnedTool } from './tool-pins.mjs';

const E2E = path.resolve(fileURLToPath(new URL('.', import.meta.url)));
const ROOT = path.resolve(E2E, '..');
const CLI = path.join(ROOT, 'shell', 'cli.mjs');
const ADAPTER = path.join(ROOT, 'node_modules', 'figma-adapter', 'translator', 'translator.bundle.mjs');
const DOC = path.join(ROOT, 'unity', 'Templates', 'default.zip');
const BOX_GUID = '5b0c2a11a11a4b0b8f2a01b0c2a11b01';
const PARENT = `GlobalObjectId_V1-1-${BOX_GUID}-1001-0`;
const RECTANGLE_GID = `GlobalObjectId_V1-1-${BOX_GUID}-3001-0`;
const RECTANGLE_KEY = 'f2u-default-template;1:3';
const WIDTH = 640;
const HEIGHT = 360;

export const defaultRows = () => JSON.parse(fs.readFileSync(path.join(ROOT, 'unity', 'Templates', 'default.json'), 'utf8')).pairs;

export const cli = req => {
  const run = spawnSync(process.execPath, [CLI, '--adapter', ADAPTER], {
    cwd: ROOT,
    input: JSON.stringify(req),
    encoding: 'utf8',
  });
  if (run.error) throw run.error;
  if (run.status !== 0) throw new Error(`cli exited ${run.status}: ${run.stderr}`);
  const lines = run.stdout.trim().split('\n').filter(Boolean);
  if (lines.length !== 1) throw new Error('cli did not write exactly one answer');
  return JSON.parse(lines[0]);
};

export const bindRows = () => [
  [RECTANGLE_KEY, '', RECTANGLE_GID, ''],
  [RECTANGLE_KEY, 'name', 'type:1', 'm_Name'],
  [RECTANGLE_KEY, 'visible', 'type:1', 'm_IsActive'],
  [RECTANGLE_KEY, 'size.x', 'type:224', 'm_SizeDelta.x'],
  [RECTANGLE_KEY, 'size.y', 'type:224', 'm_SizeDelta.y'],
  [RECTANGLE_KEY, 'transform.m02', 'type:224', 'm_AnchoredPosition.x'],
  [RECTANGLE_KEY, 'transform.m12', 'type:224', 'm_AnchoredPosition.y'],
  [RECTANGLE_KEY, 'transform.m00', 'type:224', 'm_LocalEulerAnglesHint.z'],
  [RECTANGLE_KEY, 'transform.m00', 'type:224', 'm_LocalRotation'],
  [RECTANGLE_KEY, 'transform.m00', 'type:224', 'm_LocalScale.x'],
  [RECTANGLE_KEY, 'fillPaints', `type:114:${IMAGE_SCRIPT}`, 'm_Color'],
  [RECTANGLE_KEY, 'fillPaints', `type:114:${IMAGE_SCRIPT}`, 'm_Enabled'],
  [RECTANGLE_KEY, 'fillPaints', `type:114:${IMAGE_SCRIPT}`, 'm_Sprite'],
];

const elements = [
  { at: '0.1', name: 'closed.load', text: 'LOAD', rect: [24, 48, 132, 32], enabled: true },
  { at: '0.2', name: 'closed.generate', text: 'MAKE', rect: [24, 88, 132, 32], enabled: true },
  { at: '0.3', name: 'closed.edit', text: 'EDIT', rect: [24, 128, 132, 32], enabled: true },
  { at: '0.4', name: 'closed.bind', text: 'BIND', rect: [24, 168, 132, 32], enabled: true },
  { at: '0.5', name: 'closed.sync', text: 'SYNC', rect: [24, 208, 132, 32], enabled: true },
  { at: '0.6', name: 'closed.verify', text: 'GATE', rect: [24, 248, 132, 32], enabled: true },
  { at: '0.7', name: 'closed.host', text: 'HOST', rect: [24, 288, 132, 32], enabled: false },
];

const elementFacts = () => elements.map(e => ({
  at: e.at,
  name: e.name,
  type: 'Button',
  cls: ['unity-button', 'closed-loop-action'],
  rect: e.rect,
  visible: true,
  display: 'Flex',
  opacity: 1,
  enabled: e.enabled,
  pickingMode: 'Position',
  focusable: true,
  focused: false,
  text: e.text,
}));

export class SimulatorDriver {
  static build() {
    ensurePinnedTool('unity-editor-simulator');
    const project = path.join(E2E, 'simulator-driver', 'SimulatorDriver.csproj');
    const run = spawnSync('dotnet', ['build', project, '-c', 'Release', '--nologo'], { cwd: ROOT, encoding: 'utf8' });
    if (run.error) throw run.error;
    if (run.status !== 0) throw new Error(`simulator driver build failed: ${run.stdout}\n${run.stderr}`);
    return path.join(E2E, 'simulator-driver', 'bin', 'Release', 'net8.0', 'SimulatorDriver.dll');
  }

  constructor() {
    this.child = spawn('dotnet', [SimulatorDriver.build()], { stdio: ['pipe', 'pipe', 'pipe'] });
    this.buffer = '';
    this.waiters = [];
    this.stderr = '';
    this.child.stdout.setEncoding('utf8');
    this.child.stderr.setEncoding('utf8');
    this.child.stdout.on('data', chunk => {
      this.buffer += chunk;
      for (;;) {
        const cut = this.buffer.search(/\r?\n/);
        if (cut < 0) break;
        const line = this.buffer.slice(0, cut);
        const match = this.buffer.slice(cut).match(/^\r?\n/);
        this.buffer = this.buffer.slice(cut + match[0].length);
        if (!line) continue;
        const waiter = this.waiters.shift();
        if (waiter) waiter(JSON.parse(line));
      }
    });
    this.child.stderr.on('data', chunk => { this.stderr += chunk; });
  }

  send(envelope) {
    return new Promise((resolve, reject) => {
      this.waiters.push(answer => answer.driverError ? reject(new Error(answer.driverError)) : resolve(answer));
      this.child.stdin.write(`${JSON.stringify(envelope)}\n`, err => { if (err) reject(err); });
    });
  }

  async close() {
    this.child.stdin.end();
    await new Promise(resolve => this.child.once('close', resolve));
    if (this.stderr.trim()) throw new Error(`simulator driver stderr: ${this.stderr}`);
  }
}

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = bytes => {
  let c = 0xffffffff;
  for (const b of bytes) c = crcTable[(c ^ b) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type, data) => {
  const name = Buffer.from(type, 'ascii');
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  name.copy(out, 4);
  data.copy(out, 8);
  out.writeUInt32BE(crc32(Buffer.concat([name, data])), 8 + data.length);
  return out;
};

class Bitmap {
  constructor(width, height, color) {
    this.width = width;
    this.height = height;
    this.pixels = Buffer.alloc(width * height * 4);
    this.fillRect(0, 0, width, height, color);
  }

  fillRect(x, y, w, h, color) {
    const x0 = Math.max(0, Math.floor(x));
    const y0 = Math.max(0, Math.floor(y));
    const x1 = Math.min(this.width, Math.ceil(x + w));
    const y1 = Math.min(this.height, Math.ceil(y + h));
    for (let yy = y0; yy < y1; yy++) for (let xx = x0; xx < x1; xx++) {
      const p = (yy * this.width + xx) * 4;
      this.pixels[p] = color[0];
      this.pixels[p + 1] = color[1];
      this.pixels[p + 2] = color[2];
      this.pixels[p + 3] = 255;
    }
  }

  strokeRect(x, y, w, h, color) {
    this.fillRect(x, y, w, 1, color);
    this.fillRect(x, y + h - 1, w, 1, color);
    this.fillRect(x, y, 1, h, color);
    this.fillRect(x + w - 1, y, 1, h, color);
  }

  encodePng() {
    const stride = this.width * 4;
    const raw = Buffer.alloc((stride + 1) * this.height);
    for (let y = 0; y < this.height; y++) {
      raw[y * (stride + 1)] = 0;
      this.pixels.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
    }
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(this.width, 0);
    ihdr.writeUInt32BE(this.height, 4);
    ihdr[8] = 8;
    ihdr[9] = 6;
    return Buffer.concat([
      Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
      chunk('IHDR', ihdr),
      chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
      chunk('IEND', Buffer.alloc(0)),
    ]);
  }
}

const byteColor = color => [
  Math.max(0, Math.min(255, Math.round((color?.r ?? 1) * 255))),
  Math.max(0, Math.min(255, Math.round((color?.g ?? 1) * 255))),
  Math.max(0, Math.min(255, Math.round((color?.b ?? 1) * 255))),
];

const componentOn = (prefab, object, classId, script = null) => {
  for (const c of object.members.m_Component ?? []) {
    const doc = prefab.object(c.component?.$ref);
    if (doc?.classId !== classId) continue;
    if (script && doc.members.m_Script?.guid !== script) continue;
    return doc;
  }
  return null;
};

const drawPrefab = (bmp, prefab, phase) => {
  bmp.fillRect(190, 42, 420, 288, [32, 35, 43]);
  bmp.strokeRect(190, 42, 420, 288, [80, 88, 104]);
  bmp.fillRect(214, 64, 78, 78, [39, 43, 52]);
  bmp.strokeRect(214, 64, 78, 78, [95, 102, 118]);
  const sx = 0.65;
  const ox = 214;
  const oy = 64;
  for (const child of prefab?.childrenOfRoot() ?? []) {
    const rt = child.transform.members;
    const tmp = componentOn(prefab, child.object, 114, TMP_SCRIPT);
    const image = componentOn(prefab, child.object, 114, IMAGE_SCRIPT);
    const mono = tmp ?? image;
    const x = ox + (rt.m_AnchoredPosition?.x ?? 0) * sx;
    const y = oy + (-(rt.m_AnchoredPosition?.y ?? 0)) * sx;
    const w = Math.max(3, (rt.m_SizeDelta?.x ?? 0) * sx);
    const h = Math.max(3, (rt.m_SizeDelta?.y ?? 0) * sx);
    const paint = tmp ? mono.members.m_fontColor : mono?.members.m_Color;
    const color = byteColor(paint);
    bmp.fillRect(x, y, w, h, color);
    bmp.strokeRect(x, y, w, h, tmp ? [238, 238, 245] : [125, 171, 245]);
    if (tmp) {
      const glyphs = Math.max(1, Math.min(12, `${mono.members.m_text ?? ''}`.length));
      for (let row = 0; row < 3; row++) bmp.fillRect(x + 4, y + 6 + row * 7, Math.max(5, w - 10 - row * 9 + glyphs), 2, [32, 35, 45]);
      if (`${mono.members.m_text}` !== 'Sample Text') bmp.strokeRect(x - 2, y - 2, w + 4, h + 4, [238, 145, 45]);
    }
  }
  if (phase === 'verified') bmp.strokeRect(193, 45, 414, 282, [105, 220, 132]);
};

const drawFrame = (prefab, phase, active) => {
  const bmp = new Bitmap(WIDTH, HEIGHT, [18, 20, 25]);
  bmp.fillRect(14, 14, 158, 326, [28, 31, 38]);
  bmp.strokeRect(14, 14, 158, 326, [69, 75, 90]);
  bmp.fillRect(14, 14, 158, 20, [24, 26, 32]);
  for (const e of elements) {
    const done = phaseOrder(phase) >= phaseOrder(e.name);
    const color = !e.enabled ? [54, 48, 52] : active === e.name ? [72, 140, 104] : done ? [48, 92, 74] : [45, 69, 112];
    bmp.fillRect(e.rect[0], e.rect[1], e.rect[2], e.rect[3], color);
    bmp.strokeRect(e.rect[0], e.rect[1], e.rect[2], e.rect[3], e.enabled ? [118, 154, 204] : [142, 82, 88]);
    const bars = Math.max(2, e.text.length);
    for (let i = 0; i < bars; i++) bmp.fillRect(e.rect[0] + 12 + i * 10, e.rect[1] + 13, 6, 6, e.enabled ? [218, 225, 236] : [112, 105, 110]);
  }
  drawPrefab(bmp, prefab, phase);
  return bmp;
};

const phaseOrder = phase => ({
  initial: 0,
  'closed.load': 1,
  'closed.generate': 2,
  'closed.edit': 3,
  'closed.bind': 4,
  'closed.sync': 5,
  'closed.verify': 6,
  verified: 6,
}[phase] ?? 0);

class WalkWriter {
  constructor(dir) {
    this.dir = dir;
    this.frames = path.join(dir, 'frames');
    fs.mkdirSync(this.frames, { recursive: true });
    this.lines = [];
    this.tick = 0;
  }

  add(req, response, prefab, phase, active, targetRect = null) {
    const index = this.tick++;
    const name = `${`${index}`.padStart(6, '0')}.png`;
    fs.writeFileSync(path.join(this.frames, name), drawFrame(prefab, phase, active).encodePng());
    const answer = { ...response, tick: index };
    const geometry = {
      pixelsPerPoint: 1,
      tabOffsetY: 0,
      viewRect: { height: HEIGHT, width: WIDTH, x: 0, y: 0 },
      windowRect: { height: HEIGHT, width: WIDTH, x: 0, y: 0 },
      ...(targetRect ? { targetRect: { x: targetRect[0], y: targetRect[1], width: targetRect[2], height: targetRect[3] } } : {}),
    };
    this.lines.push(`${JSON.stringify({ protocol: 'unity-editor-simulator.walk', tick: index, req, answer, frame: { height: HEIGHT, path: `frames/${name}`, width: WIDTH }, geometry })}\n`);
  }

  finish() {
    fs.writeFileSync(path.join(this.dir, 'walk.jsonl'), this.lines.join(''), 'utf8');
  }
}

const childComponent = (prefab, gameObjectId, classId, script = null) => {
  const object = prefab.object(gameObjectId);
  return object ? componentOn(prefab, object, classId, script) : null;
};

export async function runClosedLoop({ emitDir = null, keep = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'f2u-closed-loop-'));
  const project = path.join(dir, 'project');
  const work = path.join(dir, 'work');
  fs.mkdirSync(path.join(project, 'Assets'), { recursive: true });
  fs.mkdirSync(work, { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'unity', 'Templates', 'Box.prefab'), path.join(project, 'Assets', 'Box.prefab'));
  fs.copyFileSync(path.join(ROOT, 'unity', 'Templates', 'Box.prefab.meta'), path.join(project, 'Assets', 'Box.prefab.meta'));
  const prefab = loadPrefab(path.join(project, 'Assets', 'Box.prefab'), BOX_GUID);
  const rows = defaultRows();
  const base = { project, work, docs: [DOC], pairs: [rows], records: [], refresh: true };
  const out = { dir, project, work, prefab, parent: PARENT, rectangleGid: RECTANGLE_GID };
  const driver = new SimulatorDriver();
  const walk = emitDir ? new WalkWriter(emitDir) : null;
  let requestId = 0;
  const responses = [];
  const send = async envelope => {
    const answer = await driver.send(envelope);
    responses.push(answer);
    return answer;
  };
  const record = (req, response, phase, active, rect = null) => walk?.add(req, response, prefab, phase, active, rect);
  try {
    const findReq = { id: ++requestId, op: 'find', cls: 'closed-loop-action' };
    const find = await send({ request: findReq, elements: elementFacts() });
    record(findReq, find.response, 'initial', null);
    if (find.decision !== 'answer' || find.response.data.els.length !== elements.length) throw new Error('simulator find did not enumerate the closed-loop controls');

    const click = async (name, phase, action) => {
      const element = elements.find(x => x.name === name);
      const req = { id: ++requestId, op: 'event', at: element.at, type: 'click' };
      const answer = await send({ request: req, target: { rect: element.rect, enabled: element.enabled } });
      if (answer.decision === 'admit') {
        if (!answer.effects.some(x => x.kind === 'Click')) throw new Error(`simulator click ${name} lacked a click effect`);
        await action?.();
      }
      record(req, answer.response, phase, name, element.rect);
      return answer;
    };

    await click('closed.load', 'closed.load', () => {
      out.status = cli({ ...base, command: 'status' });
      out.firstSync = cli({ ...base, command: 'sync' });
    });

    await click('closed.generate', 'closed.generate', () => {
      out.add = cli({ ...base, command: 'add', node: '1:2', into: PARENT });
      if (!out.add.ok) throw new Error(`add failed: ${out.add.error}`);
      for (const entry of out.add.added) prefab.addPlain(entry);
      prefab.save();
      out.records = out.add.records;
      out.syncAfterCreate = cli({ ...base, command: 'sync', records: out.records });
      prefab.applyLeaves(out.syncAfterCreate.leaves);
      prefab.save();
    });

    await click('closed.edit', 'closed.edit', () => {
      const textGid = out.add.added[0].unity;
      const textObjectId = textGid.match(/-(\d+)-0$/)[1];
      const mono = childComponent(prefab, textObjectId, 114, TMP_SCRIPT);
      if (!mono) throw new Error('generated TMP component missing');
      mono.members.m_text = 'Unity local edit';
      mono.members.m_fontSize = 12;
      mono.members.m_fontSizeBase = 12;
      prefab.save();
    });

    await click('closed.bind', 'closed.bind', () => {
      const entry = {
        id: 'unity-user-rectangle',
        key: 'unity-user-rectangle',
        name: 'User Rectangle',
        unity: RECTANGLE_GID,
        parent: PARENT,
        components: ['type:224', `type:114:${IMAGE_SCRIPT}`],
      };
      const made = prefab.addPlain(entry);
      const mono = made.components.find(x => x.classId === 114);
      mono.members.m_Enabled = 0;
      mono.members.m_Color = { r: 1, g: 1, b: 1, a: 1 };
      made.transform.members.m_SizeDelta = { x: 10, y: 10 };
      prefab.save();
    });

    const secondRows = [...bindRows(), ...rows];
    const secondBase = { ...base, pairs: [secondRows], records: out.records };
    await click('closed.sync', 'closed.sync', () => {
      out.secondSync = cli({ ...secondBase, command: 'sync' });
      prefab.applyLeaves(out.secondSync.leaves);
      prefab.save();
      out.digestAfterSecond = prefab.structuralDigest();
    });

    await click('closed.verify', 'closed.verify', () => {
      out.thirdSync = cli({ ...secondBase, command: 'sync' });
      prefab.applyLeaves(out.thirdSync.leaves);
      prefab.save();
      out.digestAfterThird = prefab.structuralDigest();
    });

    await click('closed.host', 'closed.verify', null);
    const releaseReq = { id: ++requestId, op: 'release' };
    const release = await send({ request: releaseReq, pressedButtons: [] });
    record(releaseReq, release.response, 'verified', null);
    out.release = release;
    walk?.finish();
    out.simulatorResponses = responses;
    out.requestCount = requestId;
    out.cleanup = () => { if (!keep) fs.rmSync(dir, { recursive: true, force: true }); };
    return out;
  } finally {
    await driver.close();
  }
}

export function assertClosedLoop(result) {
  const { prefab } = result;
  assert.equal(result.status.ok, true);
  assert.equal(result.firstSync.ok, true);
  assert.deepEqual(result.firstSync.pairs, []);
  assert.equal(result.add.ok, true);
  assert.equal(result.syncAfterCreate.ok, true);
  assert.ok(result.syncAfterCreate.pairs.some(([s, t, via]) => s === result.add.records[0][0] && t === result.add.added[0].unity && via === 'record'));
  assert.equal(result.secondSync.ok, true);
  assert.ok(result.secondSync.pairs.some(([s, t, via]) => s === RECTANGLE_KEY && t === RECTANGLE_GID && via === 'rule'));
  assert.equal(result.secondSync.faults.filter(f => f.kind === 'missing-target' || f.kind === 'missing-part').length, 0);
  assert.deepEqual(result.thirdSync, result.secondSync);
  assert.equal(result.digestAfterSecond, result.digestAfterThird);

  const textObjectId = result.add.added[0].unity.match(/-(\d+)-0$/)[1];
  const textObject = prefab.object(textObjectId);
  const textTransform = prefab.transformOfGameObject(textObjectId);
  const textMono = childComponent(prefab, textObjectId, 114, TMP_SCRIPT);
  assert.equal(textObject.members.m_Name, 'TEXT');
  assert.equal(textMono.members.m_text, 'Sample Text');
  assert.equal(textMono.members.m_fontSize, 20);
  assert.equal(textMono.members.m_fontSizeBase, 20);
  assert.equal(textMono.members.m_HorizontalAlignment, 1);
  assert.equal(textMono.members.m_VerticalAlignment, 512);
  assert.equal(textMono.members.m_enableWordWrapping, 0);
  assert.deepEqual(textMono.members.m_fontColor, { r: 0.95, g: 0.95, b: 0.98, a: 1 });
  assert.equal(textTransform.members.m_SizeDelta.x, 160);
  assert.equal(textTransform.members.m_SizeDelta.y, 48);
  assert.equal(textTransform.members.m_AnchoredPosition.x, 32);
  assert.equal(textTransform.members.m_AnchoredPosition.y, -32);

  const rectangleObject = prefab.object('3001');
  const rectangleTransform = prefab.transformOfGameObject('3001');
  const rectangleMono = childComponent(prefab, '3001', 114, IMAGE_SCRIPT);
  assert.equal(rectangleObject.members.m_Name, 'RECTANGLE');
  assert.equal(rectangleMono.members.m_Enabled, 1);
  assert.deepEqual(rectangleMono.members.m_Color, { r: 0.22, g: 0.48, b: 0.88, a: 1 });
  assert.equal(rectangleTransform.members.m_SizeDelta.x, 160);
  assert.equal(rectangleTransform.members.m_SizeDelta.y, 48);
  assert.equal(rectangleTransform.members.m_AnchoredPosition.x, 224);
  assert.equal(rectangleTransform.members.m_AnchoredPosition.y, -32);
  assert.equal(prefab.childrenOfRoot().length, 2);
  assert.equal(result.release.decision, 'admit');
  assert.ok(result.simulatorResponses.some(x => x.decision === 'refused' && x.response.refused.reason === 'disabled'));
  return true;
}

export const closedLoopConstants = { BOX_GUID, PARENT, RECTANGLE_GID, RECTANGLE_KEY, WIDTH, HEIGHT };
