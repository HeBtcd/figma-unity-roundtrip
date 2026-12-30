const vec = v => Number.isFinite(v?.x) && Number.isFinite(v?.y);
const point = (x, y) => ({ x, y });
const channel = value => Number.isFinite(value) && value >= 0 && value <= 1;
const constraintParents = new Set(['FRAME', 'COMPONENT', 'COMPONENT_SET', 'INSTANCE', 'SYMBOL', 'SLOT']);
const asPoint = v => Array.isArray(v) && v.length === 2 ? point(...v) : v;
const normalized = p => channel(p?.x) && channel(p?.y);

function axis(mode, offset, extent, span, vertical) {
  switch (mode) {
    case 'MIN': return vertical ? [1, 1] : [0, 0];
    case 'MAX': return vertical ? [0, 0] : [1, 1];
    case 'CENTER': return [0.5, 0.5];
    case 'STRETCH': return [0, 1];
    case 'SCALE': {
      if (span <= 0) return;
      const a = offset / span, b = (offset + extent) / span;
      return vertical ? [1 - b, 1 - a] : [a, b];
    }
  }
}

function anchors(n, parent) {
  if (n.anchorKnown === false) return;
  if (n.anchorMin != null || n.anchorMax != null)
    return [asPoint(n.anchorMin), asPoint(n.anchorMax)];
  if (!constraintParents.has(parent.type) || n.constraintsKnown === false) return;
  const x = axis(n.constraints?.horizontal ?? n.horizontalConstraint, n.transform.m02, n.size.x, parent.size.x, false);
  const y = axis(n.constraints?.vertical ?? n.verticalConstraint, n.transform.m12, n.size.y, parent.size.y, true);
  if (x && y) return [point(x[0], y[0]), point(x[1], y[1])];
}

export function unityRect(n, parent, scale = 1) {
  const t = n.transform;
  const fixed = { m_AnchorMin: point(0, 1), m_AnchorMax: point(0, 1), m_Pivot: point(0, 1) };
  if (vec(n.size)) fixed.m_SizeDelta = point(scale * n.size.x, scale * n.size.y);
  if (Number.isFinite(t?.m02) && Number.isFinite(t?.m12))
    fixed.m_AnchoredPosition = point(t.m02 * scale, -t.m12 * scale);
  if (!vec(parent?.size) || !fixed.m_SizeDelta || !fixed.m_AnchoredPosition) return fixed;
  if (parent.layoutMode && parent.layoutMode !== 'NONE' && n.layoutPositioning !== 'ABSOLUTE') return fixed;
  const [lo, hi] = anchors(n, parent) ?? [];
  if (!normalized(lo) || !normalized(hi) || lo.x > hi.x || lo.y > hi.y) return fixed;
  const pivot = asPoint(n.pivot ?? fixed.m_Pivot);
  if (!normalized(pivot)) return fixed;
  const { x: w, y: h } = parent.size;
  const dx = n.size.x - (hi.x - lo.x) * w;
  const dy = n.size.y - (hi.y - lo.y) * h;
  return {
    m_AnchorMin: point(lo.x, lo.y), m_AnchorMax: point(hi.x, hi.y), m_Pivot: point(pivot.x, pivot.y),
    m_SizeDelta: point(dx * scale, dy * scale),
    m_AnchoredPosition: point((t.m02 - lo.x * w + pivot.x * dx) * scale,
      ((1 - hi.y) * h - t.m12 - (1 - pivot.y) * dy) * scale),
  };
}

export const LAYOUT_FIELDS = new Set([
  'transform.m02', 'transform.m12', 'size.x', 'size.y',
  'constraints', 'horizontalConstraint', 'verticalConstraint',
  'anchorMin', 'anchorMax', 'pivot', 'layoutPositioning',
]);

export const DYNAMIC_LAYOUT_PROPS = new Set(['m_AnchoredPosition.x', 'm_AnchoredPosition.y', 'm_SizeDelta.x', 'm_SizeDelta.y']);

export const LAYOUT_PROPS = new Set([
  'm_AnchoredPosition', 'm_AnchoredPosition.x', 'm_AnchoredPosition.y',
  'm_SizeDelta', 'm_SizeDelta.x', 'm_SizeDelta.y',
  'm_AnchorMin', 'm_AnchorMin.x', 'm_AnchorMin.y',
  'm_AnchorMax', 'm_AnchorMax.x', 'm_AnchorMax.y',
  'm_Pivot', 'm_Pivot.x', 'm_Pivot.y',
]);

const BUILTIN_LAYOUT_PAIRS = new Set([
  'transform.m02|m_AnchoredPosition.x',
  'transform.m12|m_AnchoredPosition.y',
  'size.x|m_SizeDelta.x',
  'size.y|m_SizeDelta.y',
]);

export const DEFAULT_LAYOUT_SLOTS = new Set(BUILTIN_LAYOUT_PAIRS);

export const isLayoutField = field => typeof field === 'string' && LAYOUT_FIELDS.has(field);
export const isLayoutProperty = property => typeof property === 'string' && LAYOUT_PROPS.has(property);

export const isBuiltinLayoutRow = (row, nodeType) =>
  Array.isArray(row) && row[0] === nodeType && row[2] === 'type:224'
  && BUILTIN_LAYOUT_PAIRS.has(`${row[1]}|${row[3]}`);

export const DEFAULT_LAYOUT_PROPERTIES = [
  ['m_AnchorMin.x', 'layout.anchorMin.x', r => r.m_AnchorMin.x],
  ['m_AnchorMin.y', 'layout.anchorMin.y', r => r.m_AnchorMin.y],
  ['m_AnchorMax.x', 'layout.anchorMax.x', r => r.m_AnchorMax.x],
  ['m_AnchorMax.y', 'layout.anchorMax.y', r => r.m_AnchorMax.y],
  ['m_Pivot.x', 'layout.pivot.x', r => r.m_Pivot.x],
  ['m_Pivot.y', 'layout.pivot.y', r => r.m_Pivot.y],
  ['m_SizeDelta.x', 'layout.sizeDelta.x', r => r.m_SizeDelta.x],
  ['m_SizeDelta.y', 'layout.sizeDelta.y', r => r.m_SizeDelta.y],
  ['m_AnchoredPosition.x', 'layout.anchoredPosition.x', r => r.m_AnchoredPosition.x],
  ['m_AnchoredPosition.y', 'layout.anchoredPosition.y', r => r.m_AnchoredPosition.y],
];

export function pairedConstraintLayout(child, parent, scale = 1) {
  if (!child || !parent || !vec(parent.size) || !vec(child.size)) return null;
  const t = child.transform;
  if (!t || !Number.isFinite(t.m02) || !Number.isFinite(t.m12)) return null;
  if (parent.layoutMode && parent.layoutMode !== 'NONE' && child.layoutPositioning !== 'ABSOLUTE') return null;
  const [lo, hi] = anchors(child, parent) ?? [];
  if (!normalized(lo) || !normalized(hi) || lo.x > hi.x || lo.y > hi.y ||
      (child.pivot != null && !normalized(asPoint(child.pivot)))) return null;
  const rect = unityRect(child, parent, scale);
  if (!rect || !vec(rect.m_AnchorMin) || !vec(rect.m_AnchorMax) || !vec(rect.m_Pivot)
      || !vec(rect.m_SizeDelta) || !vec(rect.m_AnchoredPosition)) return null;
  return rect;
}

export { vec, point, channel };
