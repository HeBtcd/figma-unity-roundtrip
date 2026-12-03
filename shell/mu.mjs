import { cellsOf, kindOf } from '../frontend/figma/figma.mjs';
import { valueOf } from '../backend/unity/value.mjs';
import { parseGid, gidOf, GID_FILE, GID_REF, parseType, parentOf } from '../backend/unity/unityfile.mjs';
import { fold } from '../backend/unity/ids.mjs';
import { rowsAt, whole } from './context.mjs';


const PATH_SECTION = {
  'name': 'Identity',
  'componentId': 'Identity',
  'textData.characters': 'Content',
  'styledTextSegments': 'Content',
  'textData.characterStyleIDs': 'Content',
  'textData.styleOverrideTable': 'Content',
  'transform.m02': 'Position',
  'transform.m12': 'Position',
  'transform.m00': 'Position',
  'transform.m01': 'Position',
  'transform.m10': 'Position',
  'transform.m11': 'Position',
  'size.x': 'Layout',
  'size.y': 'Layout',
  'textAutoResize': 'Layout',
  'visible': 'Appearance',
  'opacity': 'Appearance',
  'fontName': 'Typography',
  'fontSize': 'Typography',
  'textAlignHorizontal': 'Typography',
  'textAlignVertical': 'Typography',
  'fillPaints': 'Fill',
};

const PATH_LABEL = {
  'name': 'Name',
  'componentId': 'Component',
  'textData.characters': 'Characters',
  'styledTextSegments': 'Text Runs',
  'textData.characterStyleIDs': 'Style IDs',
  'textData.styleOverrideTable': 'Style Overrides',
  'transform.m02': 'X',
  'transform.m12': 'Y',
  'transform.m00': 'Rotation',
  'transform.m01': 'Skew Y',
  'transform.m10': 'Skew X',
  'transform.m11': 'Scale Y',
  'size.x': 'W',
  'size.y': 'H',
  'textAutoResize': 'Resizing',
  'visible': 'Visible',
  'opacity': 'Opacity',
  'fontName': 'Font',
  'fontSize': 'Size',
  'textAlignHorizontal': 'Align H',
  'textAlignVertical': 'Align V',
  'fillPaints': 'Fill',
};

const SECTION_ORDER = {
  'Identity': 0,
  'Content': 1,
  'Position': 2,
  'Layout': 3,
  'Appearance': 4,
  'Typography': 5,
  'Fill': 6,
};

export const displayOf = path => {
  const fill = path.startsWith('fillPaints.');
  const section = fill ? 'Fill' : PATH_SECTION[path] ?? 'Other';
  return {
    section,
    label: fill ? `Fill #${path.slice('fillPaints.'.length)}` : PATH_LABEL[path] ?? path,
    sectionOrder: SECTION_ORDER[section] ?? 99,
  };
};

export const refOf = (ctx, key) => {
  for (const r of rowsAt(ctx, key ?? '')) {
    if (!whole(r)) continue;
    const g = parseGid(r[2]);
    if (!g || g.type === '2') continue;
    return { $ref: g.object, guid: g.guid, type: GID_REF };
  }
  return undefined;
};

const frameOf = (ctx, e, target, step = () => null, w = null) => {
  const g = parseGid(target);
  const held = ctx.held[target];
  const f = !held && g ? ctx.unityFile(g.guid) : null;
  const p = !held && f ? parentOf(f.model, g, ctx.sourceOf) : null;
  const parent = held ? held.parent : !p ? null
    : g.type === GID_FILE && p.prefab !== '0' ? gidOf(g.type, g.guid, fold([p.prefab, p.object]), '0') : gidOf(g.type, g.guid, p.object, p.prefab);
  const keys = new Set(parent ? ctx.objectsOf.get(parent) ?? [] : []);
  if (!keys.size) return { x: null, w };
  let x = e.parent;
  while (x && !x.names.some(n => keys.has(n.key))) { w = step(x.node.transform, w); x = x.parent; }
  return { x, w };
};

const composed = (ctx, e, target, cells) => {
  const K = ['m00', 'm01', 'm02', 'm10', 'm11', 'm12'];
  const I = { m00: 1, m01: 0, m02: 0, m10: 0, m11: 1, m12: 0 };
  const of = t => Object.fromEntries(K.map(k => [k, typeof t?.[k] === 'number' ? t[k] : I[k]]));
  const mul = (A, B) => ({
    m00: A.m00 * B.m00 + A.m01 * B.m10, m01: A.m00 * B.m01 + A.m01 * B.m11, m02: A.m00 * B.m02 + A.m01 * B.m12 + A.m02,
    m10: A.m10 * B.m00 + A.m11 * B.m10, m11: A.m10 * B.m01 + A.m11 * B.m11, m12: A.m10 * B.m02 + A.m11 * B.m12 + A.m12,
  });
  const out = new Map(cells);
  const { x, w } = frameOf(ctx, e, target, (t, w) => mul(of(t), w), I);
  if (x && w !== I) {
    const t = mul(w, of(Object.fromEntries(K.map(k => [k, out.get(`transform.${k}`)]))));
    for (const k of K) out.set(`transform.${k}`, t[k]);
  }
  if (!e.parent) { out.set('transform.m02', 0); out.set('transform.m12', 0); }
  return out;
};

const assets = (ctx, e, cells) => ({
  cells, asset: refOf(ctx, e.node.component), component: e.node.component,
  font: k => refOf(ctx, k), image: hash => refOf(ctx, `image:${hash}`),
});

export const valueAt = (ctx, e, field, target, cells = new Map(cellsOf(e.node).map(x => [x.path, x.v]))) => {
  if (!cells.has(field)) return {};
  const out = {};
  const own = field.startsWith('transform.') ? composed(ctx, e, target, cells) : cells;
  const v = valueOf(kindOf(field), own.get(field), assets(ctx, e, own));
  if (v.missing === undefined) out.value = v.v;
  const box = /^(transform|size)\./.test(field) ? frameOf(ctx, e, target).x?.node.size : null;
  if (box) out.box = [box.x, box.y];
  return out;
};

export const previewLeaves = (ctx, d, added, into, rowsOf) => {
  for (const a of added) {
    if (!ctx.objectsOf.has(a.unity)) ctx.objectsOf.set(a.unity, []);
    ctx.objectsOf.get(a.unity).push(a.key);
    ctx.held[a.unity] = { parent: a.parent };
  }
  const leaves = [];
  for (let i = 0; i < added.length; i++) {
    const a = added[i];
    if (a.template || a.copy) continue;
    const e = d.index.byId.get(a.id);
    if (!e) continue;
    const cells = new Map(cellsOf(e.node).map(x => [x.path, x.v]));
    for (const { field, type, property } of rowsOf(a, e)) {
      if (!parseType(type) || !cells.has(field)) continue;
      const own = field.startsWith('transform.') ? composed(ctx, e, a.unity, cells) : cells;
      if (a.parent === into && field.startsWith('transform.')) {
        own.set('transform.m02', 0);
        own.set('transform.m12', 0);
      }
      const v = valueOf(kindOf(field), own.get(field), assets(ctx, e, own));
      if (v.missing !== undefined || v.v === undefined) continue;
      const box = /^(transform|size)\./.test(field) ? frameOf(ctx, e, a.unity).x?.node.size : null;
      leaves.push({
        index: i, type, field, property, value: v.v,
        ...(box ? { box: [box.x, box.y] } : {}),
      });
    }
  }
  return leaves;
};

const refsOf = (ctx, e, c, cells) => {
  const keys = [];
  if (c.path === 'componentId' && e.node.component) keys.push(e.node.component);
  const ask = k => { keys.push(k); return undefined; };
  valueOf(kindOf(c.path), c.v, { cells, component: e.node.component, font: ask, image: hash => ask(`image:${hash}`) });
  return [...new Set(keys)].map(key => ({ key, rows: rowsAt(ctx, key).filter(whole) }));
};

export const fieldsOf = (ctx, e, ls) => {
  const all = cellsOf(e.node);
  const cells = new Map(all.map(x => [x.path, x.v]));
  return all.map(c => ({
    path: c.path, value: c.v, kind: kindOf(c.path), ...displayOf(c.path),
    pairs: ls.filter(l => l.declared[1] === c.path).map(l => ({ key: l.declared[0], unity: l.pair[2], property: l.declared[3], value: l.value, declared: l.declared })),
    refs: refsOf(ctx, e, c, cells),
  }));
};
