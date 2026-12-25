import { createHash } from 'node:crypto';
import { isMasterType } from './model.mjs';
import { parseGid } from '../backend/unity/unityfile.mjs';

export const masterFingerprint = node => createHash('sha256').update(JSON.stringify(node)).digest('hex');

// Match componentWorkspace's preference for private definitions in this export.
// Refresh dependencies before the containing master reads their saved defaults.
export function planMasters(ctx, changed = []) {
  const keys = new Set(ctx.req.generatedComponents);
  const masters = new Map(), seen = new Set(), ordered = [];
  for (const e of ctx.ws.sessions[0]?.index.all ?? []) {
    const key = e.node.component;
    if (keys.has(key) && isMasterType(e.node) && (!masters.has(key) || e.internal && !masters.get(key).internal))
      masters.set(key, e);
  }
  function visit(key) {
    if (seen.has(key) || !masters.has(key)) return;
    seen.add(key);
    const master = masters.get(key);
    function nested(e) {
      if (e.node.type === 'INSTANCE') visit(e.node.component);
      e.children.forEach(nested);
    }
    nested(master);
    const fingerprint = masterFingerprint(master.node);
    ordered.push({ key, fingerprint });
    if (ctx.req.masterFingerprints?.[key] !== fingerprint) changed.push(master);
  }
  keys.forEach(visit);
  return ordered;
}

// Restore the temporary placement records used by add(componentRoot), without
// mounting the generated prefab as a template of itself. Keep other templates.
export function masterRequest(req, ws) {
  const key = req.componentRoot;
  if (!key || !req.generatedComponents?.includes(key)) throw new Error('Missing generated master binding');
  const guid = parseGid(req.refreshMaster)?.guid;
  const groups = req.pairs.filter(rows => Array.isArray(rows) && rows.some(r =>
    r[0] === key && r[1] === '' && r[2] === req.refreshMaster && r[3] === ''));
  if (!guid || groups.length !== 1) throw new Error('Missing or ambiguous generated master: ' + key);
  const bindings = new Map(), ids = new Set();
  for (const [name, field, target, property] of groups[0]) {
    if (field || property) continue;
    if (parseGid(target)?.guid !== guid || bindings.has(name) || ids.has(target)) throw new Error('Invalid master member: ' + name);
    bindings.set(name, target);
    ids.add(target);
  }
  const records = [];
  // A structural plan needs the full recipe, without yesterday's placements.
  if (!req.planMaster) for (const e of ws.sessions[0].index.all) {
    const name = e.names.find(n => n.token === key)?.key;
    if (bindings.has(name)) records.push([e.node.address, '', bindings.get(name), '']);
  }
  return { ...req, pairs: req.pairs.filter(group => group !== groups[0]), records,
    made: records.map(r => r[2]), generatedComponents: req.generatedComponents.filter(k => k !== key),
    writtenOverrides: req.writtenOverrides?.filter(r => parseGid(r[1])?.guid === guid) };
}
