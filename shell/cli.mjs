#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { contextOf, docsOf } from './context.mjs';
import { fieldsOf } from './mu.mjs';
import { DECLARATIONS } from '../frontend/figma/figma.mjs';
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

const COMMANDS = {
  status: (req, opts) => ({ docs: docsOf(contextOf(req, opts)), kinds: { figma: DECLARATIONS } }),
  tree: (req, opts) => { const ctx = contextOf(req, opts); return { nodes: treeReconcile(ctx, docAt(ctx, req)) }; },
  fields: (req, opts) => {
    const ctx = contextOf(req, opts);
    const e = nodeAt(ctx, req);
    return {
      key: e.names[0].key,
      names: e.names,
      fields: fieldsOf(ctx, e, fieldLeavesOf(ctx, e)),
      components: componentsOf(ctx, e),
    };
  },
  sync: (req, opts) => syncReconcile(contextOf(req, opts)),
  add: (req, opts) => { const ctx = contextOf(req, opts); return addReconcile(ctx, nodeAt(ctx, req), req.into); },
  preview: (req, opts) => { const ctx = contextOf(req, opts); return previewReconcile(ctx, docAt(ctx, req), nodeAt(ctx, req)); },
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

const main = async () => {
  let opts;
  try {
    opts = { adapter: await loadAdapter() };
  } catch (e) {
    process.stdout.write(`${JSON.stringify({ ok: false, error: String(e?.message ?? e) })}\n`);
    process.exit(1);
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
