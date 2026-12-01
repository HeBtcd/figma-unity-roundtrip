// One command's world: the request's rows (parsed at the boundary), the loaded documents, the
// Unity project view, and the editor's answers about scene objects. Built once per command.
import fs from 'node:fs';
import { workspace, projectView, framesOf } from './model.mjs';
import { FAMILIES, DEFAULT_FAMILY, targetText, parseGid, GID_FILE, fileModel } from '../backend/unity/unityfile.mjs';
import { parseRows, tablesOf } from '../core/rows.mjs';

// Rows are parsed once at the boundary (core/rows.mjs): a row the Unity backend cannot address
// becomes a fault and never reaches a write.
// Records ([key, '', gid, ''], request `records`) are ownership facts, not rules: they rank below
// every rule table, so an explicit row always outranks a record (owner decision; SPEC I-E12).
const rowsOf = (pairs, records) => {
  const tables = tablesOf(pairs);
  const { rows, faults } = parseRows([...tables, Array.isArray(records) ? records : []], FAMILIES, DEFAULT_FAMILY);
  const out = [];
  for (const r of rows) {
    if (r.table === tables.length && (r.field !== '' || r.property !== '' || r.target.family !== 'unity')) {
      faults.push({ kind: 'bad-record', row: r.raw, reason: 'a record is [key, "", gid, ""]' });
      continue;
    }
    out.push(Object.assign([r.key, r.field, targetText(r.target), r.property], { table: r.table }));
  }
  return { rows: out, faults, recordTable: tables.length };
};

export const whole = r => r[1] === '' && r[3] === '';

export const isObject = (ctx, u) => {
  const g = parseGid(u);
  if (!g) return false;
  if (g.type === '2') return true;
  return g.type === GID_FILE && `${ctx.view().pathOf(g.guid) ?? ''}`.endsWith('.prefab');
};

export const contextOf = (req, opts = {}) => {
  const { rows, faults, recordTable } = rowsOf(req.pairs, req.records);
  const ws = workspace({ work: req.work, docs: req.docs ?? [], fresh: req.refresh === true, adapter: opts?.adapter ?? null });
  let view = projectView(req.project, req.work, req.packages, req.refresh === true);
  const byKey = new Map();
  for (const r of rows) {
    if (!byKey.has(r[0])) byKey.set(r[0], []);
    byKey.get(r[0]).push(r);
  }
  const files = new Map();
  const unityFile = guid => {
    if (files.has(guid)) return files.get(guid);
    let abs = view.fileOf(guid);
    if (!abs) { view = projectView(req.project, req.work, req.packages, true); abs = view.fileOf(guid); }
    const f = abs && fs.existsSync(abs) ? { abs, rel: view.pathOf(guid), model: fileModel(fs.readFileSync(abs, 'utf8')) } : null;
    files.set(guid, f);
    return f;
  };
  // The Figma keys each object is bound to by a whole row: μ finds a node's frame through them.
  const objectsOf = new Map();
  for (const r of rows)
    if (whole(r) && isObject({ view: () => view }, r[2])) {
      if (!objectsOf.has(r[2])) objectsOf.set(r[2], []);
      objectsOf.get(r[2]).push(r[0]);
    }
  return {
    req, ws, rows, faults, recordTable, byKey, unityFile, view: () => view, sourceOf: guid => view.prefabs.get(guid),
    held: req.objects ?? {}, unseen: new Set(), objectsOf,
  };
};

export const rowsAt = (ctx, key) => ctx.byKey.get(key) ?? [];

export const tokenOf = key => key.split('/')[0];

export const memberOfDef = (def, key) => {
  if (!key.includes('/')) return def;
  const want = `${def.node.address.split(';')[0]};${key.split('/').slice(1).join('/')}`;
  return (def.scope?.all ?? []).find(x => x.node.address === want) ?? null;
};

// A name the node defines: its own, or the component name of a node inside that component's definition.
export const defines = (ctx, e, n) => {
  if (n.at === 'own' || n.at === 'only') return true;
  if (n.at !== 'component') return false;
  const def = ctx.ws.authoritative.get(n.token ?? tokenOf(n.key));
  return !!def && memberOfDef(def, n.key) === e;
};

export const docsOf = ctx => ctx.ws.sessions.map(({ session, doc, index }) => ({
  source: session.source, id: session.documentId, name: session.file, nodes: index.all.length,
  ...(session.noIdentity ? { noIdentity: true } : {}),
  frames: framesOf(doc).map(f => ({ id: f.id, name: f.name, w: f.size?.x ?? 0, h: f.size?.y ?? 0,
    preview: session.previews[session.ident.address(f.id)] ?? null })),
}));
