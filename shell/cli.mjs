#!/usr/bin/env node
import { planMasters, masterFingerprint } from './master-sync.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { pathToFileURL } from 'node:url';
import { contextOf, docsOf, patchRules } from './context.mjs';
import { planComponents } from './builtin.mjs';
import { fieldsOf } from './mu.mjs';
import { DECLARATIONS } from '../frontend/figma/figma.mjs';
import { designJsonOf, documentOf } from '../frontend/figma/session.mjs';
import { renderDocument } from '../render/figma-render.mjs';
import { translateUI } from './recipes/ugui.mjs';
import { readPrefab } from './recipes/read-prefab.mjs';
import { syncReconcile, planStructures, addReconcile, treeReconcile, fieldLeavesOf, previewReconcile, componentsOf } from './unity-sync.mjs';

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

const renderStamp = file => {
  const st = fs.statSync(file, { throwIfNoEntry: false });
  return st && `${st.size}:${st.mtimeMs}:${st.ctimeMs}`;
};

const rememberRenderDoc = (cache, abs, stamp, doc) => {
  if (!cache || !stamp) return;
  cache.delete(abs);
  cache.set(abs, { stamp, doc });
  while (cache.size > MAX_IR_DOCS) cache.delete(cache.keys().next().value);
};

// The workspace already resolved each design with the same adapter. Stamp before
// opening it so a concurrent save cannot label an old document with a new stamp.
const openWorkspace = (req, opts) => {
  const stamps = opts.irCache && req.docs?.map(renderStamp);
  const ctx = contextOf(req, opts);
  if (stamps) ctx.ws.sessions.forEach(({ session }, i) => {
    rememberRenderDoc(opts.irCache, path.resolve(session.source), stamps[i], session.document);
  });
  return ctx;
};

const loadRenderDoc = (docPath, adapter, irCache, refresh) => {
  const abs = path.resolve(docPath);
  const stamp = renderStamp(abs);
  if (!stamp) throw new Error(`missing file: ${path.basename(abs)}`);
  const hit = !refresh && irCache?.get(abs);
  if (hit && hit.stamp === stamp) {
    rememberRenderDoc(irCache, abs, stamp, hit.doc);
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
  rememberRenderDoc(irCache, abs, stamp, doc);
  return doc;
};

const CAPABILITIES = {
  directions: ['figma-to-unity', 'unity-to-figma'],
  halfDuplex: true,
  commands: {
    capabilities: { required: [], optional: [] },
    status: { required: ['project', 'docs'], optional: ['companionWrites', 'pairs', 'records', 'made'] },
    tree: { required: ['project', 'docs'], optional: ['companionWrites', 'doc', 'pairs', 'records', 'made'] },
    fields: { required: ['project', 'docs', 'node'], optional: ['companionWrites', 'doc', 'pairs', 'records', 'made'] },
    sync: { required: ['project', 'docs'], optional: ['companionWrites', 'pairs', 'records', 'made', 'objects', 'detachedNodes', 'writtenOverrides', 'refresh', 'projection', 'planStructures', 'mastersOnly', 'masterFingerprints', 'structureKeys', 'generatedComponents', 'expandedKeys', 'additiveTypes'] },
    add: { required: ['project', 'docs', 'node'], optional: ['companionWrites', 'doc', 'into', 'pairs', 'records', 'made', 'objects', 'componentRoot', 'refreshMaster', 'planMaster', 'planComponents', 'components', 'expandedKeys'] },
    preview: { required: ['project', 'docs', 'node'], optional: ['companionWrites', 'doc', 'pairs', 'records', 'made', 'objects'] },
    'render-ir': { required: ['docPath'], optional: ['project', 'frameId', 'refresh'] },
    translate: { required: ['direction', 'source'], optional: ['environment'] },
    'read-companions': { required: ['source','scripts'], optional: ['guid','assetName','dependencies','config','reportUnused'] },
    'export-design': { required: ['source'], optional: ['guid', 'assetName', 'dependencies', 'config', 'reportUnused', 'bundle', 'designFile', 'sprites', 'companionValues'] },
    'plan-export': { required: ['source'], optional: ['guid', 'assetName', 'dependencies', 'config', 'reportUnused', 'bundle', 'includeContent', 'sprites'] },
    'patch-rules': { required: ['rows'], optional: ['add', 'remove'] },
  },
};

const COMMANDS = {
  capabilities: () => CAPABILITIES,
  'patch-rules': patchRules,
  'read-companions': (req, opts) => {
    if (!opts.readCompanions) throw new Error('Missing prefab reader. ' + (opts.exportError ?? ''));
    return opts.readCompanions(req);
  },
  'export-design': (req, opts) => {
    if (!opts.exportDesign) throw new Error('Design export requires the FUR file adapter. ' + (opts.exportError ?? ''));
    return opts.exportDesign(req);
  },
  'plan-export': (req, opts) => {
    if (!opts.planExportDesign) throw new Error('Design export planning requires the FUR file adapter. ' + (opts.exportError ?? ''));
    return opts.planExportDesign(req);
  },
  translate: req => {
    const source = req.direction === 'unity-to-figma' && typeof req.source === 'string'
      ? readPrefab(req.source) : req.source;
    const out = translateUI(req.direction, source, req.environment);
    return { ok: out.tree !== null, ...out };
  },
  status: (req, opts) => ({ docs: docsOf(openWorkspace(req, opts)), kinds: { figma: DECLARATIONS } }),
  tree: (req, opts) => {
    const ctx = openWorkspace(req, opts), conflicts = [];
    const nodes = treeReconcile(ctx, docAt(ctx, req), conflicts);
    return conflicts.length ? { nodes, conflicts } : { nodes };
  },
  fields: (req, opts) => {
    const ctx = contextOf(req, opts);
    const e = nodeAt(ctx, req);
    if (req.projection === 'component-rules') {
      // Adding a component shadows the inherited archetype. Preserve its
      // siblings at the requested scope, never widen a narrower exception.
      const doc = docAt(ctx, req);
      const groups = req.selection.map(([id, key]) => {
        const node = doc.index.byId.get(id);
        const start = node?.names.findIndex(n => n.key === key) ?? -1;
        if (start < 0) throw new Error(`Unknown component scope for ${id}`);
        const inherited = componentsOf(ctx, { ...node, names: node.names.slice(start) }, ctx.rowIndex);
        return { key, types: inherited.kind === 'types' ? inherited.rows.map(r => r[2]) : [] };
      });
      return { groups };
    }
    // Source values and declared component rules are available before the
    // plan has resolved any Unity objects. Never represent them as applied.
    if (req.projection === 'source')
      return { key: e.names[0].key, names: e.names, fields: fieldsOf(ctx, e, []), components: componentsOf(ctx, e, ctx.rowIndex) };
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
    if (extra.facts !== undefined) out.facts = extra.facts;
    if (extra.suppressed !== undefined) out.suppressed = extra.suppressed;
    if (extra.faults !== undefined) out.faults = extra.faults;
    if (extra.swap !== undefined) out.swap = extra.swap;
    if (extra.componentProps !== undefined) out.componentProps = extra.componentProps;
    if (extra.writtenOverrides !== undefined) out.writtenOverrides = extra.writtenOverrides;
    return out;
  },
  sync: (req, opts) => {
    if (req.planStructures === true) {
      const ctx = contextOf(req, opts);
      const changed = [];
      const masters = planMasters(ctx, changed);
      if (req.mastersOnly) {
        const pending = changed.length ? planComponents(ctx, changed[0], componentsOf, changed, true) : { components: [] };
        if (pending.warnings?.length) throw new Error(pending.warnings.join('\n'));
        return { structures: [], masters, components: pending.components };
      }
      return { ...planStructures(ctx), masters };
    }
    const answer = syncReconcile(contextOf(req, opts));
    // The editor resolves Unity objects before applying anything. No property
    // payload or diagnostic is needed for that first, strictly read-only pass.
    if (req.projection === 'targets' || req.projection === 'commit') {
      const ids = new Set(answer.needs);
      for (const op of answer.ops)
        for (const id of [op.target, op.parent, op.unity]) if (typeof id === 'string' && id) ids.add(id);
      const needs = [...ids];
      return req.projection === 'targets' ? { needs } : { ...answer, needs };
    }
    if (req.projection === 'apply') {
      // One row per unused field in every unrelated screen can dwarf the
      // changeset. Keep target diagnostics and expose the others via fields.
      const suppressed = answer.suppressed.filter(s => s.kind !== 'unpaired' || s.target != null);
      return { ...answer, suppressed, deferredUnpaired: answer.suppressed.length - suppressed.length };
    }
    return answer;
  },
  add: (req, opts) => {
    const ctx = contextOf(req, opts);
    if (req.planComponents === true) return planComponents(ctx, nodeAt(ctx, req), componentsOf);
    const top = req.componentRoot ? ctx.ws.authoritative.get(req.componentRoot) : nodeAt(ctx, req);
    const answer = addReconcile(ctx, top, req.into);
    if (req.componentRoot) answer.fingerprint = masterFingerprint(top.node);
    return answer;
  },
  preview: (req, opts) => { const ctx = contextOf(req, opts); return previewReconcile(ctx, docAt(ctx, req), nodeAt(ctx, req)); },
  'render-ir': (req, opts) => {
    const rawPath = req.docPath ?? (typeof req.doc === 'string' ? req.doc : req.docs?.[req.doc ?? 0]);
    if (!rawPath) throw new Error('render-ir requires docPath');
    const resolved = path.isAbsolute(rawPath) || !req.project ? rawPath : path.resolve(req.project, rawPath);
    const doc = loadRenderDoc(resolved, opts.adapter, opts.irCache, req.refresh === true);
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

const WORKSPACE_KEYS = ['companionWrites', 'project', 'work', 'packages', 'docs', 'pairs', 'records', 'made', 'detachedNodes', 'writtenOverrides', 'generated', 'generatedComponents', 'prefabSlots'];

export function createServer(opts = {}) {
  const rowCache = { pairs: null, records: null, writtenOverrides: null, view: null, value: null };
  const unityFileCache = new Map();
  const planCache = new Map();
  const serverOpts = { ...opts, irCache: opts.irCache ?? new Map(), trustCache: true, rowCache, unityFileCache, planCache };
  const workspaceState = {};
  const cancelled = new Set();
  let epoch = 0;
  let pendingRefresh = false;
  let pendingPaths = [];
  let forceDesign = false;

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
        pendingPaths = null;
        forceDesign ||= req.verifyExports !== true;
        serverOpts.irCache.clear();
        unityFileCache.clear();
      } else if (Array.isArray(req.invalidatedPaths) && req.invalidatedPaths.length > 0) {
        pendingRefresh = true;
        pendingPaths?.push(...req.invalidatedPaths);
        for (const p of req.invalidatedPaths) {
          if (typeof p !== 'string') continue;
          const abs = path.resolve(workspaceState.project ?? '.', p);
          // Source imports are explicit invalidations. For a target-only
          // change the source bytes will still be verified before reuse.
          if ((workspaceState.docs ?? []).some(d => path.resolve(d) === abs || path.resolve(d) === path.resolve(p)))
            forceDesign = true;
          serverOpts.irCache.delete(abs);
          serverOpts.irCache.delete(path.resolve(p));
          for (const [g, cached] of unityFileCache) {
            if (cached?.abs === abs.replace(/\.meta$/, '') || cached?.entry?.rel === p) unityFileCache.delete(g);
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
      callOpts = { ...serverOpts, trustCache: false, verifyExports: !forceDesign && req.refresh !== true,
        invalidatedPaths: req.refresh === true ? null : pendingPaths };
      pendingPaths = [];
      forceDesign = false;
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
  // The file adapter is optional in installations that only run the table
  // editor. Missing restore dependencies must not disable their forward path.
  try {
    const tr = await import('./translate.mjs');
    opts.readCompanions = tr.readCompanions;
    opts.exportDesign = tr.exportDesign;
    opts.planExportDesign = tr.planExportDesign;
  }
  catch (e) { opts.exportError = e.message; }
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
