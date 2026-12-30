export const DECLARATIONS = {
  'name': 'string',
  'soleLabel': 'string',
  'soleLabelPaints': 'paints',
  'visible': 'bool',
  'opacity': 'unit01',
  'blendMode': 'any',
  'clipsContent': 'bool',
  'frameMaskDisabled': 'bool',
  'isMask': 'bool',
  'rotation': 'unit',
  'uniformScaleFactor': 'unit',
  'transform.m00': 'rotation',
  'transform.m01': 'unit',
  'transform.m02': 'px.left',
  'transform.m10': 'unit',
  'transform.m11': 'unit',
  'transform.m12': 'px.top',
  'size.x': 'px.width',
  'size.y': 'px.height',
  'fillPaints': 'paints',
  'sprite': 'paints',
  'strokePaints': 'any',
  'strokeWeight': 'px.width',
  'strokeAlign': 'any',
  'strokeCap': 'any',
  'strokeJoin': 'any',
  'dashPattern': 'any',
  'effects': 'any',
  'fontSize': 'px.font',
  'textAutoResize': 'autoresize',
  'textAlignHorizontal': 'align.h',
  'textAlignVertical': 'align.v',
  'fontName': 'font.name',
  'lineHeight': 'any',
  'letterSpacing': 'any',
  'textCase': 'any',
  'textDecoration': 'any',
  'paragraphIndent': 'px.left',
  'paragraphSpacing': 'px.top',
  'maxLines': 'unit',
  'textTruncation': 'any',
  'componentId': 'ref.component',
  'componentPreview': 'ref.component',
  'textData.characters': 'text.figma',
  'textData.characterStyleIDs': 'styleids',
  'textData.styleOverrideTable': 'styletable',
  'styledTextSegments': 'text.runs',
  'layoutMode': 'any',
  'primaryAxisSizingMode': 'any',
  'counterAxisSizingMode': 'any',
  'primaryAxisAlignItems': 'any',
  'counterAxisAlignItems': 'any',
  'layoutWrap': 'any',
  'itemSpacing': 'px.width',
  'counterAxisSpacing': 'px.top',
  'paddingLeft': 'px.left',
  'paddingRight': 'px.left',
  'paddingTop': 'px.top',
  'paddingBottom': 'px.top',
  'layoutAlign': 'any',
  'layoutGrow': 'unit',
  'layoutPositioning': 'any',
  'constraints': 'any',
  'cornerRadius': 'px.width',
  'rectangleCornerRadii': 'any',
  'drawn': 'bool',
};

const PAINT_LAYER = /^(?:fillPaints|strokePaints)\.\d+$/;
const EFFECT_LAYER = /^effects\.\d+$/;
export const kindOf = path => {
  if (typeof path === 'string' && path.startsWith('componentProperties.')) {
    if (path.endsWith('.value')) return 'string';
    if (path.endsWith('.fillPaints')) return 'paints';
  }
  return DECLARATIONS[path] ?? (PAINT_LAYER.test(path) ? 'paints' : EFFECT_LAYER.test(path) ? 'effects' : 'any');
};

// A TEXT property belongs to the instance. Its colour belongs to a concrete
// referencing layer. Never infer that layer from the property value or order.
function instanceText(node, put) {
  const props = node.componentProperties ?? {};
  const keys = Object.keys(props).filter(k => props[k]?.type === 'TEXT').sort();
  const refs = new Map(keys.map(k => [k, []]));
  const visible = [];
  function visit(n, shown) {
    shown = shown && n.visible !== false;
    if (n.type === 'TEXT') {
      refs.get(n.componentPropertyReferences?.characters)?.push(n);
      if (shown) visible.push(n);
    } else {
      for (const child of n.children ?? []) visit(child, shown);
    }
  }
  for (const child of node.children ?? []) visit(child, true);

  for (const key of keys) {
    const layers = refs.get(key);
    const label = layers.length === 1 ? layers[0] : null;
    const value = props[key].value;
    const fills = label?.fillPaints ?? label?.fills;
    const colour = Array.isArray(fills) && fills.length ? paints(fills) : undefined;
    const path = 'componentProperties.' + key;
    if (typeof value === 'string') put(path + '.value', value);
    put(path + '.fillPaints', colour, { synthetic: true });
    if (keys.length === 1) {
      if (typeof value === 'string') put('soleLabel', value, { synthetic: true });
      put('soleLabelPaints', colour, { synthetic: true });
    }
  }
  // Compatibility for exports without exposed text properties.
  if (!keys.length && visible.length === 1) {
    const layer = visible[0];
    const value = layer.textData?.characters ?? layer.characters;
    const fills = layer.fillPaints ?? layer.fills;
    if (typeof value === 'string') put('soleLabel', value, { synthetic: true });
    if (Array.isArray(fills) && fills.length) put('soleLabelPaints', paints(fills), { synthetic: true });
  }
}

export function cellsOf(node) {
  const out = [];
  const emitted = new Set();
  const put = (path, v, extra = null) => {
    if (v === undefined) return;
    emitted.add(path);
    out.push(extra ? { path, v, decl: kindOf(path), ...extra } : { path, v, decl: kindOf(path) });
  };
  if (node.type === 'INSTANCE') {
    instanceText(node, put);
    // Also reset scaled instances when the exporter omits the default.
    put('uniformScaleFactor', node.uniformScaleFactor ?? 1);
  }
  put('name', node.name);
  put('visible', node.visible);
  put('opacity', node.opacity);
  if (node.clipsContent === undefined && typeof node.frameMaskDisabled === 'boolean')
    put('clipsContent', !node.frameMaskDisabled, { derived: true });
  if (node.frameMaskDisabled === undefined && typeof node.clipsContent === 'boolean')
    put('frameMaskDisabled', !node.clipsContent, { derived: true });
  for (const k of ['m00', 'm01', 'm02', 'm10', 'm11', 'm12'])
    put(`transform.${k}`, node.transform?.[k]);
  if (node.transform && typeof node.transform === 'object') {
    for (const k of Object.keys(node.transform).sort())
      if (!emitted.has(`transform.${k}`)) put(`transform.${k}`, node.transform[k]);
  }
  put('size.x', node.size?.x);
  put('size.y', node.size?.y);
  if (node.size && typeof node.size === 'object') {
    for (const k of Object.keys(node.size).sort())
      if (!emitted.has(`size.${k}`)) put(`size.${k}`, node.size[k]);
  }
  put('layoutMode', node.layoutMode);
  put('primaryAxisSizingMode', node.primaryAxisSizingMode);
  put('counterAxisSizingMode', node.counterAxisSizingMode);
  put('primaryAxisAlignItems', node.primaryAxisAlignItems);
  put('counterAxisAlignItems', node.counterAxisAlignItems);
  put('itemSpacing', node.itemSpacing);
  put('layoutWrap', node.layoutWrap);
  put('counterAxisSpacing', node.counterAxisSpacing);
  put('layoutGrow', node.layoutGrow);
  put('layoutAlign', node.layoutAlign);
  put('layoutPositioning', node.layoutPositioning);
  put('paddingLeft', node.paddingLeft);
  put('paddingRight', node.paddingRight);
  put('paddingTop', node.paddingTop);
  put('paddingBottom', node.paddingBottom);
  put('cornerRadius', node.cornerRadius);
  put('rectangleCornerRadii', node.rectangleCornerRadii);
  const fp = node.fillPaints ?? node.fills;
  const fillPaints = paints(fp);
  put('fillPaints', fillPaints);
  put('strokePaints', paints(node.strokePaints ?? node.strokes));
  put('effects', effects(node.effects));
  put('fillGeometry', geoms(node.fillGeometry));
  if (Array.isArray(fp)) {
    put('sprite', fillPaints, { derived: true });
    fp.forEach((p, i) => put(`fillPaints.${i}`, [paint(p)]));
  }
  const sp = node.strokePaints ?? node.strokes;
  if (Array.isArray(sp)) sp.forEach((p, i) => put(`strokePaints.${i}`, [paint(p)]));
  if (Array.isArray(node.effects)) node.effects.forEach((ef, i) => put(`effects.${i}`, effect(ef)));
  put('fontSize', node.fontSize);
  put('textAutoResize', node.textAutoResize);
  put('textAlignHorizontal', node.textAlignHorizontal);
  put('textAlignVertical', node.textAlignVertical);
  if (node.type === 'TEXT') put('fontName', node.fontName);
  put('componentId', node.componentId);
  put('componentPreview', node.componentId, { derived: true });
  if (node.type === 'TEXT' || node.textData !== undefined) {
    put('textData.characters', node.textData?.characters ?? node.characters);
    put('textData.characterStyleIDs', node.textData?.characterStyleIDs);
    put('textData.styleOverrideTable', node.textData?.styleOverrideTable);
    if (node.textData && typeof node.textData === 'object') {
      for (const k of Object.keys(node.textData).sort())
        if (!emitted.has(`textData.${k}`)) put(`textData.${k}`, node.textData[k]);
    }
    const segs = styledRuns(node.styledTextSegments, node);
    if (segs) put('styledTextSegments', segs);
  }
  if (Array.isArray(node.fillPaints ?? node.fills) || Array.isArray(node.strokePaints ?? node.strokes))
    put('drawn', drawn(node), { derived: true });
  for (const [k, v, group] of PRINTED_UNLESS)
    if (node[k] === undefined && node[group] !== undefined) put(k, structuredClone(v), { synthetic: true });
  for (const k of Object.keys(node).sort())
    if (!STRUCTURE.has(k) && !DECOMPOSED.has(k) && !emitted.has(k)) put(k, node[k]);
  return out;
}

export const PRINTED_UNLESS = [
  ['locked', false, 'name'],
  ['borderStrokeWeightsIndependent', false, 'strokeWeight'],
  ['dashPattern', [], 'strokePaints'],
  ['rectangleCornerRadiiIndependent', false, 'cornerRadius'],
  ['mixedFields', [], 'name'],
  ['componentExternal', false, 'componentId'],
  ['symbolData', { symbolOverrides: [] }, 'componentId'],
  ['derivedSymbolData', [], 'componentId'],
  ['componentExternal', false, 'componentId'],
];

const STRUCTURE = new Set(['id', 'type', 'children', '_childrenExpanded']);
const DECOMPOSED = new Set(['transform', 'size', 'textData', 'fills', 'strokes']);

const RGBA0 = { r: 0, g: 0, b: 0, a: 0 };
const AFFINE0 = { m00: 1, m01: 0, m02: 0, m10: 0, m11: 1, m12: 0 };
const paint = p => p == null ? p : {
  ...p,
  type: p.type,
  visible: p.visible ?? true,
  opacity: p.opacity ?? 1,
  blendMode: p.blendMode ?? 'NORMAL',
  color: p.color ?? RGBA0,
  gradientStops: p.gradientStops ?? p.stops ?? [],
  gradientTransform: p.gradientTransform ?? p.transform ?? AFFINE0,
};
const effect = e => e == null ? e : {
  ...e,
  type: e.type,
  visible: e.visible ?? true,
  blendMode: e.blendMode ?? 'NORMAL',
  color: e.color ?? RGBA0,
  offset: e.offset ?? { x: 0, y: 0 },
  radius: e.radius ?? 0,
  spread: e.spread ?? 0,
  showShadowBehindNode: e.showShadowBehindNode ?? false,
};
const geom = g => g == null ? g : { ...g, overrideID: g.overrideID ?? 0 };
const paints = ps => Array.isArray(ps) ? ps.map(paint) : ps;
const effects = es => Array.isArray(es) ? es.map(effect) : es;
const geoms = gs => Array.isArray(gs) ? gs.map(geom) : gs;

const shows = ps => Array.isArray(ps) && ps.some(p => p && p.visible !== false);
const drawn = node => shows(node.fillPaints ?? node.fills) || shows(node.effects) || (shows(node.strokePaints ?? node.strokes)
  && (node.borderStrokeWeightsIndependent === true
    ? [node.borderTopWeight, node.borderRightWeight, node.borderBottomWeight, node.borderLeftWeight].some(w => w > 0)
    : node.strokeWeight > 0));

const WIRE = { fills: 'fillPaints' };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
export function styledRuns(segs, node = {}) {
  if (!Array.isArray(segs) || segs.length === 0) return null;
  const out = [];
  for (const s of segs) {
    if (typeof s?.start !== 'number' || typeof s?.end !== 'number') continue;
    const { start, end, ...rest } = s;
    const style = {};
    for (const [k, v] of Object.entries(rest))
      if (!same(v, node[WIRE[k] ?? k])) style[k] = v;
    out.push({ start, end, style });
  }
  return out.length ? out : null;
}
