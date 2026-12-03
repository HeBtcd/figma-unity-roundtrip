export const DECLARATIONS = {
  'name': 'string',
  'visible': 'bool',
  'opacity': 'unit01',
  'transform.m00': 'rotation',
  'transform.m01': 'unit',
  'transform.m02': 'px.left',
  'transform.m10': 'unit',
  'transform.m11': 'unit',
  'transform.m12': 'px.top',
  'size.x': 'px.width',
  'size.y': 'px.height',
  'fillPaints': 'paints',
  'fontSize': 'px.font',
  'textAutoResize': 'autoresize',
  'textAlignHorizontal': 'align.h',
  'textAlignVertical': 'align.v',
  'fontName': 'font.name',
  'componentId': 'ref.component',
  'textData.characters': 'text.figma',
  'textData.characterStyleIDs': 'styleids',
  'textData.styleOverrideTable': 'styletable',
  'styledTextSegments': 'text.runs',
  'layoutMode': 'any',
  'primaryAxisSizingMode': 'any',
  'counterAxisSizingMode': 'any',
  'primaryAxisAlignItems': 'any',
  'counterAxisAlignItems': 'any',
  'itemSpacing': 'px.width',
  'paddingLeft': 'px.left',
  'paddingRight': 'px.left',
  'paddingTop': 'px.top',
  'paddingBottom': 'px.top',
  'cornerRadius': 'px.width',
  'rectangleCornerRadii': 'any',
  'drawn': 'bool',
};

const LAYER = /^fillPaints\.\d+$/;
export const kindOf = path => DECLARATIONS[path] ?? (LAYER.test(path) ? 'paints' : 'any');

const FIELD_DOMAIN = {
  'name': 'placement',
  'visible': 'placement',
  'transform.m00': 'placement',
  'transform.m01': 'placement',
  'transform.m02': 'placement',
  'transform.m10': 'placement',
  'transform.m11': 'placement',
  'transform.m12': 'placement',
  'size.x': 'placement',
  'size.y': 'placement',
  'textData.characters': 'content',
};
export const domainOf = path => FIELD_DOMAIN[path] ?? 'structure';

export function cellsOf(node) {
  const out = [];
  const put = (path, v) => {
    if (v === undefined) return;
    out.push({ path, v, decl: kindOf(path) });
  };
  put('name', node.name);
  put('visible', node.visible);
  put('opacity', node.opacity);
  for (const k of ['m00', 'm01', 'm02', 'm10', 'm11', 'm12'])
    put(`transform.${k}`, node.transform?.[k]);
  put('size.x', node.size?.x);
  put('size.y', node.size?.y);
  put('layoutMode', node.layoutMode);
  put('primaryAxisSizingMode', node.primaryAxisSizingMode);
  put('counterAxisSizingMode', node.counterAxisSizingMode);
  put('primaryAxisAlignItems', node.primaryAxisAlignItems);
  put('counterAxisAlignItems', node.counterAxisAlignItems);
  put('itemSpacing', node.itemSpacing);
  put('paddingLeft', node.paddingLeft);
  put('paddingRight', node.paddingRight);
  put('paddingTop', node.paddingTop);
  put('paddingBottom', node.paddingBottom);
  put('cornerRadius', node.cornerRadius);
  put('rectangleCornerRadii', node.rectangleCornerRadii);
  put('fillPaints', node.fillPaints);
  if (Array.isArray(node.fillPaints)) node.fillPaints.forEach((p, i) => put(`fillPaints.${i}`, [p]));
  put('fontSize', node.fontSize);
  put('textAutoResize', node.textAutoResize);
  put('textAlignHorizontal', node.textAlignHorizontal);
  put('textAlignVertical', node.textAlignVertical);
  if (node.type === 'TEXT') put('fontName', node.fontName);
  put('componentId', node.componentId);
  if (node.type === 'TEXT' || node.textData !== undefined) {
    put('textData.characters', node.textData?.characters ?? node.characters);
    put('textData.characterStyleIDs', node.textData?.characterStyleIDs);
    put('textData.styleOverrideTable', node.textData?.styleOverrideTable);
    const segs = styledRuns(node.styledTextSegments, node);
    if (segs) put('styledTextSegments', segs);
  }
  if (Array.isArray(node.fillPaints) || Array.isArray(node.strokePaints)) put('drawn', drawn(node));
  // The adapter prints these fields only when they differ from one value. Where a field of the same
  // group was printed (so the node has the field), its absence reads back as that value.
  for (const [k, v, group] of PRINTED_UNLESS) if (node[k] === undefined && node[group] !== undefined) put(k, structuredClone(v));
  // Every other field of the node, under its Figma name and as Figma encodes it, so any field can
  // bind to a property of the same name and shape (μ's structural map) without a change here.
  const done = new Set(out.map(c => c.path.split('.')[0]));
  for (const k of Object.keys(node).sort())
    if (!STRUCTURE.has(k) && !done.has(k)) put(k, node[k]);
  return out;
}

// [field, the value at which the adapter omits it, a field printed whenever the node has it]
// (figma-adapter/plugin/src/export-doc.mjs). Read back, not assumed: core/unity-sync.test.mjs checks
// this table against every print in that file that is guarded by the value.
export const PRINTED_UNLESS = [
  ['locked', false, 'name'],
  ['borderStrokeWeightsIndependent', false, 'strokeWeight'],
  ['dashPattern', [], 'strokePaints'],
  ['rectangleCornerRadiiIndependent', false, 'cornerRadius'],
  ['symbolData', { symbolOverrides: [] }, 'componentId'],
];

// The tree itself, not a field of a node.
const STRUCTURE = new Set(['id', 'type', 'children']);

// Whether the node paints anything of its own: a visible fill, or a visible stroke of some weight.
const shows = ps => Array.isArray(ps) && ps.some(p => p && p.visible !== false);
const drawn = node => shows(node.fillPaints) || (shows(node.strokePaints)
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
