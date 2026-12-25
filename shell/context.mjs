import { masterRequest } from './master-sync.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { workspace, componentWorkspace, projectView, framesOf, relOf, isInternalPage } from './model.mjs';
export { relOf };
import { FAMILIES, DEFAULT_FAMILY, targetText, parseGid, GID_FILE, fileModel } from '../backend/unity/unityfile.mjs';
import { parseRows, tablesOf } from '../core/rows.mjs';

const extractRecords = (rawRecords, rawWritten) => {
  const recRows = Array.isArray(rawRecords) ? rawRecords
    : Array.isArray(rawRecords?.pairs) ? rawRecords.pairs : [];
  const writtenOverrides = [
    ...(Array.isArray(rawRecords?.writtenOverrides) ? rawRecords.writtenOverrides : []),
    ...(Array.isArray(rawWritten) ? rawWritten : []),
  ];
  return { recRows, writtenOverrides };
};

// A document may narrow one shared table without changing its priority, other
// tables, or the user's records. Match the entire row, never an asset prefix.
export function patchRules({ rows, remove = [], add = [] }) {
  if (![rows, remove, add].every(Array.isArray)) throw new TypeError('patch-rules expects arrays of rows');
  const key = row => JSON.stringify(row);
  const omitted = new Set(remove.map(key));
  const kept = [], removed = [], added = [];
  for (const row of rows) (omitted.has(key(row)) ? removed : kept).push(row);
  const seen = new Set(kept.map(key));
  for (const row of add) {
    const id = key(row);
    if (seen.has(id)) continue;
    seen.add(id);
    kept.push(row);
    added.push(row);
  }
  const { faults } = parseRows([kept, remove], FAMILIES, DEFAULT_FAMILY);
  if (faults.length) return { ok: false, rows, removed: [], added: [], faults };
  return { ok: true, rows: kept, removed, added, faults };
}

const rowsOf = (pairs, records) => {
  const tables = Array.isArray(pairs) && pairs.some(t => t && typeof t === 'object' && !Array.isArray(t))
    ? pairs.map((table, i) => {
      if (Array.isArray(table)) return table;
      const patch = patchRules(table);
      if (!patch.ok) throw new Error(`invalid patch for table ${i}: ${patch.faults[0].reason}`);
      return patch.rows;
    })
    : tablesOf(pairs);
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
  const trustCache = opts?.trustCache === true && req.refresh !== true;
  // Target-only refreshes invalidate the Unity view, file and plan caches.
  // A zip is self-contained. Rehash it even if its stat is unchanged, but
  // keep the resolved source graph when the complete export is identical.
  const verify = !trustCache && opts.verifyExports === true && req.docs?.every(d => /\.zip$/i.test(d));
  const source = workspace({ work: req.work, docs: req.docs ?? [], fresh: req.refresh === true && !verify,
    adapter: opts?.adapter ?? null, trustCache });
  const ws = req.componentRoot ? componentWorkspace(source, req.componentRoot, req.doc ?? 0) : source;
  if (req.refreshMaster) req = masterRequest(req, ws);
  let view = projectView(req.project, req.work, req.packages, req.refresh === true,
    { trustCache, invalidatedPaths: opts.invalidatedPaths });
  let rowEntry;
  const rc = opts?.rowCache;
  if (rc && rc.pairs === req.pairs && rc.records === req.records && rc.writtenOverrides === req.writtenOverrides && rc.view === view) {
    rowEntry = rc.value;
  } else {
    const { recRows, writtenOverrides } = extractRecords(req.records, req.writtenOverrides);
    const rowIndex = rowsOf(req.pairs, recRows);
    const objectRows = new Map();
    for (const r of rowIndex.rows)
      if (whole(r) && r.target.family === 'unity' && isObject({ view: () => view }, r[2])) {
        if (!objectRows.has(r[2])) objectRows.set(r[2], []);
        objectRows.get(r[2]).push(r[0]);
      }
    rowIndex.objectRows = objectRows;
    rowEntry = { writtenOverrides, rowIndex, objectRows };
    if (rc) {
      rc.pairs = req.pairs;
      rc.records = req.records;
      rc.writtenOverrides = req.writtenOverrides;
      rc.view = view;
      rc.value = rowEntry;
    }
  }
  const { writtenOverrides, rowIndex, objectRows } = rowEntry;
  const { rows, faults, recordTable } = rowIndex;
  const files = new Map();
  let refreshedMissing = false;
  const unityFile = guid => {
    if (files.has(guid)) return files.get(guid);
    let abs = view.fileOf(guid);
    if (!abs && !trustCache && !refreshedMissing) {
      refreshedMissing = true;
      view = projectView(req.project, req.work, req.packages, true);
      abs = view.fileOf(guid);
    }
    if (!abs || !fs.existsSync(abs)) {
      files.set(guid, null);
      opts?.unityFileCache?.delete(guid);
      return null;
    }
    let f = null;
    const shared = opts?.unityFileCache;
    if (shared) {
      let st;
      try { st = fs.statSync(abs); } catch { st = null; }
      const hit = shared.get(guid);
      if (st && hit && hit.abs === abs && hit.mtimeMs === st.mtimeMs && hit.size === st.size) {
        f = hit.entry;
      } else {
        const entry = { abs, rel: view.pathOf(guid), model: fileModel(fs.readFileSync(abs, 'utf8')) };
        if (st) shared.set(guid, { abs, mtimeMs: st.mtimeMs, size: st.size, entry });
        f = entry;
      }
    } else {
      f = { abs, rel: view.pathOf(guid), model: fileModel(fs.readFileSync(abs, 'utf8')) };
    }
    files.set(guid, f);
    return f;
  };
  return {
    req, ws, rows, faults, recordTable, rowIndex, unityFile, view: () => view, sourceOf: guid => view.prefabs.get(guid),
    held: req.objects ?? {}, unseen: new Set(), objectsOf: objectRows, writtenOverrides,
    planCache: opts?.planCache ?? null,
  };
};

export const rowsAt = (ctx, key) => ctx.rowIndex.byKey.get(key) ?? [];

export const memberOfDef = (def, n) => {
  const rel = relOf(n);
  if (rel === null) return null;
  if (rel === '') return def;
  const want = `${def.node.address.split(';')[0]};${rel}`;
  // indexDoc registers the node's own address before any component aliases.
  // An alias with the same spelling is not necessarily the defining node.
  const scope = def.scope;
  const candidates = scope?.byName ? scope.byName.get(want) : scope?.all;
  return candidates?.find(x => x.node.address === want) ?? null;
};

export const defines = (ctx, e, n) => {
  if (n.at === 'own' || n.at === 'only') return true;
  if (n.at !== 'component') return false;
  const def = ctx.ws.authoritative.get(n.token);
  return !!def && memberOfDef(def, n) === e;
};

export const docsOf = ctx => ctx.ws.sessions.map(({ session, doc, index }) => ({
  source: session.source, id: session.documentId, name: session.file, nodes: index.all.length,
  assetDir: /\.zip$/i.test(session.source) ? path.join(session.outDirectory, 'doc') : path.dirname(session.source),
  pages: doc.pages.filter(p => !isInternalPage(p)).map(p => ({
    id: p.id, name: p.name, roots: (p.children ?? []).map(c => c.id),
  })),
  ...(session.fileKey ? { fileKey: session.fileKey } : {}),
  ...(session.noIdentity ? { noIdentity: true } : {}),
  frames: framesOf(doc).map(f => ({ id: f.id, name: f.name, w: f.size?.x ?? 0, h: f.size?.y ?? 0,
    preview: session.previews[session.ident.address(f.id)] ?? null })),
}));
