// A deliberately lossy, host-free profile. Read one tree, produce another.
// Layout is a snapshot in target-local units, never a claim of pixel parity.
import { lowerTree, rootsOf, translateFragments } from '../../core/composition.mjs';
import { unityRect } from './layout.mjs';

const vec = v => Number.isFinite(v?.x) && Number.isFinite(v?.y);
const point = (x, y) => ({ x, y });
const part = (id, name, fields) => Object.entries(fields).map(([attr, set]) =>
  ({ id, ...(name ? { part: name } : {}), attr, set }));

const horizontal = { LEFT: 1, CENTER: 2, RIGHT: 4, JUSTIFIED: 8 };
const vertical = { TOP: 256, CENTER: 512, BOTTOM: 1024 };
const reverseKey = (map, value) => Object.keys(map).find(k => map[k] === value);
const channel = value => Number.isFinite(value) && value >= 0 && value <= 1;
const rgba = c => [c?.r, c?.g, c?.b, c?.a ?? 1].every(channel);

// A single unambiguous solid fill. Do not invent a rectangle for a vector,
// a transparent text run for a gradient, or a Sprite from a texture GUID.
function solid(n) {
  if (!Array.isArray(n.fillPaints)) return;
  const fills = n.fillPaints.filter(p => p?.visible !== false);
  if (!fills.length && n.type === 'TEXT') return { r: 0, g: 0, b: 0, a: 0 };
  if (fills.length !== 1 || fills[0]?.type !== 'SOLID') return;
  const { color: c, opacity = 1 } = fills[0];
  if (!rgba(c) || !channel(opacity) || !channel(n.opacity ?? 1)) throw new Error('invalid color on ' + n.id);
  return { r: c.r, g: c.g, b: c.b, a: (c.a ?? 1) * opacity * (n.opacity ?? 1) };
}

function isFlatPanel(n) {
  if (n.mask || n.isMask) return false;
  if (!['FRAME', 'COMPONENT', 'INSTANCE', 'RECTANGLE', 'ROUNDED_RECTANGLE'].includes(n.type)) return false;
  const radii = [n.cornerRadius, n.rectangleTopLeftCornerRadius, n.rectangleTopRightCornerRadius,
    n.rectangleBottomLeftCornerRadius, n.rectangleBottomRightCornerRadius, ...(n.rectangleCornerRadii ?? [])];
  // ROUNDED_RECTANGLE is also the adapter's name for ordinary boxes. Require
  // explicit evidence of square corners for this particular representation.
  if (n.type === 'ROUNDED_RECTANGLE' && n.cornerRadius !== 0 &&
      !radii.slice(1, 5).every(r => r === 0) && n.rectangleCornerRadii?.length !== 4) return false;
  return radii.every(r => r === undefined || r === 0);
}

// A standalone sprite is identified by the texture GUID AND the sub-asset
// file ID confirmed by Unity. A multi-sprite texture must not leak its atlas.
function spritePaint(parts, sprites) {
  if (!sprites || parts.TMP) return;
  const surface = parts['MonoBehaviour:f2a050fa4c3e4b199a7d6c8e1f2b3a40'];
  const image = parts.Image;
  const layer = surface?.fillPaints?.layers?.findLast?.(p =>
    p.type === 5 && p.visible && p.opacity > 0);
  const ref = surface?.sprite?.guid ? surface.sprite : (layer?.sprite ?? image?.m_Sprite);
  const file = ref?.guid && Object.hasOwn(sprites, ref.guid) && sprites[ref.guid];
  if (!file || !ref.fileID || ref.fileID === '0' || file.fileID !== ref.fileID) return;
  if (image && image.m_Type != null && image.m_Type !== 0) return;
  const alpha = ((surface ?? image).m_Color?.a ?? 1) * (surface?.opacity ?? 1) * (layer?.opacity ?? 1);
  return { type: 'IMAGE', image: { hash: ref.guid }, opacity: alpha,
    visible: ![0, false].includes((surface ?? image).m_Enabled),
    imageScaleMode: layer?.imageScaleMode === 'FIT' || image?.m_PreserveAspect ? 'FIT' : 'FILL' };
}

function appearanceOf(parts, sprites) {
  const text = parts.TMP, image = parts.Image, out = {};
  const color = text ? text.m_fontColor : image?.m_Color;
  if (rgba(color)) out.fillPaints = [{ type: 'SOLID', color: {
    r: color.r, g: color.g, b: color.b, a: color.a ?? 1,
  }, visible: ![0, false].includes((text ?? image).m_Enabled) }];
  const paint = spritePaint(parts, sprites);
  if (paint) out.fillPaints = [paint];
  const h = reverseKey(horizontal, text?.m_HorizontalAlignment);
  const v = reverseKey(vertical, text?.m_VerticalAlignment);
  if (h) out.textAlignHorizontal = h;
  if (v) out.textAlignVertical = v;
  return out;
}

export function toUnity(source, { scale = 1, appearance } = {}) {
  const seen = new Set();
  const parents = new Map();
  return lowerTree(source?.document ?? source, n => {
    if (!n?.id || typeof n.id !== 'string' || !n.type || !Array.isArray(n.children ?? []))
      throw new TypeError('expected a design node with id, type and optional children');
    if (seen.has(n.id)) throw new Error('duplicate design node ' + n.id);
    const id = n.id;
    seen.add(id);
    const text = n.type === 'TEXT';
    for (const child of n.children ?? []) parents.set(child, n);
    const rect = unityRect(n, parents.get(n), scale);
    const attrs = { name: n.name ?? id, active: n.visible !== false };
    const parts = { RectTransform: rect };
    const needs = [];
    if (n.type === 'INSTANCE' && (n.componentId || n.symbolData || n.componentExternal)
        && (!Array.isArray(n.children) || (n.componentExternal && !n.children.length)))
      needs.push(id + '.instanceChildren (use the full export and select this layer by id)');
    if (text) {
      parts.TMP = {};
      const str = n.textData?.characters ?? n.characters;
      if (typeof str !== 'string') needs.push(id + '.characters');
      else parts.TMP.m_text = str;
      if (Number.isFinite(n.fontSize)) parts.TMP.m_fontSize = n.fontSize * scale;
    }
    if (appearance === 'solid') {
      const color = solid(n);
      if (text) {
        const style = parts.TMP;
        if (color) style.m_fontColor = color;
        if (Object.hasOwn(horizontal, n.textAlignHorizontal)) style.m_HorizontalAlignment = horizontal[n.textAlignHorizontal];
        if (Object.hasOwn(vertical, n.textAlignVertical)) style.m_VerticalAlignment = vertical[n.textAlignVertical];
      } else if (color && isFlatPanel(n)) {
        parts.Image = { m_Color: color, m_RaycastTarget: false };
      }
    }
    return { key: id, attrs, parts, children: n.children ?? [], needs };
  });
}

// Read independent Unity facts. In particular, no saved Figma source is required.
// For stretched anchors the actual parent extent is needed to recover size.
function layout(rect, parentSize) {
  if (!rect) return {};
  const { m_SizeDelta: delta, m_AnchorMin: lo, m_AnchorMax: hi,
    m_Pivot: pivot, m_AnchoredPosition: p } = rect;
  if (![lo, hi, delta].every(vec)) return {};
  const dx = hi.x - lo.x, dy = hi.y - lo.y;
  if ((dx || dy) && !parentSize) return {};
  const pw = parentSize?.x ?? 0, ph = parentSize?.y ?? 0;
  const size = point(delta.x + dx * pw, delta.y + dy * ph);
  if (!vec(p) || !vec(pivot) || (!parentSize && (lo.x !== 0 || lo.y !== 1))) return { size };
  const x = (lo.x + dx * pivot.x) * pw + p.x - pivot.x * size.x;
  const y = (1 - lo.y - dy * pivot.y) * ph - p.y - (1 - pivot.y) * size.y;
  return { size, x, y };
}

function figmaAxis(lo, hi, vertical, delta, offset) {
  if (lo === 0 && hi === 1) return 'STRETCH';
  if (channel(lo) && channel(hi) && hi > lo && Math.abs(delta) < 1e-8 && Math.abs(offset) < 1e-8)
    return 'SCALE';
  if (lo !== hi) return;
  if (lo === 0.5) return 'CENTER';
  if (lo === 0) return vertical ? 'MAX' : 'MIN';
  if (lo === 1) return vertical ? 'MIN' : 'MAX';
}

export function toFigma(source, { scale = 1, viewport, appearance, sprites } = {}) {
  if (!Array.isArray(source?.nodes)) throw new TypeError('expected a Unity tree');
  const byId = new Map(source.nodes.map(n => [n.id, n]));
  if (byId.size !== source.nodes.length) throw new Error('duplicate object identity');
  const layouts = new Map(), visiting = new Set();
  function box(n) {
    if (!n) return { size: viewport };
    if (layouts.has(n.id)) return layouts.get(n.id);
    if (visiting.has(n.id)) throw new Error('cycle in object hierarchy');
    visiting.add(n.id);
    const result = layout(n.parts?.RectTransform, box(byId.get(n.parent)).size);
    visiting.delete(n.id);
    layouts.set(n.id, result);
    return result;
  }
  return source.nodes.map(n => {
    const { id, parent = null, order = 0, attrs = {}, parts = {} } = n;
    const txt = parts.TMP, needs = [];
    const fields = { type: txt ? 'TEXT' : 'FRAME', name: attrs.name ?? id, visible: attrs.active !== false };
    if (txt) {
      if (typeof txt.m_text !== 'string') needs.push(id + '.TMP.m_text');
      else fields.textData = { characters: txt.m_text };
      if (n.designFields?.fontSize === undefined) {
        const size = txt.m_enableAutoSizing ? txt.m_fontSizeBase : txt.m_fontSize;
        if (Number.isFinite(size)) fields.fontSize = size / scale;
        else if (txt.m_enableAutoSizing) needs.push(id + '.TMP.m_fontSizeBase');
      }
    }
    if (appearance === 'solid') Object.assign(fields, appearanceOf(parts, sprites));
    const { size, x, y } = box(n);
    const rect = parts.RectTransform;
    if (parent != null && x !== undefined && vec(rect?.m_AnchorMin) && vec(rect.m_AnchorMax)) {
      const h = figmaAxis(rect.m_AnchorMin.x, rect.m_AnchorMax.x, false, rect.m_SizeDelta.x, rect.m_AnchoredPosition.x);
      const v = figmaAxis(rect.m_AnchorMin.y, rect.m_AnchorMax.y, true, rect.m_SizeDelta.y, rect.m_AnchoredPosition.y);
      if (h && v) {
        fields.horizontalConstraint = h;
        fields.verticalConstraint = v;
      }
    }
    if (size) fields.size = point(size.x / scale, size.y / scale);
    if (x !== undefined) fields.transform = { m00: 1, m01: 0, m02: x / scale, m10: 0, m11: 1, m12: y / scale };
    for (const [key,value] of Object.entries(n.designFields ?? {})) {
      if (Object.hasOwn(fields,key) && JSON.stringify(fields[key]) !== JSON.stringify(value))
        throw new Error('conflicting export field ' + id + '.' + key);
      fields[key] = value;
    }
    return { nodes: [{ id, parent, order }], writes: part(id, null, fields), needs };
  });
}

export const designOf = tree => rootsOf(tree);

export function translateUI(direction, source, environment = {}) {
  const forward = direction === 'figma-to-unity';
  if (!forward && direction !== 'unity-to-figma') throw new Error('choose one translation direction');
  const { scale = 1, viewport, appearance = 'none' } = environment;
  if (!['none', 'solid'].includes(appearance)) throw new Error('expected appearance "none" or "solid"');
  if (!Number.isFinite(scale) || scale <= 0 || (viewport !== undefined && !vec(viewport)))
    throw new Error('expected positive scale and optional finite viewport');
  const result = translateFragments(source, forward ? toUnity : toFigma, environment);
  const omitted = ['assets', 'behaviour', 'template identity', 'rotation', 'local scale and skew', 'dynamic layout'];
  if (appearance === 'none') omitted.push('paint');
  else omitted.push('non-solid and layered fills', 'masks, shapes and effects', 'inherited opacity', 'rich text and fonts');
  if (!forward && result.tree) {
    if (result.tree.nodes.some(n => n.parent != null && !n.attrs.horizontalConstraint))
      omitted.push('unrepresentable child anchors');
    if (appearance === 'solid' && source.nodes.some(n => n.parts?.Image?.m_Sprite?.fileID && n.parts.Image.m_Sprite.fileID !== '0'
      && !spritePaint(n.parts, environment.sprites)))
      omitted.push('sprite imagery (Image tint only)');
    result.roots = designOf(result.tree);
    if (result.tree.nodes.some(n => !n.attrs.size || !n.attrs.transform))
      omitted.push('unresolved layout');
  }
  return { direction, profile: appearance === 'solid' ? 'ugui-static/solid' : 'ugui-static/1', omitted, ...result };
}
