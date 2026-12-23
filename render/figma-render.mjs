
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { designJsonOf, documentOf } from '../frontend/figma/session.mjs';

export const IR_VERSION = 'figma-render/1';

const K6 = ['m00', 'm01', 'm02', 'm10', 'm11', 'm12'];
const IDENTITY = { m00: 1, m01: 0, m02: 0, m10: 0, m11: 1, m12: 0 };

const isObj = v => v != null && typeof v === 'object' && !Array.isArray(v);
const num = (v, d = 0) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
export const fix = v => {
  if (typeof v !== 'number' || !Number.isFinite(v)) return 0;
  const r = Math.round(v * 1e6) / 1e6;
  return r === 0 ? 0 : r;
};

export const stable = v => {
  if (Array.isArray(v)) return v.map(stable);
  if (isObj(v)) {
    const o = {};
    for (const k of Object.keys(v).sort()) if (v[k] !== undefined) o[k] = stable(v[k]);
    return o;
  }
  return typeof v === 'number' ? fix(v) : v;
};
export const stringify = v => JSON.stringify(stable(v), null, 2) + '\n';

const tOf = t => {
  const o = {};
  for (const k of K6) o[k] = isObj(t) && typeof t[k] === 'number' && Number.isFinite(t[k]) ? t[k] : IDENTITY[k];
  return o;
};
const mul = (A, B) => ({
  m00: A.m00 * B.m00 + A.m01 * B.m10, m01: A.m00 * B.m01 + A.m01 * B.m11,
  m02: A.m00 * B.m02 + A.m01 * B.m12 + A.m02,
  m10: A.m10 * B.m00 + A.m11 * B.m10, m11: A.m10 * B.m01 + A.m11 * B.m11,
  m12: A.m10 * B.m02 + A.m11 * B.m12 + A.m12,
});

const CONTAINERS = new Set(['FRAME', 'GROUP', 'INSTANCE', 'COMPONENT', 'COMPONENT_SET', 'SECTION', 'SYMBOL']);
const CLIP_BY_DEFAULT = new Set(['FRAME', 'INSTANCE', 'COMPONENT', 'COMPONENT_SET', 'SECTION', 'SYMBOL']);
const KNOWN_TYPES = new Set([
  ...CONTAINERS, 'RECTANGLE', 'ROUNDED_RECTANGLE', 'VECTOR', 'LINE', 'ELLIPSE',
  'TEXT', 'DOCUMENT', 'CANVAS', '#override',
]);

const fills = n => (Array.isArray(n.fillPaints) ? n.fillPaints : Array.isArray(n.fills) ? n.fills : []);
const strokes = n => (Array.isArray(n.strokePaints) ? n.strokePaints : Array.isArray(n.strokes) ? n.strokes : []);
const textOf = n => n.textData?.characters ?? n.characters;

const colorOf = (c, opacity = 1) => ({
  r: num(c?.r), g: num(c?.g), b: num(c?.b), a: num(c?.a, 1) * num(opacity, 1),
});
const hex8 = c => [c.r, c.g, c.b, c.a].map(v => Math.round(Math.max(0, Math.min(1, v)) * 255).toString(16).padStart(2, '0')).join('');

const radiiOf = n => {
  const base = num(n.cornerRadius);
  const arr = Array.isArray(n.rectangleCornerRadii) && n.rectangleCornerRadii.length === 4 ? n.rectangleCornerRadii : null;
  return [
    num(n.rectangleTopLeftCornerRadius ?? arr?.[0], base),
    num(n.rectangleTopRightCornerRadius ?? arr?.[1], base),
    num(n.rectangleBottomRightCornerRadius ?? arr?.[2], base),
    num(n.rectangleBottomLeftCornerRadius ?? arr?.[3], base),
  ];
};

const clips = n => {
  if (!CLIP_BY_DEFAULT.has(n.type)) return false;
  if (n.clipsContent === false) return false;
  if (n.frameMaskDisabled === true) return false;
  return true;
};

const PAINT = {
  SOLID: 'solid', IMAGE: 'image',
  GRADIENT_LINEAR: 'gradient-linear', GRADIENT_RADIAL: 'gradient-radial',
  GRADIENT_ANGULAR: 'gradient-angular', GRADIENT_DIAMOND: 'gradient-diamond',
};
const OK_BLEND = new Set(['NORMAL', 'PASS_THROUGH']);

function normPaint(p) {
  if (!isObj(p) || typeof p.type !== 'string') return { reason: 'paint:not-an-object' };
  const common = { blendMode: p.blendMode ?? 'NORMAL', opacity: num(p.opacity, 1), visible: p.visible !== false };
  switch (p.type) {
    case 'SOLID':
      return { paint: { ...common, kind: 'solid', color: colorOf(p.color, common.opacity) } };
    case 'IMAGE': {
      const hash = p.image?.hash ?? p.imageHash ?? p.gifRef ?? null;
      if (!hash) return { reason: 'image-paint:no-hash' };
      return {
        paint: {
          ...common, kind: 'image', hash,
          scaleMode: p.imageScaleMode ?? 'FILL', transform: tOf(p.transform),
          ...(p.rotation !== undefined ? { rotation: p.rotation } : {}),
        },
      };
    }
    case 'GRADIENT_LINEAR': case 'GRADIENT_RADIAL': case 'GRADIENT_ANGULAR': case 'GRADIENT_DIAMOND': {
      const rawStops = Array.isArray(p.gradientStops) ? p.gradientStops : Array.isArray(p.stops) ? p.stops : [];
      const stops = rawStops
        .map(s => ({ position: num(s?.position), color: colorOf(s?.color) }))
        .sort((a, b) => a.position - b.position || hex8(a.color).localeCompare(hex8(b.color)));
      const rawHandles = Array.isArray(p.gradientHandlePositions)
        ? p.gradientHandlePositions
        : Array.isArray(p.handles) ? p.handles : null;
      return {
        paint: {
          ...common, kind: PAINT[p.type], stops,
          transform: tOf(p.gradientTransform ?? p.transform),
          ...(rawHandles ? { handles: rawHandles.map(h => ({ x: num(h?.x), y: num(h?.y) })) } : {}),
        },
      };
    }
    default:
      return { reason: `paint-type:${p.type}` };
  }
}

const KNOWN_EFFECTS = new Set(['DROP_SHADOW', 'INNER_SHADOW', 'LAYER_BLUR', 'BACKGROUND_BLUR']);
const effectsOf = n => (Array.isArray(n.effects) ? n.effects : [])
  .filter(e => isObj(e) && e.visible !== false)
  .map(e => ({ ...e }));

const RUN_KEYS = new Set(['fills', 'fillPaints', 'fontName', 'fontSize', 'fontWeight', 'letterSpacing',
  'lineHeight', 'textCase', 'textDecoration', 'hyperlink', 'styleID', 'listOptions', 'indentationLevel',
  'textAlignHorizontal', 'textAlignVertical', 'openTypeFeatures', 'fontVariant', 'paragraphSpacing']);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

function runsOf(n) {
  const segs = Array.isArray(n.styledTextSegments) ? n.styledTextSegments : null;
  if (segs?.length) {
    const out = [];
    for (const s of segs) {
      if (typeof s?.start !== 'number' || typeof s?.end !== 'number' || s.end <= s.start) continue;
      const { start, end, style: styleObj, ...flat } = s;
      const raw = isObj(styleObj) ? styleObj : flat;
      const style = {};
      for (const [k, v] of Object.entries(raw))
        if (RUN_KEYS.has(k) && !same(v, n[k])) style[k] = v;
      out.push({ start, end, style });
    }
    return out.sort((a, b) => a.start - b.start || a.end - b.end);
  }
  const ids = n.textData?.characterStyleIDs;
  const table = n.textData?.styleOverrideTable;
  if (Array.isArray(ids) && ids.length && isObj(table)) {
    const runs = [];
    for (let i = 0; i < ids.length; i++) {
      const last = runs[runs.length - 1];
      if (last && last.id === ids[i]) last.end = i + 1;
      else runs.push({ start: i, end: i + 1, id: ids[i] });
    }
    return runs.map(r => ({ start: r.start, end: r.end, style: table[`${r.id}`] ?? table[r.id] ?? {} }));
  }
  return [];
}

function textProps(n) {
  const style = isObj(n.style) ? n.style : {};
  const font = isObj(n.fontName) ? n.fontName : {};
  const t = {
    characters: `${textOf(n) ?? ''}`,
    fontFamily: font.family ?? style.fontFamily ?? null,
    fontStyle: font.style ?? style.fontStyle ?? null,
    postscript: font.postscript ?? style.fontPostScriptName ?? null,
    fontSize: num(n.fontSize ?? style.fontSize, 12),
    alignH: n.textAlignHorizontal ?? style.textAlignHorizontal ?? 'LEFT',
    alignV: n.textAlignVertical ?? style.textAlignVertical ?? 'TOP',
    autoResize: n.textAutoResize ?? 'NONE',
    ...(n.letterSpacing !== undefined || style.letterSpacing !== undefined
      ? { letterSpacing: isObj(n.letterSpacing ?? style.letterSpacing) ? n.letterSpacing ?? style.letterSpacing : { value: num(n.letterSpacing ?? style.letterSpacing), units: 'PIXELS' } } : {}),
    ...(n.lineHeight !== undefined || style.lineHeight !== undefined
      ? { lineHeight: isObj(n.lineHeight ?? style.lineHeight) ? n.lineHeight ?? style.lineHeight : { value: num(n.lineHeight ?? style.lineHeight), units: 'PIXELS' } } : {}),
    ...(n.textCase !== undefined && n.textCase !== 'ORIGINAL' ? { textCase: n.textCase } : {}),
    ...(n.textDecoration !== undefined && n.textDecoration !== 'NONE' ? { textDecoration: n.textDecoration } : {}),
  };
  const runs = runsOf(n);
  if (runs.length) t.runs = runs;
  return t;
}

const MAX_INSTANCE_DEPTH = 16;

const guidText = g => (typeof g === 'string' ? g
  : g && g.sessionID !== undefined && g.localID !== undefined ? `${g.sessionID}:${g.localID}` : null);

function matchOverride(o, members, matched) {
  if (!isObj(o)) return null;
  const guids = Array.isArray(o.guidPath?.guids) ? o.guidPath.guids.map(guidText).filter(Boolean) : [];
  if (guids.length > 0) {
    const tail = guids[guids.length - 1];
    return members.find(m => !matched.has(m)
      && (m.sourceId === tail || guidText(m.overrideKey) === tail || m.id?.split(';').at(-1) === tail)) ?? null;
  }
  if (o.id) {
    return members.find(m => !matched.has(m) && (m.id === o.id || m.sourceId === o.id)) ?? null;
  }
  return o.name ? (members.find(m => !matched.has(m) && m.name === o.name) ?? null) : null;
}

function materialize(member, instId, ctx, depth, seen, warnings) {
  // Overrides replace top-level properties. Descendants get their own copies below.
  const pseudo = { ...member };
  const src = member.id;
  pseudo.id = `${instId};${src}`;
  pseudo.sourceId = src;
  const kids = (member.children ?? []).map(c => materialize(c, instId, ctx, depth, seen, warnings));
  let children = kids;
  if (pseudo.type === 'INSTANCE') children = expandChildren(pseudo, ctx, depth, seen, warnings);
  pseudo.children = children;
  return pseudo;
}

function expandChildren(inst, ctx, depth, seen, warnings) {
  const un = warnings;
  if (depth >= MAX_INSTANCE_DEPTH) {
    un.push({ feature: 'instance-depth', detail: `${inst.componentId} (cap ${MAX_INSTANCE_DEPTH})` });
    return [];
  }
  let master = ctx.byId.get(inst.componentId);
  if (!master) {
    un.push({ feature: 'instance-unresolved', detail: `${inst.componentId}` });
    return [];
  }
  if (master.type === 'COMPONENT_SET') {
    const pick = (master.children ?? []).find(c => c.type === 'COMPONENT' || c.type === 'SYMBOL');
    if (!pick) {
      un.push({ feature: 'instance-variant', detail: `empty COMPONENT_SET ${master.id}` });
      return [];
    }
    un.push({ feature: 'instance-variant', detail: `${master.id} -> first variant ${pick.id}` });
    master = pick;
  }
  if (seen.has(master.id)) {
    un.push({ feature: 'instance-cycle', detail: master.id });
    return [];
  }
  const nestedSeen = new Set(seen);
  nestedSeen.add(master.id);
  const pseudoKids = (master.children ?? [])
    .map(c => materialize(c, inst.id, ctx, depth + 1, nestedSeen, warnings));
  const overrides = inst.symbolData?.symbolOverrides;
  if (!Array.isArray(overrides) || !overrides.length) return pseudoKids;

  const members = [];
  const dfs = x => { members.push(x); for (const c of x.children ?? []) dfs(c); };
  for (const k of pseudoKids) dfs(k);
  const matched = new Set();
  const extras = [];
  for (let i = 0; i < overrides.length; i++) {
    const o = overrides[i];
    const hit = matchOverride(o, members, matched);
    if (hit) {
      matched.add(hit);
      const { guidPath, ...rest } = o;
      Object.assign(hit, rest);
    } else {
      const { guidPath, ...rest } = isObj(o) ? o : {};
      extras.push({ ...rest, id: `${inst.id}#ovr${i}`, type: '#override', children: [] });
    }
  }
  if (extras.length) un.push({ feature: 'instance-override-unmatched', detail: `${inst.id} x${extras.length}` });
  return [...pseudoKids, ...extras];
}

function opsOf(n, shape, un) {
  const ops = [];
  const push = (slot, p) => {
    const { paint, reason } = normPaint(p);
    if (reason) {
      ops.push({ op: 'unsupported', reason: `${slot} ${reason}`, ...(paint ? { paint } : {}) });
      un.push({ feature: 'paint', detail: `${slot} ${reason}` });
      return;
    }
    if (!OK_BLEND.has(paint.blendMode)) {
      ops.push({ op: 'unsupported', reason: `${slot} blend-mode ${paint.blendMode}`, paint });
      un.push({ feature: 'blend-mode', detail: `${slot} ${paint.blendMode}` });
      return;
    }
    ops.push(slot === 'fill' ? { op: 'fill', shape, paint } : { op: 'stroke', shape, paint });
  };
  for (const p of fills(n)) if (p?.visible !== false) push('fill', p);
  const weight = num(n.strokeWeight);
  for (const p of strokes(n)) {
    if (p?.visible === false) continue;
    const before = ops.length;
    push('stroke', p);
    const op = ops[ops.length - 1];
    if (ops.length > before && op.op === 'stroke') {
      op.weight = weight;
      op.align = n.strokeAlign ?? 'INSIDE';
      op.join = n.strokeJoin ?? 'MITER';
      if (num(n.strokeDashPattern?.[0]) > 0 || n.dashPattern !== undefined) op.dash = n.dashPattern ?? n.strokeDashPattern;
    }
  }
  if (n.type === 'TEXT') ops.push({ op: 'text' });
  return ops;
}

function shapeOf(n, un) {
  switch (n.type) {
    case 'ELLIPSE': return 'ellipse';
    case 'LINE': return 'line';
    case 'TEXT': return 'text';
    case 'VECTOR': {
      const paths = (Array.isArray(n.fillGeometry) ? n.fillGeometry : [])
        .map(g => ({ d: `${g?.path ?? ''}`, winding: g?.windingRule ?? 'NONZERO' }))
        .filter(g => g.d !== '');
      if (!paths.length) un.push({ feature: 'vector', detail: `${n.id} has no fillGeometry` });
      return { kind: 'path', paths };
    }
    default: return 'rect';
  }
}

export function renderDocument(docJson, nodeId = null) {
  const ctx = { byId: new Map() };
  const indexWalk = n => { if (isObj(n) && n.id !== undefined) ctx.byId.set(n.id, n); for (const c of n?.children ?? []) indexWalk(c); };

  let roots = [];
  if (nodeId != null) {
    for (const p of docJson?.pages ?? docJson?.document?.children ?? []) indexWalk(p);
    if (isObj(docJson) && docJson.id !== undefined) indexWalk(docJson);
    const target = ctx.byId.get(nodeId);
    if (!target) throw new Error(`node ${nodeId} not found`);
    roots = [{ node: target, page: null }];
  } else if (Array.isArray(docJson?.pages)) {
    for (const p of docJson.pages) {
      indexWalk(p);
      if (p.internalOnly === true || p.id === '0:dependencies') continue;
      for (const c of p.children ?? []) roots.push({ node: c, page: p.id });
    }
  } else if (Array.isArray(docJson?.document?.children)) {
    for (const p of docJson.document.children) {
      indexWalk(p);
      if (p.internalOnly === true || p.id === '0:dependencies') continue;
      for (const c of p.children ?? []) roots.push({ node: c, page: p.id });
    }
  } else if (isObj(docJson) && docJson.id !== undefined && docJson.type !== undefined) {
    indexWalk(docJson);
    roots = [{ node: docJson, page: null }];
  } else {
    throw new Error('unrecognized document shape (want .pages, .document.children, or a bare node)');
  }

  const entries = [];
  const walk = (n, parentEntry, inherited, depth, sibling, isRoot) => {
    const un = [];
    const own = {
      visible: n.visible !== false,
      opacity: num(n.opacity, 1),
      transform: isRoot ? (isObj(n.transform) ? n.transform : IDENTITY) : tOf(n.transform),
    };
    const eff = {
      visible: inherited.visible && own.visible,
      opacity: inherited.opacity * own.opacity,
      world: isRoot ? own.transform : mul(inherited.world, own.transform),
    };
    const local = tOf(n.transform);
    const entry = {
      id: n.id, type: n.type ?? 'UNKNOWN', name: n.name ?? '',
      parent: parentEntry?.id ?? null, depth, order: entries.length, sibling,
      visible: own.visible, opacity: own.opacity,
      effectiveVisible: eff.visible, effectiveOpacity: eff.opacity,
      transform: local, world: eff.world,
      rect: {
        x: num(local.m02),
        y: num(local.m12),
        w: num(n.size?.x ?? n.absoluteBoundingBox?.width),
        h: num(n.size?.y ?? n.absoluteBoundingBox?.height),
      },
      ...(isObj(n.absoluteBoundingBox) ? {
        absoluteBoundingBox: {
          x: num(n.absoluteBoundingBox.x),
          y: num(n.absoluteBoundingBox.y),
          width: num(n.absoluteBoundingBox.width),
          height: num(n.absoluteBoundingBox.height),
        },
      } : {}),
      radii: radiiOf(n),
      ops: [],
    };
    if (n.mask === true || n.isMask === true) un.push({ feature: 'mask', detail: `${n.id} masks lower siblings` });
    if (n.componentId !== undefined) entry.componentId = n.componentId;
    if (n.sourceId !== undefined) entry.instanceMember = n.sourceId;
    if (n.stackMode !== undefined) {
      entry.layout = {
        stackMode: n.stackMode, stackSpacing: num(n.stackSpacing),
        alignPrimary: n.stackPrimaryAlignItems ?? null, alignCounter: n.stackCounterAlignItems ?? null,
        sizingPrimary: n.stackPrimarySizing ?? null, sizingCounter: n.stackCounterSizing ?? null,
      };
    }
    const fx = effectsOf(n);
    if (fx.length) {
      entry.effects = fx;
      for (const e of fx) if (!KNOWN_EFFECTS.has(e.type)) un.push({ feature: 'effect', detail: e.type });
    }
    if (clips(n)) entry.clip = { shape: 'rect' };
    if (n.type === 'TEXT') entry.text = textProps(n);

    const shape = KNOWN_TYPES.has(n.type) ? shapeOf(n, un) : null;
    if (!KNOWN_TYPES.has(n.type)) {
      entry.ops.push({ op: 'unsupported', reason: `node-type ${n.type}` });
      un.push({ feature: 'node-type', detail: `${n.type}` });
    } else if (shape != null) {
      const sh = shape.kind === 'path' ? 'path' : shape;
      for (const op of opsOf(n, sh, un))
        if (shape.kind === 'path' && (op.op === 'fill' || op.op === 'stroke')) entry.ops.push({ ...op, paths: shape.paths });
        else entry.ops.push(op);
    }

    let children = Array.isArray(n.children) ? n.children : [];
    if (n.type === 'INSTANCE') {
      children = expandChildren(n, ctx, 0, new Set(), un);
      if (children.length) entry.instanceExpanded = true;
    }
    if (un.length) entry.unsupported = un;
    // Detach nested styles, effects and dashes from the master after projecting to IR.
    entries.push(n.sourceId !== undefined ? structuredClone(entry) : entry);
    children.forEach((c, i) => walk(c, entry, eff, depth + 1, i, false));
    return entry;
  };
  roots.forEach((r, i) => walk(r.node, null, { visible: true, opacity: 1, world: IDENTITY }, 0, i, true));

  const counts = {};
  for (const e of entries) counts[e.type] = (counts[e.type] ?? 0) + 1;
  return {
    ir: IR_VERSION,
    source: { name: docJson?.name ?? docJson?.document?.name ?? null, root: nodeId ?? roots.map(r => `${r.node.id}`).join(',') },
    order: 'document-preorder (figma z-order: earlier entry paints first)',
    nodeTypeCounts: counts,
    entries,
  };
}

export function fixture() {
  return {
    name: 'render-fixture',
    document: {
      id: '0:0', type: 'DOCUMENT', name: 'fix', children: [{
        id: '0:1', type: 'CANVAS', name: 'Page 1', children: [
          {
            id: '9:1', type: 'SYMBOL', name: 'master-badge', componentKey: 'k', transform: IDENTITY,
            size: { x: 20, y: 20 }, opacity: 1, visible: true, fillPaints: [], strokePaints: [],
            children: [{
              id: '9:2', type: 'ELLIPSE', name: 'dot', transform: { ...IDENTITY, m02: 2, m12: 2 },
              size: { x: 16, y: 16 }, visible: true,
              fillPaints: [{ type: 'GRADIENT_RADIAL', visible: true, blendMode: 'NORMAL', opacity: 1,
                gradientStops: [
                  { position: 1, color: { r: 1, g: 0, b: 0, a: 1 } },
                  { position: 0, color: { r: 0, g: 0, b: 1, a: 1 } }],
                gradientTransform: IDENTITY }],
              strokePaints: [], strokeWeight: 0,
            }],
          },
          {
            id: '1:1', type: 'FRAME', name: 'root', transform: { ...IDENTITY, m02: 10, m12: 20 },
            size: { x: 400, y: 300 }, opacity: 0.9, visible: true, cornerRadius: 8,
            rectangleTopLeftCornerRadius: 8, frameMaskDisabled: false,
            fillPaints: [{ type: 'SOLID', visible: true, blendMode: 'NORMAL', opacity: 1, color: { r: 0.1, g: 0.2, b: 0.3, a: 1 } }],
            strokePaints: [{ type: 'SOLID', visible: true, blendMode: 'NORMAL', color: { r: 1, g: 1, b: 1, a: 1 } }],
            strokeWeight: 2, strokeAlign: 'INSIDE', strokeJoin: 'MITER', effects: [
              { type: 'DROP_SHADOW', visible: true, radius: 4, offset: { x: 0, y: 2 }, color: { r: 0, g: 0, b: 0, a: 0.5 } },
              { type: 'WILD_EFFECT', visible: true }],
            children: [
              {
                id: '1:2', type: 'TEXT', name: 'title', transform: { ...IDENTITY, m02: 12, m12: 8 },
                size: { x: 200, y: 24 }, visible: true, opacity: 1,
                fillPaints: [{ type: 'SOLID', color: { r: 1, g: 0.5, b: 0, a: 1 }, blendMode: 'NORMAL', visible: true }],
                strokePaints: [], textData: { characters: 'Hello <b>世界' },
                fontName: { family: 'Inter', style: 'Bold' }, fontSize: 20,
                textAlignHorizontal: 'CENTER', textAlignVertical: 'CENTER', textAutoResize: 'HEIGHT',
                letterSpacing: { value: 2, units: 'PERCENT' }, textCase: 'UPPER',
                styledTextSegments: [
                  { start: 0, end: 5, fontSize: 24 },
                  { start: 6, end: 12, fillPaints: [{ type: 'SOLID', color: { r: 0, g: 1, b: 0, a: 1 } }] }],
              },
              {
                id: '1:3', type: 'GROUP', name: 'hidden-group', transform: { ...IDENTITY, m12: 40 },
                size: { x: 50, y: 50 }, visible: false, children: [{
                  id: '1:4', type: 'ROUNDED_RECTANGLE', name: 'card', transform: IDENTITY, size: { x: 50, y: 50 },
                  cornerRadius: 4, fillPaints: [{ type: 'SOLID', color: { r: 0, g: 0, b: 0, a: 0.25 }, blendMode: 'NORMAL' }],
                  strokePaints: [],
                }],
              },
              {
                id: '1:5', type: 'RECTANGLE', name: 'rotated', transform: { m00: 0, m01: -1, m02: 30, m10: 1, m11: 0, m12: 120 },
                size: { x: 40, y: 10 }, fillPaints: [{ type: 'IMAGE', imageScaleMode: 'FILL', image: { hash: 'abc123' }, blendMode: 'NORMAL', visible: true }],
                strokePaints: [], strokeWeight: 0,
              },
              {
                id: '1:6', type: 'VECTOR', name: 'chevron', transform: { ...IDENTITY, m02: 60, m12: 150 },
                size: { x: 10, y: 6 }, fillGeometry: [{ path: 'M 0 0 L 10 0 L 5 6 Z', windingRule: 'NONZERO' }],
                fillPaints: [{ type: 'SOLID', color: { r: 0, g: 0, b: 0, a: 1 }, blendMode: 'NORMAL' }],
                strokePaints: [{ type: 'SOLID', color: { r: 0, g: 0, b: 0, a: 1 }, blendMode: 'NORMAL' }],
                strokeWeight: 1, strokeAlign: 'CENTER', strokeJoin: 'BEVEL',
              },
              {
                id: '1:7', type: 'LINE', name: 'rule', transform: { ...IDENTITY, m02: 0, m12: 170 },
                size: { x: 380, y: 0 }, fillPaints: [],
                strokePaints: [{ type: 'SOLID', color: { r: 0.5, g: 0.5, b: 0.5, a: 1 }, blendMode: 'MULTIPLY' }],
                strokeWeight: 1, strokeAlign: 'CENTER',
              },
              {
                id: '1:8', type: 'INSTANCE', name: 'badge', transform: { ...IDENTITY, m02: 320, m12: 200 },
                size: { x: 20, y: 20 }, componentId: '9:1', fillPaints: [], strokePaints: [],
                symbolData: { symbolOverrides: [{ guidPath: { guids: [] }, name: 'dot', opacity: 0.5 }] },
              },
              { id: '1:9', type: 'SLICE', name: 'weird', transform: IDENTITY, size: { x: 5, y: 5 }, children: [] },
              { id: '1:10', type: 'FRAME', name: 'masked', transform: { ...IDENTITY, m12: 200 }, size: { x: 10, y: 10 }, mask: true, fillPaints: [] },
            ],
          },
        ],
      }],
    },
  };
}

const usage = `usage: node render/figma-render.mjs <doc.json> [nodeId] > ir.json
       node render/figma-render.mjs --selftest`;

function selftest() {
  const ir = renderDocument(fixture());
  const a = stringify(ir), b = stringify(renderDocument(fixture()));
  if (a !== b) { console.error('selftest FAIL: output not deterministic'); process.exit(1); }
  const types = new Set(ir.entries.map(e => e.type));
  for (const t of ['FRAME', 'TEXT', 'GROUP', 'ROUNDED_RECTANGLE', 'RECTANGLE', 'VECTOR', 'LINE', 'ELLIPSE', 'INSTANCE', 'SYMBOL'])
    if (!types.has(t)) { console.error(`selftest FAIL: fixture missing type ${t}`); process.exit(1); }
  const unsupported = ir.entries.flatMap(e => e.unsupported ?? []).map(u => u.feature);
  for (const f of ['node-type', 'blend-mode', 'mask', 'effect'])
    if (!unsupported.includes(f)) { console.error(`selftest FAIL: expected unsupported feature '${f}'`); process.exit(1); }
  const hidden = ir.entries.find(e => e.id === '1:4');
  if (hidden?.effectiveVisible !== false) { console.error('selftest FAIL: ancestor visibility not propagated'); process.exit(1); }
  const expanded = ir.entries.find(e => e.id === '1:8;9:2');
  if (!expanded || expanded.opacity !== 0.5) { console.error('selftest FAIL: instance expansion/override broken'); process.exit(1); }
  const sha = crypto.createHash('sha256').update(a).digest('hex').slice(0, 16);
  console.log(`selftest ok: ${ir.entries.length} entries, sha256:${sha}`);
}

function isMain() {
  try {
    return process.argv[1] && fileURLToPath(import.meta.url) === fs.realpathSync(process.argv[1]);
  } catch { return false; }
}

async function loadDefaultAdapter(argv) {
  const ai = argv.indexOf('--adapter');
  const explicit = ai >= 0 ? argv[ai + 1] : process.env.F2U_ADAPTER;
  const candidate = explicit
    ? path.resolve(explicit)
    : fileURLToPath(new URL('../node_modules/figma-adapter/translator/translator.bundle.mjs', import.meta.url));
  if (!fs.existsSync(candidate)) return {};
  const mod = await import(pathToFileURL(candidate).href);
  return { fig2design: mod.fig2design, fig2designPath: candidate, resolveDesign: mod.resolveDesign };
}

if (isMain()) {
  const args = process.argv.slice(2);
  if (args.includes('--selftest')) { selftest(); process.exit(0); }
  const positional = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--adapter') { i++; continue; }
    positional.push(args[i]);
  }
  const [file, nodeId] = positional;
  if (!file) { console.error(usage); process.exit(2); }
  const adapter = await loadDefaultAdapter(args);
  let doc;
  if (file.toLowerCase().endsWith('.zip')) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'f2u-render-zip-'));
    try {
      const designPath = designJsonOf(file, tmp, adapter);
      doc = documentOf(designPath, adapter).document;
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  } else {
    doc = documentOf(file, adapter).document;
  }
  const ir = renderDocument(doc, nodeId ?? null);
  process.stdout.write(stringify(ir));
}
