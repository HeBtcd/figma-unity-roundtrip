#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { contextOf, docsOf, tree, fields, componentsAt, sync, generate, preview } from './kernel.mjs';
import { DECLARATIONS, cellsOf } from './figma.mjs';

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
  tree: (req, opts) => { const ctx = contextOf(req, opts); return { nodes: tree(ctx, docAt(ctx, req)) }; },
  fields: (req, opts) => {
    const ctx = contextOf(req, opts);
    const e = nodeAt(ctx, req);
    return {
      key: e.names[0].key,
      names: e.names,
      fields: fields(ctx, e),
      components: componentsAt(ctx, e),
      nodeFacts: Object.fromEntries(cellsOf(e.node).map(x => [x.path, x.v])),
    };
  },
  sync: (req, opts) => sync(contextOf(req, opts)),
  add: (req, opts) => { const ctx = contextOf(req, opts); return generate(ctx, docAt(ctx, req), nodeAt(ctx, req), req.into); },
  preview: (req, opts) => { const ctx = contextOf(req, opts); return preview(ctx, docAt(ctx, req), nodeAt(ctx, req)); },
};

const dispatch = (req, opts = {}) => {
  const f = COMMANDS[req.command];
  return f ? { ok: true, ...f(req, opts) } : { ok: false, error: `unknown command '${req.command}'` };
};

const answer = (req, opts = {}) => {
  try { return dispatch(req, opts); }
  catch (e) {
    const error = e?.code === 'ENOENT' && e.path ? `missing file: ${path.basename(e.path)}`
      : process.env.F2U_DEBUG ? String(e?.stack ?? e) : String(e?.message ?? e);
    return { ok: false, error };
  }
};

const serve = opts => {
  let buffer = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', d => {
    buffer += d;
    let at;
    while ((at = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, at).trim();
      buffer = buffer.slice(at + 1);
      if (!line) continue;
      let out;
      try { out = answer(JSON.parse(line), opts); }
      catch (e) { out = { ok: false, error: `bad json: ${e.message}` }; }
      process.stdout.write(`${JSON.stringify(out)}\n`);
    }
  });
  process.stdin.on('end', () => process.exit(0));
};

const main = async () => {
  let opts;
  try {
    opts = { adapter: await loadAdapter() };
  } catch (e) {
    process.stdout.write(`${JSON.stringify({ ok: false, error: String(e?.message ?? e) })}\n`);
    process.exit(1);
  }
  if (process.argv.includes('--serve')) return serve(opts);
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

const invoked = process.argv[1]
  && import.meta.url === new URL(`file:///${`${process.argv[1]}`.replaceAll('\\', '/')}`).href;
if (invoked) main();

export { dispatch };
