import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { open } from '../frontend/figma/session.mjs';
import { docOf } from '../frontend/figma/doc.mjs';
import { relKey } from '../backend/unity/ids.mjs';
import { viewOf, signOf } from '../backend/unity/view.mjs';

export const isInternalPage = p => p.internalOnly === true || p.id === '0:dependencies';
export const isMasterType = n => n.type === 'SYMBOL' || n.type === 'COMPONENT';

const scopeOf = (node, outer) => {
  const own = (isMasterType(node) || node.type === 'INSTANCE') && node.component !== undefined
    ? node.component : null;
  return own === null ? outer : [...outer, { token: own, addr: node.address, node }];
};

export const componentName = (token, rel) => (rel === '' ? token : `${token}/${rel}`);
export const relOf = n => n.key === n.token ? '' : n.key.startsWith(`${n.token}/`) ? n.key.slice(n.token.length + 1) : null;

const namesOf = (node, scope) => {
  if (scope.length === 0) return [{ key: node.address, at: 'only' }, { key: node.type, at: 'type' }];
  const out = [{ key: node.address, at: 'own' }];
  for (const c of scope) {
    const r = relKey(node.address, c.addr);
    const variant = c.node.componentSet !== undefined;
    out.push({ key: componentName(c.token, r), at: 'component', token: c.token, scopeKind: variant ? 'variant' : 'component' });
    if (variant)
      out.push({ key: componentName(c.node.componentSet, r), at: 'component', token: c.node.componentSet, scopeKind: 'set' });
  }
  out.push({ key: node.type, at: 'type' });
  return out;
};

export function framesOf(doc) {
  const out = [];
  for (const page of doc.pages) {
    if (isInternalPage(page)) continue;
    for (const c of page.children ?? []) if (!isMasterType(c)) out.push(c);
  }
  return out;
}

const indexDoc = doc => {
  const all = [];
  const byId = new Map();
  const byName = new Map();
  const frames = new Set(framesOf(doc).map(f => f.id));
  const walk = (node, parent, outer, depth, master, frame, internal) => {
    const scope = scopeOf(node, outer);
    const inMaster = master || isMasterType(node);
    const e = { node, parent, children: [], names: namesOf(node, scope), depth, master: inMaster, frame, internal };
    all.push(e);
    byId.set(node.id, e);
    parent?.children.push(e);
    for (const n of e.names) {
      if (!byName.has(n.key)) byName.set(n.key, []);
      byName.get(n.key).push(e);
    }
    for (const c of node.children ?? []) walk(c, e, scope, depth + 1, inMaster, frame, internal);
  };
  for (const page of doc.pages)
    for (const top of page.children ?? [])
      walk(top, null, [], 0, false, frames.has(top.id) ? top.id : null, isInternalPage(page));
  const index = { all, byId, byName };
  for (const e of all) {
    Object.defineProperty(e, 'scope', { value: index });
    Object.defineProperty(e, 'doc', { value: doc });
  }
  return index;
};

// Internal library definitions and local masters share the same generation
// path. Never expose an internal canvas or mutate the cached document.
export function componentWorkspace(ws, key, docIndex) {
  const owner = ws.sessions[docIndex];
  const master = owner?.index.all.find(e => e.internal && isMasterType(e.node) && e.node.component === key)
    ?? owner?.index.all.find(e => isMasterType(e.node) && e.node.component === key);
  if (!master) throw new Error(`Missing component definition: ${key}`);
  const doc = { ...owner.doc, pages: [{ children: [master.node] }] };
  const index = indexDoc(doc);
  const authoritative = new Map([[key, index.all[0]]]);
  return { ...ws, sessions: [{ ...owner, doc, index }], byName: index.byName, authoritative };
}

const docMemo = new Map();
const stampMemo = new Map();
const statOf = p => {
  try {
    const s = fs.statSync(p);
    return `${s.size}:${s.mtimeMs}:${s.ctimeMs}`;
  } catch { return 'missing'; }
};
const stamp = (p, { trustCache = false } = {}) => {
  const st = statOf(p);
  if (st === 'missing') return 'missing';
  if (trustCache) {
    const hit = stampMemo.get(p);
    if (hit && hit.st === st) return hit.tag;
  }
  try {
    const tag = `${st}:${crypto.createHash('sha1').update(fs.readFileSync(p)).digest('hex')}`;
    stampMemo.set(p, { st, tag });
    return tag;
  } catch { return 'missing'; }
};

export function workspace({ work, docs = [], fresh = false, adapter = null, trustCache = false }) {
  const adapterKey = adapter?.path ?? (adapter?.resolveDesign || adapter?.fig2design ? 'custom' : 'none');
  const memoKey = JSON.stringify([work, adapterKey, ...(docs ?? []).map(d => [d, stamp(d, { trustCache: trustCache && !fresh })])]);
  const cached = fresh ? null : docMemo.get(memoKey);
  if (cached && cached.resolveDesign === adapter?.resolveDesign && cached.fig2design === adapter?.fig2design
      && (trustCache || cached.value.sessions.every(s => !/\.zip$/i.test(s.session.source)
        || fs.existsSync(path.join(s.session.outDirectory, 'doc', 'design.json'))))) return cached.value;
  const value = loadDocs(work, docs, adapter);
  docMemo.clear();
  docMemo.set(memoKey, { value, resolveDesign: adapter?.resolveDesign, fig2design: adapter?.fig2design });
  return value;
}

function loadDocs(work, docs, adapter = null) {
  const sessions = (docs ?? []).map(source => {
    const base = path.basename(source).replace(/\.(fig|zip|json)$/i, '');
    const s = open(source, work, null, { documentId: base, ...(adapter ?? {}) });
    return { ...s, noIdentity: !s.fileKey };
  });
  const entries = sessions.map(session => {
    const doc = docOf({ ...session.document, documentId: session.documentId, fileKey: session.fileKey });
    return { session, doc, index: indexDoc(doc) };
  });
  const byName = new Map();
  for (const e of entries)
    for (const [k, list] of e.index.byName) {
      if (!byName.has(k)) byName.set(k, []);
      byName.get(k).push(...list);
    }
  const authoritative = new Map();
  const internalMasters = new Map();
  const owners = new Map();
  const own = (token, x, e) => {
    const prior = owners.get(token);
    if (prior && prior !== e) throw new Error(`component ${token} is defined in both ${prior.session.file ?? prior.session.source} and ${e.session.file ?? e.session.source}`);
    owners.set(token, e);
    authoritative.set(token, x);
  };
  for (const e of entries)
    for (const x of e.index.all) {
      if (x.internal) {
        if (isMasterType(x.node) && x.node.component && !internalMasters.has(x.node.component))
          internalMasters.set(x.node.component, x);
        if (x.node.type === 'COMPONENT_SET')
          for (const c of x.node.children ?? [])
            if (c.componentSet !== undefined && !internalMasters.has(c.componentSet)) { internalMasters.set(c.componentSet, x); break; }
        continue;
      }
      if (isMasterType(x.node) && x.node.component) own(x.node.component, x, e);
      if (x.node.type === 'COMPONENT_SET')
        for (const c of x.node.children ?? []) if (c.componentSet !== undefined) { own(c.componentSet, x, e); break; }
    }
  return { sessions: entries, byName, authoritative, internalMasters };
}

const viewMemo = new Map();
export const projectView = (project, work, packages = [], fresh = false, { trustCache = false, invalidatedPaths } = {}) => {
  const pkgs = [...(packages ?? [])];
  const key = JSON.stringify([project, work, pkgs]);
  const hit = viewMemo.get(key);
  if (hit && invalidatedPaths?.length && hit.view.refreshPrefabs(invalidatedPaths)) {
    hit.sign = null; // Recalculate on the next strict view.
    return hit.view;
  }
  if (hit && !fresh && (trustCache || hit.sign === signOf(project, pkgs))) return hit.view;
  const view = viewOf(project, { work, packages: pkgs });
  viewMemo.set(key, { view, sign: view.sign });
  return view;
};
