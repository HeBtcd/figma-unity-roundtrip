import fs from 'node:fs';
import path from 'node:path';
import { cellsOf, kindOf } from '../frontend/figma/figma.mjs';
import { valueOf } from '../backend/unity/value.mjs';
import { parseGid, gidOf, GID_FILE, GID_REF, parentOf, goOf } from '../backend/unity/unityfile.mjs';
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
  'layoutMode': 'Layout',
  'itemSpacing': 'Layout',
  'paddingLeft': 'Layout',
  'paddingRight': 'Layout',
  'paddingTop': 'Layout',
  'paddingBottom': 'Layout',
  'primaryAxisAlignItems': 'Layout',
  'counterAxisAlignItems': 'Layout',
  'primaryAxisSizingMode': 'Layout',
  'counterAxisSizingMode': 'Layout',
  'textAutoResize': 'Layout',
  'visible': 'Appearance',
  'opacity': 'Appearance',
  'blendMode': 'Appearance',
  'cornerRadius': 'Appearance',
  'rectangleCornerRadii': 'Appearance',
  'fontName': 'Typography',
  'fontSize': 'Typography',
  'textAlignHorizontal': 'Typography',
  'textAlignVertical': 'Typography',
  'lineHeight': 'Typography',
  'letterSpacing': 'Typography',
  'fillPaints': 'Fill',
  'strokePaints': 'Stroke',
  'strokeWeight': 'Stroke',
  'strokeAlign': 'Stroke',
  'effects': 'Effect',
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
  'strokePaints': 'Stroke',
  'effects': 'Effects',
};

const SECTION_ORDER = {
  'Identity': 0,
  'Content': 1,
  'Position': 2,
  'Layout': 3,
  'Appearance': 4,
  'Typography': 5,
  'Fill': 6,
  'Stroke': 7,
  'Effect': 8,
};

export const displayOf = path => {
  if (path.startsWith('fillPaints.')) return { section: 'Fill', label: `Fill #${path.slice('fillPaints.'.length)}`, sectionOrder: SECTION_ORDER.Fill };
  if (path.startsWith('strokePaints.')) return { section: 'Stroke', label: `Stroke #${path.slice('strokePaints.'.length)}`, sectionOrder: SECTION_ORDER.Stroke };
  if (path.startsWith('effects.')) return { section: 'Effect', label: `Effect #${path.slice('effects.'.length)}`, sectionOrder: SECTION_ORDER.Effect };
  const section = PATH_SECTION[path] ?? 'Other';
  return {
    section,
    label: PATH_LABEL[path] ?? path,
    sectionOrder: SECTION_ORDER[section] ?? 99,
  };
};

export const ASSET_PREFIX = 'asset:';
export const assetRefKey = token => (token ? `${ASSET_PREFIX}${token}` : null);

const componentLabelOf = e => {
  const cid = e?.node?.componentId;
  const ident = e?.doc?.ident;
  if (!cid || !ident) return null;
  const set = ident.componentSet(cid);
  const rawName = ident.componentName(cid);
  const clean = rawName ? rawName.replace(/^name=/, '') : null;
  if (set && clean && clean !== set) return `${set} (${clean})`;
  return clean || set || null;
};

const refLabelOf = (e, key) => {
  if (!key) return null;
  if (key.startsWith(ASSET_PREFIX)) return componentLabelOf(e) ?? 'Component Asset';
  if (key.startsWith('font:')) return key.slice(5).replace('/', ' ');
  if (key.startsWith('image:')) return 'Image Asset';
  return key;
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

const frameOf = (ctx, e, target, step = () => null, w = null, opts = null) => {
  const g = parseGid(target);
  const held = ctx.held[target];
  const f = !held && g ? ctx.unityFile(g.guid) : null;
  const go = !held && f ? (goOf(f.model, g, ctx.sourceOf) ?? g) : g;
  const p = !held && f ? parentOf(f.model, go, ctx.sourceOf) : null;
  const parent = held ? held.parent : !p ? null
    : go.type === GID_FILE && p.prefab !== '0' ? gidOf(go.type, go.guid, fold([p.prefab, p.object]), '0') : gidOf(go.type, go.guid, p.object, p.prefab);
  const keys = new Set(parent ? ctx.objectsOf.get(parent) ?? [] : []);
  if (keys.size) {
    let x = e.parent;
    while (x && !x.names.some(n => keys.has(n.key))) { w = step(x.node.transform, w); x = x.parent; }
    return { x, w };
  }
  if (opts?.parentEntry) {
    let x = e.parent;
    while (x && x !== opts.parentEntry) { w = step(x.node.transform, w); x = x.parent; }
    return { x, w };
  }
  return { x: null, w };
};

const composed = (ctx, e, target, cells, opts = null) => {
  const K = ['m00', 'm01', 'm02', 'm10', 'm11', 'm12'];
  const I = { m00: 1, m01: 0, m02: 0, m10: 0, m11: 1, m12: 0 };
  const of = t => Object.fromEntries(K.map(k => [k, typeof t?.[k] === 'number' ? t[k] : I[k]]));
  const mul = (A, B) => ({
    m00: A.m00 * B.m00 + A.m01 * B.m10, m01: A.m00 * B.m01 + A.m01 * B.m11, m02: A.m00 * B.m02 + A.m01 * B.m12 + A.m02,
    m10: A.m10 * B.m00 + A.m11 * B.m10, m11: A.m10 * B.m01 + A.m11 * B.m11, m12: A.m10 * B.m02 + A.m11 * B.m12 + A.m12,
  });
  const out = new Map(cells);
  const { x, w } = frameOf(ctx, e, target, (t, w) => mul(of(t), w), I, opts);
  if (x && w !== I) {
    const t = mul(w, of(Object.fromEntries(K.map(k => [k, out.get(`transform.${k}`)]))));
    for (const k of K) out.set(`transform.${k}`, t[k]);
  }
  if (!e.parent) { out.set('transform.m02', 0); out.set('transform.m12', 0); }
  return out;
};

const sessionOf = (ctx, e) => ctx.ws.sessions.find(s => s.doc === e.doc)?.session ?? null;

const sourceImageOf = (session, rel) => {
  for (const base of [path.join(session.outDirectory, 'doc'), path.dirname(session.source)]) {
    const abs = path.resolve(base, rel);
    const baseAbs = path.resolve(base);
    if ((abs.startsWith(baseAbs + path.sep) || abs === baseAbs) && fs.existsSync(abs)) return abs;
  }
  return null;
};

const spriteMetaReady = file => {
  try {
    const meta = fs.readFileSync(`${file}.meta`, 'utf8');
    return /^\s*textureType:\s*8\s*$/m.test(meta) && !/^\s*spriteMode:\s*2\s*$/m.test(meta);
  } catch { return false; }
};

const imageDefaultOf = (ctx, e, hash, opts) => {
  if (opts?.imageDefault !== true || typeof hash !== 'string' || !/^[0-9a-zA-Z_-]{1,128}$/.test(hash)) return undefined;
  const session = sessionOf(ctx, e);
  const rel = session?.document?.images?.[hash];
  if (!session || typeof rel !== 'string' || rel.length === 0) return undefined;
  const sourcePath = sourceImageOf(session, rel);
  if (!sourcePath) return undefined;
  const ext = path.extname(rel).toLowerCase();
  if (!['.png', '.jpg', '.jpeg'].includes(ext)) return undefined;
  const root = `${ctx.req.generated ?? 'Assets/Roundtrip/Generated'}`.replace(/\\/g, '/').replace(/\/+$/, '');
  if (root !== 'Assets' && !root.startsWith('Assets/')) return undefined;
  const assetPath = `${root}/Images/${hash}${ext}`;
  const guid = ctx.view().guidOf(assetPath);
  const file = guid ? ctx.view().fileOf(guid) : null;
  if (guid && file && fs.existsSync(file) && spriteMetaReady(file))
    return { $ref: '21300000', guid, type: GID_REF };
  const absAsset = ctx.req?.project ? path.resolve(ctx.req.project, assetPath) : null;
  if (absAsset && fs.existsSync(absAsset)) return undefined;
  if (opts?.imageDefaults instanceof Map && !opts.imageDefaults.has(hash))
    opts.imageDefaults.set(hash, { hash, sourcePath, assetPath });
  return undefined;
};

const assets = (ctx, e, cells, opts = null) => ({
  cells, asset: refOf(ctx, assetRefKey(e.node.component)), component: assetRefKey(e.node.component),
  font: k => refOf(ctx, k), image: hash => refOf(ctx, `image:${hash}`) ?? imageDefaultOf(ctx, e, hash, opts),
});

export const valueAt = (ctx, e, field, target, cells = new Map(cellsOf(e.node).map(x => [x.path, x.v])), opts = null) => {
  if (!cells.has(field)) return {};
  const out = {};
  const own = field.startsWith('transform.') ? composed(ctx, e, target, cells, opts) : cells;
  const v = valueOf(kindOf(field), own.get(field), assets(ctx, e, own, opts));
  if (v.missing === undefined) out.value = v.v;
  else out.missing = v.missing;
  const box = /^(transform|size)\./.test(field) ? frameOf(ctx, e, target, () => null, null, opts).x?.node.size : null;
  const selfSize = field.startsWith('transform.') && e.node?.size && typeof e.node.size.x === 'number' && typeof e.node.size.y === 'number' ? e.node.size : null;
  if (box) out.box = [box.x, box.y];
  if (box || selfSize) {
    out.frame = {
      ...(box ? { parent: [box.x, box.y] } : {}),
      ...(selfSize ? { self: [selfSize.x, selfSize.y] } : {}),
    };
  }
  return out;
};

const refsOf = (ctx, e, c, cells) => {
  const keys = [];
  if (c.path === 'componentId' && e.node.component) keys.push(assetRefKey(e.node.component));
  const ask = k => { keys.push(k); return undefined; };
  valueOf(kindOf(c.path), c.v, { cells, component: assetRefKey(e.node.component), font: ask, image: hash => ask(`image:${hash}`) });
  return [...new Set(keys)].map(key => ({ key, label: refLabelOf(e, key), rows: rowsAt(ctx, key).filter(whole) }));
};

export const fieldsOf = (ctx, e, ls, extra = {}) => {
  const leaves = Array.isArray(ls) ? ls : (ls?.leaves ?? []);
  const info = Array.isArray(ls) ? extra : { ...ls, ...extra };
  const all = cellsOf(e.node);
  const cells = new Map(all.map(x => [x.path, x.v]));
  const srcMap = info.overrideSourceByPath instanceof Map ? info.overrideSourceByPath : null;
  const suppByPath = info.suppressedByPath instanceof Map ? info.suppressedByPath : null;
  return all.map(c => ({
    path: c.path,
    value: c.v,
    ...(c.path === 'componentId' && componentLabelOf(e) ? { displayValue: componentLabelOf(e) } : {}),
    kind: kindOf(c.path),
    ...displayOf(c.path),
    overrideSource: srcMap?.get(c.path) ?? (c.synthetic ? 'synthetic' : 'own'),
    pairs: leaves.filter(l => l.declared[1] === c.path).map(l => ({
      key: l.declared[0],
      unity: l.pair[2],
      property: l.declared[3],
      value: l.value,
      declared: l.declared,
      ...(l.clear ? { clear: true } : {}),
    })),
    suppressed: suppByPath?.get(c.path) ?? [],
    refs: refsOf(ctx, e, c, cells),
  }));
};
