import fs from 'node:fs';
import { workspace, projectView, framesOf, relOf } from './model.mjs';
export { relOf };
import { FAMILIES, DEFAULT_FAMILY, targetText, parseGid, GID_FILE, fileModel } from '../backend/unity/unityfile.mjs';
import { parseRows, tablesOf } from '../core/rows.mjs';

const rowsOf = (pairs, records) => {
  const tables = tablesOf(pairs);
  const { rows, faults } = parseRows([...tables, Array.isArray(records) ? records : []], FAMILIES, DEFAULT_FAMILY);
  const out = [];
  for (const r of rows) {
    if (r.table === tables.length && (r.field !== '' || r.property !== '' || r.target.family !== 'unity')) {
      faults.push({ kind: 'bad-record', row: r.raw, reason: 'a record is [key, "", gid, ""]' });
      continue;
    }
    out.push(Object.assign([r.key, r.field, targetText(r.target), r.property], { table: r.table, target: r.target }));
  }
  const byKey = new Map();
  for (const r of out) {
    if (!byKey.has(r[0])) byKey.set(r[0], []);
    byKey.get(r[0]).push(r);
  }
  return { rows: out, faults, recordTable: tables.length, byKey };
};

export const whole = r => r[1] === '' && r[3] === '';

export const isObject = (ctx, u) => {
  const g = parseGid(u);
  if (!g) return false;
  if (g.type === '2') return true;
  return g.type === GID_FILE && `${ctx.view().pathOf(g.guid) ?? ''}`.endsWith('.prefab');
};

export const contextOf = (req, opts = {}) => {
  const rowIndex = rowsOf(req.pairs, req.records);
  const { rows, faults, recordTable } = rowIndex;
  const ws = workspace({ work: req.work, docs: req.docs ?? [], fresh: req.refresh === true, adapter: opts?.adapter ?? null });
  let view = projectView(req.project, req.work, req.packages, req.refresh === true);
  const files = new Map();
  const unityFile = guid => {
    if (files.has(guid)) return files.get(guid);
    let abs = view.fileOf(guid);
    if (!abs) { view = projectView(req.project, req.work, req.packages, true); abs = view.fileOf(guid); }
    const f = abs && fs.existsSync(abs) ? { abs, rel: view.pathOf(guid), model: fileModel(fs.readFileSync(abs, 'utf8')) } : null;
    files.set(guid, f);
    return f;
  };
  const objectRows = new Map();
  for (const r of rows)
    if (whole(r) && r.target.family === 'unity' && isObject({ view: () => view }, r[2])) {
      if (!objectRows.has(r[2])) objectRows.set(r[2], []);
      objectRows.get(r[2]).push(r[0]);
    }
  rowIndex.objectRows = objectRows;
  return {
    req, ws, rows, faults, recordTable, rowIndex, unityFile, view: () => view, sourceOf: guid => view.prefabs.get(guid),
    held: req.objects ?? {}, unseen: new Set(), objectsOf: objectRows,
  };
};

export const rowsAt = (ctx, key) => ctx.rowIndex.byKey.get(key) ?? [];

// A member of a component's definition, by the name it is known by (relOf in model.mjs).

export const memberOfDef = (def, n) => {
  const rel = relOf(n);
  if (rel === null) return null;
  if (rel === '') return def;
  const want = `${def.node.address.split(';')[0]};${rel}`;
  return (def.scope?.all ?? []).find(x => x.node.address === want) ?? null;
};

export const defines = (ctx, e, n) => {
  if (n.at === 'own' || n.at === 'only') return true;
  if (n.at !== 'component') return false;
  const def = ctx.ws.authoritative.get(n.token);
  return !!def && memberOfDef(def, n) === e;
};

export const docsOf = ctx => ctx.ws.sessions.map(({ session, doc, index }) => ({
  source: session.source, id: session.documentId, name: session.file, nodes: index.all.length,
  ...(session.noIdentity ? { noIdentity: true } : {}),
  frames: framesOf(doc).map(f => ({ id: f.id, name: f.name, w: f.size?.x ?? 0, h: f.size?.y ?? 0,
    preview: session.previews[session.ident.address(f.id)] ?? null })),
}));
