#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { pathToFileURL } from 'node:url';
import { contextOf, docsOf } from './context.mjs';
import { fieldsOf } from './mu.mjs';
import { DECLARATIONS } from '../frontend/figma/figma.mjs';
import { designJsonOf, documentOf } from '../frontend/figma/session.mjs';
import { renderDocument } from '../render/figma-render.mjs';
import { syncReconcile, addReconcile, treeReconcile, fieldLeavesOf, previewReconcile, componentsOf } from './unity-sync.mjs';

const adapterArgOf = argv => {
  const i = argv.indexOf('--adapter');
  if (i >= 0) {
    if (!argv[i + 1] || argv[i + 1].startsWith('--')) throw new Error('--adapter requires a module path');
    return path.resolve(argv[i + 1]);
  }
  return process.env.F2U_ADAPTER ? path.resolve(process.env.F2U_ADAPTER) : null;
};

export async function loadAdapter(explicitPath = adapterArgOf(process.argv)) {
  if (!explicitPath) return null;
  const target = path.resolve(explicitPath);
  if (!fs.existsSync(target)) throw new Error(`adapter not found: ${target}`);
  const mod = await import(pathToFileURL(target).href);
  return {
    path: target,
    fig2design: mod.fig2design,
    fig2designPath: target,
    resolveDesign: mod.resolveDesign,
  };
}

const docAt = (ctx, req) => {
  const d = ctx.ws.sessions[req.doc ?? 0];
  if (!d) throw new Error(`doc index ${req.doc} out of range`);
  return d;
};
const nodeAt = (ctx, req) => {
  const e = docAt(ctx, req).index.byId.get(req.node);
  if (!e) throw new Error(`node ${req.node} not found`);
  return e;
};

const MAX_IR_DOCS = 8;

const loadRenderDoc = (docPath, workDir, adapter, irCache) => {
  const abs = path.resolve(docPath);
  if (!fs.existsSync(abs)) throw new Error(`missing file: ${path.basename(abs)}`);
  const stamp = fs.statSync(abs).mtimeMs;
  const hit = irCache?.get(abs);
  if (hit && hit.stamp === stamp) {
    // Refresh LRU order
    irCache.delete(abs);
    irCache.set(abs, hit);
    return hit.doc;
  }
  let doc;
  if (abs.toLowerCase().endsWith('.zip')) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'f2u-render-zip-'));
    try {
      const designPath = designJsonOf(abs, tmp, adapter);
      doc = documentOf(designPath, adapter).document;
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  } else {
    doc = documentOf(abs, adapter).document;
  }
  if (irCache) {
    irCache.set(abs, { stamp, doc });
    while (irCache.size > MAX_IR_DOCS) {
      const oldest = irCache.keys().next().value;
      irCache.delete(oldest);
    }
  }
  return doc;
};

const COMMANDS = {
  status: (req, opts) => ({ docs: docsOf(contextOf(req, opts)), kinds: { figma: DECLARATIONS } }),
  tree: (req, opts) => { const ctx = contextOf(req, opts); return { nodes: treeReconcile(ctx, docAt(ctx, req)) }; },
  fields: (req, opts) => {
    const ctx = contextOf(req, opts);
    const e = nodeAt(ctx, req);
    const fl = fieldLeavesOf(ctx, e);
    const isRich = fl != null && !Array.isArray(fl);
    const leaves = isRich ? (fl.leaves ?? []) : fl;
    const extra = isRich ? fl : {};
    const out = {
      key: e.names[0].key,
      names: e.names,
      fields: fieldsOf(ctx, e, leaves, extra),
      components: extra.components ?? componentsOf(ctx, e),
    };
    if (extra.suppressed !== undefined) out.suppressed = extra.suppressed;
    if (extra.faults !== undefined) out.faults = extra.faults;
    if (extra.swap !== undefined) out.swap = extra.swap;
    if (extra.componentProps !== undefined) out.componentProps = extra.componentProps;
    if (extra.writtenOverrides !== undefined) out.writtenOverrides = extra.writtenOverrides;
    return out;
  },
  sync: (req, opts) => syncReconcile(contextOf(req, opts)),
  add: (req, opts) => { const ctx = contextOf(req, opts); return addReconcile(ctx, nodeAt(ctx, req), req.into); },
  preview: (req, opts) => { const ctx = contextOf(req, opts); return previewReconcile(ctx, docAt(ctx, req), nodeAt(ctx, req)); },
  'render-ir': (req, opts) => {
    const rawPath = req.docPath ?? (typeof req.doc === 'string' ? req.doc : req.docs?.[req.doc ?? 0]);
    if (!rawPath) throw new Error('render-ir requires docPath');
    const resolved = path.isAbsolute(rawPath) || !req.project ? rawPath : path.resolve(req.project, rawPath);
    const doc = loadRenderDoc(resolved, req.work ?? null, opts?.adapter ?? null, opts?.irCache ?? null);
    const frameId = req.frameId ?? req.node ?? null;
    return { ir: renderDocument(doc, frameId) };
  },
};

const dispatch = (req, opts = {}) => {
  const f = COMMANDS[req.command];
  if (!f) return { ok: false, error: `unknown command '${req.command}'` };
  return { ok: true, ...f(req, opts) };
};

const answer = (req, opts = {}) => {
  try { return dispatch(req, opts); }
  catch (e) {
    const error = e?.code === 'ENOENT' && e.path ? `missing file: ${path.basename(e.path)}`
      : process.env.F2U_DEBUG ? String(e?.stack ?? e) : String(e?.message ?? e);
    return { ok: false, error };
  }
};

const WORKSPACE_KEYS = ['project', 'work', 'packages', 'docs', 'pairs', 'records', 'made', 'writtenOverrides', 'generated'];

export function createServer(opts = {}) {
  const rowCache = { pairs: null, records: null, writtenOverrides: null, view: null, value: null };
  const unityFileCache = new Map();
  const planCache = new Map();
  const serverOpts = { ...opts, irCache: opts.irCache ?? new Map(), trustCache: true, rowCache, unityFileCache, planCache };
  const workspaceState = {};
  const cancelled = new Set();
  let epoch = 0;
  let pendingRefresh = false;

  const clearRowCache = () => {
    rowCache.pairs = null;
    rowCache.records = null;
    rowCache.writtenOverrides = null;
    rowCache.view = null;
    rowCache.value = null;
    planCache.clear();
  };

  const cancel = cancelId => {
    if (cancelId !== undefined && cancelId !== null) cancelled.add(cancelId);
  };

  const handle = req => {
    if (!req || typeof req !== 'object') {
      return { ok: false, epoch, error: 'bad request: expected object' };
    }
    const id = req.id;
    const cmd = req.command ?? req.method;

    if (cmd === '$/cancelRequest') {
      const targetId = req.cancelId ?? req.params?.id ?? req.targetId;
      cancel(targetId);
      if (id !== undefined) return { id, epoch, ok: true, cancelled: targetId };
      return null;
    }

    if (cmd === 'workspace/didChange') {
      for (const k of WORKSPACE_KEYS) {
        if (Object.prototype.hasOwnProperty.call(req, k)) workspaceState[k] = req[k];
      }
      clearRowCache();
      if (req.refresh === true) {
        pendingRefresh = true;
        serverOpts.irCache.clear();
        unityFileCache.clear();
      } else if (Array.isArray(req.invalidatedPaths) && req.invalidatedPaths.length > 0) {
        pendingRefresh = true;
        for (const p of req.invalidatedPaths) {
          if (typeof p !== 'string') continue;
          const abs = path.resolve(workspaceState.project ?? '.', p);
          serverOpts.irCache.delete(abs);
          serverOpts.irCache.delete(path.resolve(p));
          for (const [g, cached] of unityFileCache) {
            if (cached?.abs === abs || cached?.entry?.rel === p) unityFileCache.delete(g);
          }
        }
      }
      epoch = typeof req.epoch === 'number' && req.epoch > epoch ? req.epoch : epoch + 1;
      if (id !== undefined) return { id, epoch, ok: true };
      return null;
    }

    if (id !== undefined && cancelled.has(id)) {
      cancelled.delete(id);
      return { id, epoch, ok: false, superseded: true };
    }

    const merged = { ...workspaceState, ...req, command: cmd };
    let callOpts = serverOpts;
    if (pendingRefresh && cmd !== 'render-ir') {
      merged.refresh = true;
      pendingRefresh = false;
      callOpts = { ...serverOpts, trustCache: false };
    }

    const res = answer(merged, callOpts);

    if (id !== undefined && cancelled.has(id)) {
      cancelled.delete(id);
      return { id, epoch, ok: false, superseded: true };
    }
    return id !== undefined ? { id, epoch, ...res } : { epoch, ...res };
  };

  return {
    handle,
    cancel,
    get epoch() { return epoch; },
    get state() { return workspaceState; },
  };
}

const serve = opts => {
  const server = createServer(opts);
  const queue = [];
  let draining = false;
  let closed = false;

  const maybeExit = () => {
    if (closed && !draining && queue.length === 0) {
      process.exit(0);
    }
  };

  const drain = () => {
    if (draining) return;
    draining = true;
    const step = () => {
      if (queue.length === 0) {
        draining = false;
        maybeExit();
        return;
      }
      const req = queue.shift();
      const out = server.handle(req);
      if (out != null) process.stdout.write(`${JSON.stringify(out)}\n`);
      setImmediate(step);
    };
    setImmediate(step);
  };

  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on('line', line => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let req;
    try {
      req = JSON.parse(trimmed);
    } catch (e) {
      process.stdout.write(`${JSON.stringify({ ok: false, epoch: server.epoch, error: `bad json: ${e.message}` })}\n`);
      return;
    }
    const cmd = req?.command ?? req?.method;
    if (cmd === '$/cancelRequest') {
      // Cancel immediately so queued items are skipped before running
      const out = server.handle(req);
      if (out != null) process.stdout.write(`${JSON.stringify(out)}\n`);
      return;
    }
    queue.push(req);
    drain();
  });

  rl.on('close', () => {
    closed = true;
    maybeExit();
  });

  process.stdin.on('error', () => {
    closed = true;
    maybeExit();
  });
};

const main = async () => {
  let opts;
  try {
    opts = { adapter: await loadAdapter() };
  } catch (e) {
    process.stdout.write(`${JSON.stringify({ ok: false, error: String(e?.message ?? e) })}\n`);
    process.exit(1);
  }
  if (process.argv.includes('--serve')) {
    serve(opts);
    return;
  }
  let input = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', d => { input += d; });
  process.stdin.on('end', () => {
    let out;
    try { out = answer(JSON.parse(input), opts); }
    catch (e) { out = { ok: false, error: `bad json: ${e.message}` }; }
    process.stdout.write(`${JSON.stringify(out)}\n`);
  });
};

const isInvoked = (argv1 = process.argv[1]) => {
  if (!argv1) return false;
  let target;
  try { target = fs.realpathSync(argv1); } catch { target = path.resolve(argv1); }
  return import.meta.url === pathToFileURL(target).href;
};
if (isInvoked()) main();

export { dispatch, isInvoked };
