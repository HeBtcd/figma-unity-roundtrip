// Convert the reverse recipe's roots to a fresh, editable static document.
// Planning is local. Neither a live runner nor an existing Figma file is used.
import { createRestorePlan, RESTORE_BUNDLE_SCHEMA } from 'figma-adapter/restore/design-import-plan';

const fail = message => { throw new Error('writeDesign: ' + message); };
const identity = { m00: 1, m01: 0, m02: 0, m10: 0, m11: 1, m12: 0 };
const record = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const point = (x, y) => ({ x, y });

function choice(value, choices, key) {
  if (!choices.includes(value)) fail('invalid ' + key + ', expected ' + choices.join(' or '));
  return value;
}

function label(value, key) {
  if (typeof value !== 'string' || !value.trim()) fail('expected nonempty ' + key);
  return value;
}

function unit(value, key) {
  if (!Number.isFinite(value) || value < 0 || value > 1) fail('expected ' + key + ' between 0 and 1');
  return value;
}

function font(value, path) {
  return { family: label(value?.family, path + '.family'), style: label(value?.style, path + '.style') };
}

function fills(node, omitted, sprites, images) {
  const { fillPaints, type, id } = node;
  if (fillPaints === undefined) {
    if (type !== 'TEXT') return [];
    // The adapter clears default fills, including the default text fill.
    omitted.add('TEXT.fillPaints (default black)');
    return [{ type: 'SOLID', color: { r: 0, g: 0, b: 0, a: 1 } }];
  }
  if (!Array.isArray(fillPaints)) fail('invalid fillPaints on ' + id);
  return Array.from(fillPaints, (p, i) => {
    const path = id + '.fillPaints[' + i + ']';
    if (sprites && p?.type === 'IMAGE') {
      const key = p.image?.hash;
      const ext = sprites?.[key]?.extension;
      if (!/^[a-f0-9]{32}$/.test(key ?? '') || !['png', 'jpg', 'jpeg'].includes(ext))
        fail('missing standalone sprite at ' + path);
      images[key] = 'images/' + key + '.' + ext;
      return { type: 'IMAGE', image: { hash: key },
        imageScaleMode: choice(p.imageScaleMode, ['FIT', 'FILL'], path + '.imageScaleMode'),
        opacity: unit(p.opacity, path + '.opacity'), visible: choice(p.visible, [true, false], path + '.visible') };
    }
    if (p?.type !== 'SOLID' || !record(p.color)) fail('expected a SOLID color at ' + path);
    const color = {};
    for (const k of ['r', 'g', 'b', 'a'])
      color[k] = k === 'a' && p.color.a === undefined ? 1 : unit(p.color[k], path + '.color.' + k);
    const out = { type: 'SOLID', color };
    if (p.opacity !== undefined) out.opacity = unit(p.opacity, path + '.opacity');
    if (p.visible !== undefined) out.visible = choice(p.visible, [true, false], path + '.visible');
    if (p.blendMode !== undefined) out.blendMode = choice(p.blendMode, ['NORMAL'], path + '.blendMode');
    return out;
  });
}

function textStyle(node, fallback, omitted) {
  const { id, textData, fontSize, textAlignHorizontal, textAlignVertical, fontName = fallback } = node;
  if (typeof textData?.characters !== 'string') fail('missing textData.characters on ' + id);
  if (!Number.isFinite(fontSize) || fontSize <= 0) fail('expected a positive fontSize on ' + id);
  const out = { textData: { characters: textData.characters }, fontSize, textAutoResize: 'NONE' };
  if (fontName !== undefined) out.fontName = font(fontName, id + '.fontName');
  else omitted.add('TEXT.fontName (adapter default Inter Regular)');
  if (textAlignHorizontal !== undefined)
    out.textAlignHorizontal = choice(textAlignHorizontal, ['LEFT', 'CENTER', 'RIGHT', 'JUSTIFIED'], id + '.textAlignHorizontal');
  if (textAlignVertical !== undefined)
    out.textAlignVertical = choice(textAlignVertical, ['TOP', 'CENTER', 'BOTTOM'], id + '.textAlignVertical');
  if (node.f2uLabelFit?.local && node.f2uLabelFit.fixedAnchors) out.textAutoResize = choice(node.textAutoResize,['NONE','WIDTH_AND_HEIGHT'],node.id+'.textAutoResize');
  else if (node.textAutoResize !== undefined && node.textAutoResize !== 'NONE') omitted.add('TEXT.textAutoResize (fixed size)');
  for (const key of Object.keys(textData))
    if (key !== 'characters') omitted.add('TEXT.textData.' + key);
  return out;
}

/**
 * Targets the node-builder packaged with figma-adapter 0.3.0. By default,
 * refuse shapes it would silently resize or whose children it would skip.
 * Opt in with smallSize: 'minimum' and/or textChildren: 'wrap'. Each change
 * records both the input identity and the generated document identity.
 */
export function writeDesignResult(roots, options = {}) {
  if (!Array.isArray(roots) || !roots.length) fail('expected nonempty design roots');
  if (!record(options)) fail('expected options');
  const { name = roots[0]?.name || 'Imported Design', pageName = 'Imported Design',
    smallSize = 'reject', textChildren = 'reject', fontName } = options;
  label(name, 'name');
  label(pageName, 'pageName');
  choice(smallSize, ['reject', 'minimum'], 'smallSize');
  choice(textChildren, ['reject', 'wrap'], 'textChildren');
  if (fontName !== undefined) font(fontName, 'fontName');
  const seen = new Set(), omitted = new Set(), adjustments = [];
  const images = {};
  let next = 0;
  const allocate = () => '1:' + ++next;
  function visit(n) {
    if (!record(n) || typeof n.id !== 'string' || !n.id) fail('expected a design node with id');
    if (seen.has(n.id)) fail('duplicate or cyclic node ' + n.id);
    seen.add(n.id);
    const { type, name = n.id, visible = true, size, transform, children = [] } = n;
    choice(type, ['FRAME', 'TEXT'], n.id + '.type');
    if (!Array.isArray(children) || typeof name !== 'string' || typeof visible !== 'boolean')
      fail('invalid name, visibility or children on ' + n.id);
    if (!name) omitted.add('empty names (adapter supplies type names)');
    if (![size?.x, size?.y, transform?.m02, transform?.m12].every(Number.isFinite))
      fail('missing or invalid size/transform on ' + n.id + ' (check parent viewport)');
    for (const k of ['m00', 'm01', 'm10', 'm11'])
      if (transform[k] !== undefined && transform[k] !== identity[k]) fail('non-translation transform on ' + n.id);
    const id = allocate(), min = type === 'TEXT' ? 1 : 0.01;
    const target = point(size.x, size.y);
    if (size.x < min || size.y < min) {
      if (smallSize === 'reject')
        fail(`${type} size ${size.x}x${size.y} below ${min} on ${n.id} (use smallSize="minimum" to resize)`);
      target.x = Math.max(min, size.x);
      target.y = Math.max(min, size.y);
      adjustments.push({ kind: 'minimum-size', sourceId: n.id, nodeId: id, from: point(size.x, size.y), to: { ...target } });
      omitted.add('original undersized extents');
    }
    const base = { id, type, name, visible, size: target,
      transform: { ...identity, m02: transform.m02, m12: transform.m12 } };
    if (n.horizontalConstraint && n.verticalConstraint) {
      const modes = ['MIN', 'MAX', 'CENTER', 'STRETCH', 'SCALE'];
      base.horizontalConstraint = choice(n.horizontalConstraint, modes, n.id + '.horizontalConstraint');
      base.verticalConstraint = choice(n.verticalConstraint, modes, n.id + '.verticalConstraint');
    }
    for (const key of ['f2uGrid','f2uList','f2uPicker','f2uFit','f2uElement','f2uBackground','f2uFlow','f2uLabelFit','layoutPositioning'])
      if (n[key] !== undefined) base[key] = n[key];
    if (type === 'FRAME' && n.layoutMode) {
      base.layoutMode = base.stackMode = choice(n.layoutMode, ['HORIZONTAL','VERTICAL'], n.id + '.layoutMode');
      base.layoutWrap = choice(n.layoutWrap ?? 'NO_WRAP', ['WRAP','NO_WRAP'], n.id + '.layoutWrap');
      if (base.layoutWrap === 'WRAP' && Number.isFinite(n.counterAxisSpacing)) base.counterAxisSpacing = n.counterAxisSpacing;
      for (const [key, alias] of Object.entries({
        itemSpacing:'stackSpacing', paddingLeft:'stackHorizontalPadding', paddingTop:'stackVerticalPadding',
        paddingRight:'stackPaddingRight', paddingBottom:'stackPaddingBottom',
        primaryAxisAlignItems:'stackPrimaryAlignItems', counterAxisAlignItems:'stackCounterAlignItems',
        primaryAxisSizingMode:'stackPrimarySizing', counterAxisSizingMode:'stackCounterSizing',
      })) if (n[key] !== undefined) base[key] = base[alias] = n[key];
    }
    if (base.layoutMode && n.f2uFit) {
      const fit = n.f2uFit.filter(f=>f.enabled);
      if (fit.length === 1) {
        const horizontal = base.layoutMode === 'HORIZONTAL';
        if (fit[0][horizontal?'horizontal':'vertical'] === 2) base.primaryAxisSizingMode = base.stackPrimarySizing = 'AUTO';
        if (fit[0][horizontal?'vertical':'horizontal'] === 2) base.counterAxisSizingMode = base.stackCounterSizing = 'AUTO';
      }
    }
    const style = { fillPaints: fills(n, omitted, options.sprites, images) };
    if (n.opacity !== undefined) style.opacity = unit(n.opacity, n.id + '.opacity');
    if (type === 'TEXT') Object.assign(style, textStyle(n, fontName, omitted));
    else style.frameMaskDisabled = choice(n.frameMaskDisabled ?? true, [true, false], n.id + '.frameMaskDisabled');
    for (const key of Object.keys(n))
      if (key !== 'children' && !Object.hasOwn(base, key) && !Object.hasOwn(style, key)) omitted.add(type + '.' + key);
    if (type !== 'TEXT' || !children.length) return { ...base, ...style, children: Array.from(children, visit) };
    if (textChildren === 'reject') fail('TEXT has children on ' + n.id + ' (use textChildren="wrap" to preserve both)');
    // One frame owns the original placement/visibility. Its first child draws
    // the text at the same origin, behind all the existing children.
    const textId = allocate();
    adjustments.push({ kind: 'wrap-text', sourceId: n.id, nodeId: id, textId });
    omitted.add('one-to-one TEXT hierarchy');
    const text = { ...base, ...style, id: textId, visible: true, transform: { ...identity }, size: { ...target }, children: [] };
    return { ...base, type: 'FRAME', frameMaskDisabled: true, fillPaints: [], children: [text, ...Array.from(children, visit)] };
  }

  const canvas = { id: '0:1', type: 'CANVAS', name: pageName, children: Array.from(roots, visit) };
  const design = { name, document: { id: '0:0', type: 'DOCUMENT', name, children: [canvas] },
    images, rasters: {}, unsupported: [] };
  const result = createRestorePlan({
    schema: RESTORE_BUNDLE_SCHEMA, sources: [{ fileKey: 'offline', name, designDoc: structuredClone(design) }],
  }, { targetFileKey: 'validation-only', pageName });
  if (!result.ok) fail('restore plan refused: ' + result.errors.join(', '));
  if (result.plan.summary.roots !== roots.length) fail('restore plan lost roots');
  // An import plan identifies a destination and can replace owned content.
  // Only the local validation summary belongs to this destination-free API.
  return { design, validation: result.plan.summary, omitted: [...omitted].sort(), adjustments };
}

export function writeDesign(roots, options) {
  return writeDesignResult(roots, options).design;
}

export function buildRestoreBundleManifest(design, { name, pageName = 'Imported Design', designFile = 'design.json' } = {}) {
  const docName = name || design?.name || 'Imported Design';
  return {
    schema: RESTORE_BUNDLE_SCHEMA,
    pageName,
    sources: [{
      fileKey: 'offline',
      name: docName,
      // The adapter consumes designPath. Keep designFile for earlier FUR clients.
      designPath: designFile,
      designFile,
    }],
  };
}
