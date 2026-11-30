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
  return out;
}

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
