import { collect, finish, canon } from '../core/reconcile.mjs';
import { NONE, PASS, parseConstField } from '../core/rows.mjs';
import { cellsOf, kindOf } from '../frontend/figma/figma.mjs';
import { isMasterType } from './model.mjs';
import { additiveRule, placementStructure, planComponents } from './builtin.mjs';
import { parseGid, gidOf, GID_FILE, parseType, objectOf, goOf, childrenOf, parentOf, membersOf, componentsOf as partsOf, sourceChain } from '../backend/unity/unityfile.mjs';
import { fold, mintFileId } from '../backend/unity/ids.mjs';
import { isObject, defines, whole, memberOfDef, relOf } from './context.mjs';
import { valueAt, sourceAssetKeys } from './mu.mjs';
import {
  DYNAMIC_LAYOUT_PROPS, DEFAULT_LAYOUT_PROPERTIES, DEFAULT_LAYOUT_SLOTS, isBuiltinLayoutRow, isLayoutField,
  isLayoutProperty, pairedConstraintLayout,
} from './recipes/layout.mjs';

const BLOCKING = new Set(['conflict', 'ambiguous', 'unplaced', 'unplaceable']);
const SELF = '@self';

const baseMemo = new WeakMap();
const ruleMemo = new WeakMap();

const quantizeNum = n => {
  if (typeof n !== 'number' || !Number.isFinite(n)) return n;
  const q = Math.round(n * 1e4) / 1e4;
  return Object.is(q, -0) ? 0 : q;
};

export const quantize = v => {
  if (typeof v === 'number') return quantizeNum(v);
  if (Array.isArray(v)) return v.map(quantize);
  if (v && typeof v === 'object') {
    const out = {};
    for (const [k, x] of Object.entries(v)) out[k] = quantize(x);
    return out;
  }
  return v;
};

const best = rows => {
  if (rows.length < 2) return rows;
  const t = Math.min(...rows.map(r => r.table ?? -1));
  return rows.filter(r => (r.table ?? -1) === t);
};

const decide = (ctx, e, R = rulesFor(ctx)) => {
  for (const n of e.names) {
    const object = r => n.at === 'component' && relOf(n) === '' && isObject(ctx, r[2]);
    const rows = best((R.byKey.get(n.key) ?? []).filter(r => whole(r) && (r[2] === NONE || r[2] === PASS || object(r) || (parseType(r[2]) && r[2] !== 'type:1'))));
    const none = rows.find(r => r[2] === NONE);
    if (none) return { kind: NONE, key: n.key, rows: [none] };
    const pass = rows.find(r => r[2] === PASS);
    if (pass) return { kind: PASS, key: n.key, rows: [pass] };
    if (n.at === 'component' && relOf(n) === '') {
      const o = rows.find(r => isObject(ctx, r[2]));
      if (o) return { kind: 'object', key: n.key, rows: [o], unity: o[2] };
    }
    const types = rows.filter(r => parseType(r[2]) && r[2] !== 'type:1');
    if (types.length) return { kind: 'types', key: n.key, rows: types };
  }
  return { kind: 'types', key: null, rows: [] };
};

export const componentsOf = decide;

const FIELD_ALIASES = {
  'fillPaints': ['fillPaints', 'fills'],
  'sprite': ['fillPaints', 'fills'],
  'strokePaints': ['strokePaints', 'strokes'],
  'effects': ['effects'],
  'textData.characters': ['textData.characters', 'characters', 'textData'],
  'textData.characterStyleIDs': ['textData.characterStyleIDs', 'characterStyleIDs', 'textData'],
  'textData.styleOverrideTable': ['textData.styleOverrideTable', 'styleOverrideTable', 'textData'],
  'styledTextSegments': ['styledTextSegments', 'characters', 'textData'],
  'size.x': ['size.x', 'size', 'width'],
  'size.y': ['size.y', 'size', 'height'],
  'fontName': ['fontName', 'fontFamily', 'fontStyle'],
  'cornerRadius': ['cornerRadius', 'rectangleCornerRadii'],
  'layoutMode': ['layoutMode', 'stackMode'],
  'itemSpacing': ['itemSpacing', 'stackSpacing'],
  'paddingLeft': ['paddingLeft', 'stackHorizontalPadding'],
  'paddingRight': ['paddingRight', 'stackPaddingRight', 'stackHorizontalPadding'],
  'paddingTop': ['paddingTop', 'stackVerticalPadding'],
  'paddingBottom': ['paddingBottom', 'stackPaddingBottom', 'stackVerticalPadding'],
  'primaryAxisAlignItems': ['primaryAxisAlignItems', 'stackPrimaryAlignItems'],
  'counterAxisAlignItems': ['counterAxisAlignItems', 'stackCounterAlignItems'],
  'primaryAxisSizingMode': ['primaryAxisSizingMode', 'stackPrimarySizing'],
  'counterAxisSizingMode': ['counterAxisSizingMode', 'stackCounterSizing'],
  'drawn': ['drawn', 'fills', 'fillPaints', 'strokes', 'strokePaints', 'effects', 'strokeWeight'],
};

const fieldMatches = (fields, path) => {
  if (!fields || fields.length === 0) return false;
  const set = fields instanceof Set ? fields : new Set(fields);
  if (set.has(path)) return true;
  if (path.startsWith('fillPaints.')) return set.has('fillPaints') || set.has('fills');
  if (path.startsWith('strokePaints.')) return set.has('strokePaints') || set.has('strokes');
  if (path.startsWith('effects.')) return set.has('effects');
  if (path.startsWith('transform.')) return set.has('transform') || set.has('relativeTransform') || set.has('x') || set.has('y') || set.has('rotation');
  if (path.startsWith('textData.')) return set.has('textData') || set.has(path.slice('textData.'.length));
  const aliases = FIELD_ALIASES[path];
  return aliases ? aliases.some(a => set.has(a)) : false;
};

const cellMapCache = new WeakMap();
const rawCellMap = node => {
  if (!node) return null;
  if (cellMapCache.has(node)) return cellMapCache.get(node);
  const m = new Map();
  for (const c of cellsOf(node)) if (!c.synthetic) m.set(c.path, c.v);
  cellMapCache.set(node, m);
  return m;
};

const classifyCell = (e, cell, isDerived, masterNode, slotMasterNode = null, swapped = false) => {
  if (!isDerived) return { overrideSource: cell.synthetic ? 'synthetic' : 'own', inherited: false };
  if (cell.synthetic) return { overrideSource: 'synthetic', inherited: true };
  const prov = e.node.provenance;
  const baseNode = (!swapped && slotMasterNode) ? slotMasterNode : (masterNode ?? slotMasterNode);
  const baseCells = rawCellMap(baseNode);
  const baseHas = Boolean(baseCells && baseCells.has(cell.path));
  const baseValue = baseHas ? baseCells.get(cell.path) : undefined;

  if (prov?.hasProvenance) {
    if (prov.swappedTo && cell.decl === 'ref.component') return { overrideSource: 'swapped', inherited: false };
    if (fieldMatches(prov.propFields, cell.path)) return { overrideSource: 'component-prop', inherited: false };
    if (fieldMatches(prov.overriddenFields, cell.path)) return { overrideSource: 'overridden', inherited: false };
    if (prov.uniformScaleFactor && fieldMatches(prov.uniformScaleFactor.scaledFields, cell.path)) return { overrideSource: 'overridden', inherited: false };
    if (fieldMatches(prov.derivedFields, cell.path)) {
      if (baseHas && canon(cell.v) === canon(baseValue)) return { overrideSource: 'inherited', inherited: true };
      return { overrideSource: 'derived-layout', inherited: false, derived: true };
    }
    if (baseHas && canon(cell.v) !== canon(baseValue)) return { overrideSource: 'overridden', inherited: false };
    return { overrideSource: 'inherited', inherited: true };
  }
  if (baseHas) {
    return canon(baseValue) === canon(cell.v)
      ? { overrideSource: 'inherited', inherited: true }
      : { overrideSource: 'overridden', inherited: false };
  }
  return baseNode
    ? { overrideSource: 'overridden', inherited: false }
    : { overrideSource: 'own', inherited: false };
};

export function sourceBaseOf(ctx) {
  const cached = baseMemo.get(ctx.ws);
  const generated = ctx.req?.generatedComponents;
  const { prefabSlots } = ctx.req ?? {};
  if (cached && cached.generated === generated && cached.prefabSlots === prefabSlots
    && (!generated?.length || cached.rows === ctx.rowIndex)) return cached.base;
  const entries = ctx.ws.sessions.flatMap(s => s.index.all.filter(e => !e.internal));
  const { expanded, inserted: mounts, hosts, inherited: inheritedBy } = placementStructure(ctx, entries);
  const auto = new Set(generated);
  const inlineKeys = new Map();
  const idOf = e => e.names[0].key;
  const byId = new Map(entries.map(e => [idOf(e), e]));
  const nameFor = (e, token) => e.names.find(n => n.at === 'component' && n.token === token) ?? null;
  const enclosingInst = e => {
    if (mounts.has(e)) return null;
    // A generated host may configure a nested instance differently from
    // that instance's original definition. Its saved members are the base.
    if (inheritedBy.has(e)) return inheritedBy.get(e);
    for (let x = e.parent; x; x = x.parent) {
      if (x.node.type === 'INSTANCE' && x.node.component !== undefined && !expanded.has(x)) return x;
      if (mounts.has(x)) return null;
    }
    return null;
  };
  const isPlacedMaster = e => !e.internal && isMasterType(e.node)
    && e.parent != null && e.parent.node.type !== 'CANVAS' && e.parent.node.type !== 'COMPONENT_SET';
  const enclosingPlacedMaster = e => {
    for (let x = e; x; x = x.parent) if (isPlacedMaster(x)) return x;
    return null;
  };
  const masterEntryOf = (token, n) => {
    const auth = ctx.ws.authoritative.get(token);
    if (auth) {
      const m = n ? memberOfDef(auth, n) : auth;
      if (m) return { entry: m, authoritative: !m.internal };
    }
    const dep = ctx.ws.internalMasters?.get(token);
    if (dep) {
      const m = n ? memberOfDef(dep, n) : dep;
      if (m) return { entry: m, authoritative: false };
    }
    return null;
  };

  const depMasters = new Map();
  const ensureMasterByToken = (token, rel = '') => {
    const key = rel === '' ? token : `${token}/${rel}`;
    const nLike = { key, token };
    const hit = masterEntryOf(token, nLike);
    const placed = hit?.entry && enclosingPlacedMaster(hit.entry);
    if (hit?.authoritative && !placed && byId.has(idOf(hit.entry))) return { id: idOf(hit.entry), entry: hit.entry };
    const id = `master:${key}`;
    if (!depMasters.has(id)) {
      const depEntry = hit?.entry ?? null;
      const facts = { [SELF]: { set: { $ref: id } } };
      // Use the same variant-then-set precedence as the instance's names.
      // A project can bind a single prefab to an entire component set.
      const set = masterEntryOf(token)?.entry.node.componentSet;
      const names = [{ key, reach: 'spec' }];
      if (set && set !== token) names.push({ key: rel ? `${set}/${rel}` : set, reach: 'spec' });
      const nodeObj = {
        id,
        parent: null,
        order: depMasters.size,
        from: null,
        proto: null,
        names,
        facts,
        entry: depEntry,
        virtual: !depEntry,
        anchor: true,
      };
      depMasters.set(id, nodeObj);
      if (depEntry?.node.type === 'INSTANCE' && depEntry.node.component && depEntry.node.component !== token) {
        const inner = ensureMasterByToken(depEntry.node.component, '');
        if (inner && inner.id !== id) nodeObj.from = inner.id;
      }
    }
    return { id, entry: depMasters.get(id).entry };
  };

  const masterOf = (e, n) => {
    if (!n) return null;
    const token = n.token;
    const hit = masterEntryOf(token, n);
    if (hit?.authoritative && !enclosingPlacedMaster(hit.entry) && hit.entry !== e && byId.has(idOf(hit.entry))) return { id: idOf(hit.entry), entry: hit.entry };
    const rel = relOf(n) ?? '';
    const res = ensureMasterByToken(token, rel);
    const mNode = depMasters.get(res.id);
    if (mNode && mNode.parent === null && rel !== '' && e.parent) {
      const up = nameFor(e.parent, token);
      const upM = up ? masterOf(e.parent, up) : null;
      if (upM && depMasters.has(upM.id)) mNode.parent = upM.id;
    }
    return res;
  };

  const nodes = [];
  const overrideSourceByNode = new Map();
  const rootsSeen = new Map();
  for (const e of entries) {
    const sid = idOf(e);
    const enc = enclosingInst(e);
    const placedM = enclosingPlacedMaster(e);
    const usePlacedSlot = Boolean(placedM && placedM !== e && (!enc || placedM.depth > enc.depth));
    let from = null;
    let proto = null;
    let effectiveMasterEntry = null;
    let slotMasterEntry = null;
    let isSwapped = false;

    if (placedM === e) {
      const ownName = e.names.find(n => n.at === 'component' && relOf(n) === '') ?? null;
      const ownMaster = ownName ? masterOf(e, ownName) : null;
      from = ownMaster?.id ?? null;
      effectiveMasterEntry = ownMaster?.entry ?? null;
    } else if (e.node.type === 'INSTANCE' && e.node.component !== undefined && !expanded.has(e)) {
      const ownName = nameFor(e, e.node.component);
      const ownMaster = ownName && (!defines(ctx, e, ownName) || placedM) ? masterOf(e, ownName) : null;
      const enclosing = usePlacedSlot ? placedM : enc;
      const placedTok = placedM ? (placedM.node.component ?? placedM.names.find(n => n.at === 'component' && relOf(n) === '')?.token ?? null) : null;
      const encTok = usePlacedSlot ? placedTok : enc?.node.component;
      if (mounts.has(e)) {
        // An independent instance has a prototype but no inherited member.
        // It cannot claim a fixed sibling using the same prefab.
        proto = ownMaster?.id ?? null;
        effectiveMasterEntry = ownMaster?.entry ?? null;
      } else if (enclosing && encTok) {
        const slotName = nameFor(e, encTok);
        const slotMaster = slotName && (!defines(ctx, e, slotName) || placedM) ? masterOf(e, slotName) : null;
        // Assigned slot children can have live IDs absent from the enclosing
        // definition. A virtual member has no prototype to instantiate.
        from = slotMaster?.entry ? slotMaster.id : ownMaster?.id ?? slotMaster?.id ?? null;
        const slotComp = slotMaster?.entry?.node?.component ?? null;
        const swapped = !inheritedBy.has(e) && Boolean(
          e.node.wasComponent
          || e.node.provenance?.swappedTo
          || (slotComp && slotComp !== e.node.component)
        );
        if (swapped && ownMaster && ownMaster.id !== from) proto = ownMaster.id;
        effectiveMasterEntry = ownMaster?.entry ?? slotMaster?.entry ?? null;
        slotMasterEntry = slotMaster?.entry ?? null;
        isSwapped = swapped;
      } else {
        const wasTok = e.node.wasComponent ?? e.node.provenance?.swappedTo?.wasToken ?? null;
        if (wasTok && wasTok !== e.node.component) {
          const wasM = ensureMasterByToken(wasTok, '');
          from = wasM?.id ?? ownMaster?.id ?? null;
          proto = ownMaster?.id ?? null;
        } else {
          from = ownMaster?.id ?? null;
        }
        effectiveMasterEntry = ownMaster?.entry ?? null;
      }
    } else if (usePlacedSlot) {
      const placedTok = placedM.node.component ?? placedM.names.find(n => n.at === 'component' && relOf(n) === '')?.token ?? null;
      const slotName = placedTok ? nameFor(e, placedTok) : null;
      const slotMaster = slotName ? masterOf(e, slotName) : null;
      from = slotMaster?.id ?? null;
      effectiveMasterEntry = slotMaster?.entry ?? null;
      slotMasterEntry = slotMaster?.entry ?? null;
    } else if (enc) {
      const slotName = nameFor(e, enc.node.component);
      const slotMaster = slotName && !defines(ctx, e, slotName) ? masterOf(e, slotName) : null;
      from = slotMaster?.id ?? null;
      effectiveMasterEntry = slotMaster?.entry ?? null;
      slotMasterEntry = slotMaster?.entry ?? null;
    }

    const isDerived = from != null || proto != null;
    const localKey = x => {
      if (x.at !== 'component' || (!expanded.size && !mounts.size)) return x.key;
      for (let owner = e; owner; owner = owner.parent) {
        // A newly mounted subtree has its own lineage. Never let the old
        // host member bind it back to the default we are about to remove.
        if (owner.node.component === x.token || owner.node.componentSet === x.token) {
          if (!expanded.has(owner)) break;
        } else if (!mounts.has(owner)) continue;
        const alias = `inline:${x.key}`;
        inlineKeys.set(x.key, alias);
        return alias;
      }
      return x.key;
    };
    const names = e.names.map(x => ({
      key: localKey(x),
      reach: x.at === 'own' || x.at === 'only' || (x.at === 'component' && !placedM && defines(ctx, e, x) && !(x.token === ctx.req.componentRoot && relOf(x)))
        ? 'spec'
        : x.at === 'component'
          ? 'comp'
          : 'gen',
      at: x.at,
      token: x.token,
      ...(x.at === 'component' ? { role: relOf(x) ? 'member' : 'root' } : {}),
    }));

    const cells = cellsOf(e.node);
    const facts = {};
    const srcByPath = new Map();
    // A RectTransform position depends on the parent frame and the child's
    // pivot offset. An unchanged Figma top-left can need a new anchored
    // position when just the width or height of either frame changes.
    const frameMaster = isSwapped ? effectiveMasterEntry : slotMasterEntry ?? effectiveMasterEntry;
    const reflow = new Set();
    if (isDerived && frameMaster && auto.size && names.some(n => auto.has(n.token))) {
      const sizeChanged = (a, b, axis) => typeof a?.node.size?.[axis] === 'number'
        && typeof b?.node.size?.[axis] === 'number' && a.node.size[axis] !== b.node.size[axis];
      for (const [axis, position] of [['x', 'transform.m02'], ['y', 'transform.m12']]) {
        if (sizeChanged(e.parent, frameMaster.parent, axis)) {
          reflow.add(`size.${axis}`);
          reflow.add(position);
        }
        if (sizeChanged(e, frameMaster, axis)) reflow.add(position);
      }
    }
    for (const c of cells) {
      const classification = classifyCell(
        e, c, isDerived,
        effectiveMasterEntry?.node ?? null,
        slotMasterEntry?.node ?? null,
        isSwapped
      );
      const { overrideSource, inherited, derived } = classification.inherited && reflow.has(c.path)
        ? { overrideSource: 'derived-layout', inherited: false, derived: true } : classification;
      srcByPath.set(c.path, overrideSource);
      const isFrameRelative = c.path.startsWith('transform.') || c.path === 'size.x' || c.path === 'size.y';
      facts[c.path] = {
        set: c.v,
        ...(inherited ? { inherited } : {}),
        ...(derived ? { derived: true } : {}),
        ...(isFrameRelative ? { frameRelative: true } : {}),
      };
    }
    facts[SELF] = { set: { $ref: sid } };
    overrideSourceByNode.set(sid, srcByPath);

    const order = e.parent ? e.parent.children.indexOf(e) : (rootsSeen.set(e, rootsSeen.size), rootsSeen.get(e));
    // An instance can add layers that are absent from its definition. Keep
    // their own component lineage: a slot may contain another bound instance.
    // A missing library alone is not evidence that a layer was inserted.
    const inserted = mounts.has(e) || (enc && !usePlacedSlot && !slotMasterEntry
      && (e.parent.node.componentPropertyReferences?.slotContentId != null || masterEntryOf(enc.node.component)));
    nodes.push({ id: sid, parent: e.parent ? idOf(e.parent) : null, order, from, proto, names, facts, entry: e,
      ...(inserted ? { inserted: true } : {}) });
  }

  const typeKeys = new Set(entries.flatMap(e => e.names.filter(x => x.at === 'type').map(x => x.key)));
  const componentKeys = new Set([
    ...entries.flatMap(e => e.names.filter(x => x.at === 'component').map(x => x.key)),
    ...[...depMasters.values()].flatMap(n => n.names.map(x => x.key)),
  ]);
  const allNodes = [
    ...nodes,
    ...[...depMasters.values()].map(({ entry, virtual, ...rest }) => rest),
  ];
  const base = { entries, nodes: allNodes, byId, idOf, typeKeys, componentKeys, overrideSourceByNode, inlineKeys, mounts, hosts };
  baseMemo.set(ctx.ws, { generated, prefabSlots, rows: generated?.length ? ctx.rowIndex : null, base });
  return base;
}

function companionFacts(node) {
  const facts = Object.fromEntries(cellsOf(node).map(x => [x.path, x.v]));
  if (node.layoutWrap && node.children?.length) {
    facts.$items = node.children.filter(c => c.visible !== false)
      .map(c => ({ positioning: c.layoutPositioning, width: c.size?.x, height: c.size?.y,
        x: c.transform?.m02 ?? c.relativeTransform?.[0]?.[2], y: c.transform?.m12 ?? c.relativeTransform?.[1]?.[2] }));
  }
  return facts;
}

function companionProperties(ctx) {
  const byProperty = new Map();
  for (const [script, field, paths] of ctx.req.companionWrites ?? []) {
    const key = canon([field,paths[0]]);
    if (!byProperty.has(key)) byProperty.set(key,new Map());
    const providers = byProperty.get(key);
    if (providers.has(script)) throw new Error('ambiguous companion: ' + key);
    providers.set(script, paths.slice(1));
  }
  const held = new Map();
  if (byProperty.size) {
    for (const node of Object.values(ctx.held ?? {}))
      for (const c of node?.comps ?? []) if (c.gid && c.script) held.set(c.gid,c.script);
  }
  return (field,target,property) => {
    if (!byProperty.size) return [];
    const providers = byProperty.get(canon([field,property]));
    if (!providers) return [];
    const g = parseGid(target);
    const model = g && !held.has(target) && g.type===GID_FILE && ctx.unityFile(g.guid)?.model;
    const script = held.get(target) ?? parseType(target)?.script ??
      (model && objectOf(model,g,ctx.sourceOf)?.members?.m_Script?.guid);
    return providers.get(script) ?? [];
  };
}

function compileRules(ctx, base) {
  if (ruleMemo.has(ctx)) return ruleMemo.get(ctx);
  // A private master only needs the targets of names in its own source tree
  // and prototype chain. Asset and font lookups still see the full row index.
  const names = ctx.req.componentRoot && new Set(base.nodes.flatMap(n => n.names.map(x => x.key)));
  const rows = names ? ctx.rows.filter(row => names.has(row[0]) || base.inlineKeys.has(row[0])) : ctx.rows;
  const tables = [];
  const declarations = new Map();
  const lowered = [];
  const loweredByKey = new Map();
  const additional = companionProperties(ctx);
  const records = [];
  const pairedGoByKey = new Map();
  for (const r of rows) {
    if (r.table === ctx.recordTable) continue;
    if (whole(r) && r.target.family === 'unity' && isObject(ctx, r[2]) && !pairedGoByKey.has(r[0])) {
      pairedGoByKey.set(r[0], r[2]);
    }
  }
  const emit = (r, k) => {
    (tables[r.table] ??= []).push(k);
    declarations.set(k, r);
    const l = { k, row: r };
    lowered.push(l);
    if (!loweredByKey.has(k[0])) loweredByKey.set(k[0], []);
    loweredByKey.get(k[0]).push(l);
    // Inline placements retain authored type and field declarations, without
    // resolving the prefab member IDs belonging to a different hierarchy.
    const alias = base.inlineKeys.get(k[0]);
    if (alias && r.target.family !== 'unity') emit(r, [alias, ...k.slice(1)]);
  };
  const inSamePrefabSubtree = (key, target) => {
    const pg = parseGid(target);
    if (!pg || pg.type !== GID_FILE) return false;
    const paired = pairedGoByKey.get(key);
    if (!paired) return true;
    const pgo = parseGid(paired);
    if (!pgo || pgo.guid !== pg.guid) return false;
    const f = ctx.unityFile(pg.guid)?.model;
    if (!f) return true;
    const tgo = goOf(f, pg, ctx.sourceOf);
    if (!tgo) return true;
    let cur = tgo;
    for (let depth = 0; cur && depth < 64; depth++) {
      const curGid = cur.prefab && cur.prefab !== '0'
        ? gidOf(GID_FILE, pg.guid, `${fold([cur.prefab, cur.object])}`, '0')
        : gidOf(GID_FILE, pg.guid, `${cur.object}`, '0');
      if (curGid === paired) return true;
      cur = parentOf(f, cur, ctx.sourceOf);
    }
    return false;
  };

  const minArchetypeTable = new Map();
  const winningArchetypesByKey = new Map();
  const shadowedByKey = new Map();
  const isWholeArch = r =>
    r.table !== ctx.recordTable && whole(r) &&
    (r.target.none || r.target.pass || (r.target.family === 'type' && r[2] !== 'type:1'));
  for (const [key, keyRows] of ctx.rowIndex.byKey) {
    let minTab = Infinity;
    for (const r of keyRows) if (isWholeArch(r) && r.table < minTab) minTab = r.table;
    if (minTab === Infinity) continue;
    minArchetypeTable.set(key, minTab);
    const winTypes = new Set(keyRows.filter(r => r.table === minTab && whole(r) && r.target.family === 'type' && r[2] !== 'type:1').map(r => r[2]));
    winningArchetypesByKey.set(key, winTypes);
    const shadowed = new Set(keyRows.filter(r => r.table > minTab && whole(r) && r.target.family === 'type' && r[2] !== 'type:1' && !winTypes.has(r[2])).map(r => r[2]));
    if (shadowed.size > 0) shadowedByKey.set(key, shadowed);
  }

  for (const r of rows) {
    if (r.table === ctx.recordTable) { records.push(r); continue; }
    const [key, field, target, prop] = r;
    const minTab = minArchetypeTable.get(key);
    const shadowed = shadowedByKey.get(key);
    if (minTab !== undefined && r.table > minTab && r.target.family === 'type' && target !== 'type:1') {
      if (whole(r)) continue;
      if (shadowed?.has(target)) continue;
    }
    if (whole(r)) {
      if (r.target.none) emit(r, [key, '', NONE, '']);
      else if (r.target.pass) emit(r, [key, '', PASS, '']);
      else if (r.target.family === 'unity' && isObject(ctx, target)) emit(r, [key, '', `=${target}`, '']);
      else if (r.target.family === 'type' && target !== 'type:1') emit(r, [key, '', `./${target}`, '']);
      continue;
    }
    const attr = field === '' ? SELF : field;
    const isType = r.target.family === 'type';
    let at;
    if (isType) {
      at = target === 'type:1' ? '.' : `./${target}`;
    } else if (base.componentKeys.has(key) && parseGid(target)?.type === GID_FILE && inSamePrefabSubtree(key, target)) {
      at = `./src:${target}`;
    } else {
      at = `=${target}`;
    }
    emit(r, [key, attr, at, prop]);
    for (const sibling of additional(attr,target,prop)) {
      const explicit = ctx.rowIndex.byKey.get(key)?.some(other =>
        other.table === r.table && other[1] === field && other[2] === target && other[3] === sibling);
      if (!explicit) emit(r,[key,attr,at,sibling]);
    }
  }
  for (let i = 0; i < tables.length; i++) tables[i] ??= [];
  const compiled = {
    rows,
    byKey: ctx.rowIndex.byKey,
    objectRows: ctx.rowIndex.objectRows,
    winningArchetypesByKey,
    tables, lowered, loweredByKey, records, declarations,
  };
  ruleMemo.set(ctx, compiled);
  return compiled;
}

const rulesFor = ctx => compileRules(ctx, sourceBaseOf(ctx));

const registerPart = (parts, counts, { cls, script, typeName, ordinal }, cg) => {
  const keys = [];
  if (cls > 0) keys.push(cls === 114 && script ? `type:${cls}:${script}` : `type:${cls}`);
  if (typeName && (cls === 0 || ![1, 4, 114, 222, 223, 224, 225].includes(cls))) {
    keys.push(`type:builtin:${typeName}`);
    if (!typeName.includes('.')) keys.push(`type:builtin:UnityEngine.${typeName}`);
  }
  for (const base of keys) {
    const ord = typeof ordinal === 'number' ? ordinal : (counts.get(base) ?? 0);
    counts.set(base, Math.max(counts.get(base) ?? 0, ord + 1));
    if (ord === 0) parts[base] ??= cg;
    parts[`${base}#${ord}`] = cg;
  }
};

function targetOf(ctx, seeds) {
  const nodes = new Map();
  const files = new Set(), loaded = new Set();
  const claimPairs = [];
  const claimReasons = new Map();
  const add = n => { if (!nodes.has(n.id)) nodes.set(n.id, n); return nodes.get(n.id); };

  const collectClaims = list => {
    for (const c of list ?? []) {
      if (Array.isArray(c) && typeof c[0] === 'string' && typeof c[1] === 'string') {
        claimPairs.push([c[0], c[1]]);
      } else if (c && typeof c === 'object' && typeof c.target === 'string' && typeof c.prop === 'string') {
        claimPairs.push([c.target, c.prop]);
        if (typeof c.reason === 'string') claimReasons.set(canon([c.target, c.prop]), c.reason);
      }
    }
  };
  collectClaims(ctx.req.claims);

  const loadFile = guid => {
    if (files.has(guid)) return;
    files.add(guid);
    const f = ctx.unityFile(guid)?.model;
    if (!f) return;
    loaded.add(guid);
    const sources = new Set();
    const emit = g => (g.prefab && g.prefab !== '0'
      ? gidOf(GID_FILE, guid, `${fold([g.prefab, g.object])}`, '0')
      : gidOf(GID_FILE, guid, `${g.object}`, '0'));
    const visit = (g, parent, order) => {
      const o = objectOf(f, g, ctx.sourceOf);
      if (!o) return;
      const inInstance = g.prefab && g.prefab !== '0';
      if (inInstance && o.guid) sources.add(o.guid);
      const id = emit(g);
      const parts = {};
      const counts = new Map();
      const chain = sourceChain(f, g, ctx.sourceOf);
      const from = chain[0] ?? null;
      for (const srcId of chain) {
        parts[`src:${srcId}`] = id;
        const p = parseGid(srcId);
        if (p?.guid) sources.add(p.guid);
      }
      parts[`src:${id}`] ??= id;
      for (const c of partsOf(f, g, ctx.sourceOf)) {
        const co = objectOf(f, c, ctx.sourceOf);
        if (!co) continue;
        const cg = emit(c);
        registerPart(parts, counts, { cls: co.classId, script: co.members?.m_Script?.guid ?? null, typeName: co.typeName }, cg);
        const cChain = sourceChain(f, c, ctx.sourceOf);
        for (const srcId of cChain) parts[`src:${srcId}`] = cg;
        parts[`src:${cg}`] ??= cg;
      }
      add({ id, parent, order, from, parts, instantiable: parent == null });
      const kidIds = [];
      (childrenOf(f, g, ctx.sourceOf) ?? []).forEach((k, i) => {
        const kidId = emit({ ...k.g, type: GID_FILE, guid });
        visit({ ...k.g, type: GID_FILE, guid }, id, i);
        kidIds.push(kidId);
      });
      for (const kidId of kidIds) {
        const cp = nodes.get(kidId)?.parts;
        if (!cp) continue;
        for (const [k, v] of Object.entries(cp)) {
          if (k.startsWith('src:') && !(k in parts)) parts[k] = v;
        }
      }
    };
    let order = 0;
    for (const [id, b] of f.blocks) {
      if (b.cls !== 1 || b.stripped) continue;
      const g = { type: GID_FILE, guid, object: id, prefab: '0' };
      if (!parentOf(f, g, ctx.sourceOf)) visit(g, null, order++);
    }
    for (const [id, b] of f.blocks) {
      if (b.cls !== 1001 || b.stripped) continue;
      const inst = membersOf(f, id)?.members;
      const parent = inst?.m_Modification?.m_TransformParent?.$ref;
      const src = inst?.m_SourcePrefab?.guid;
      if ((parent != null && `${parent}` !== '0') || !src) continue;
      loadFile(src);
      for (const n of [...nodes.values()]) {
        const p = parseGid(n.id);
        if (p?.guid === src && n.parent === null) visit({ type: GID_FILE, guid, object: p.object, prefab: id }, null, order++);
      }
    }
    for (const s of sources) loadFile(s);
  };

  const expandInstance = (g, h) => {
    const assetGuid = h.prefab?.assetGuid ?? h.source;
    if (!assetGuid) return false;
    loadFile(assetGuid);
    const sceneId = (obj, prefab) => gidOf(g.type, g.guid, obj, prefab);
    const srcNodes = [...nodes.values()].filter(n => parseGid(n.id)?.guid === assetGuid);
    const rootSrc = gidOf(GID_FILE, assetGuid, g.object, '0');
    if (!nodes.has(rootSrc)) return false;
    const rename = id => { const p = parseGid(id); return p && p.guid === assetGuid ? sceneId(p.object, g.prefab) : null; };
    const under = new Set([rootSrc]);
    for (let grew = true; grew;) { grew = false; for (const n of srcNodes) if (!under.has(n.id) && under.has(n.parent)) { under.add(n.id); grew = true; } }
    const addedIds = [];
    for (const n of srcNodes) {
      if (!under.has(n.id)) continue;
      const id = rename(n.id), mh = ctx.held[id];
      if (mh?.claims) collectClaims(mh.claims);
      let parts = null;
      if (mh?.comps) {
        parts = {};
        const counts = new Map();
        for (const c of mh.comps) {
          const cg = c.gid ?? gidOf(g.type, g.guid, c.object, g.prefab);
          registerPart(parts, counts, { cls: c.cls ?? 0, script: c.script ?? null, typeName: c.type ?? c.typeName ?? null, ordinal: c.ordinal }, cg);
          parts[`src:${c.srcId ?? gidOf(GID_FILE, assetGuid, c.object, '0')}`] = cg;
        }
        parts[`src:${n.id}`] = id;
        for (const [k, targetInAsset] of Object.entries(n.parts ?? {})) {
          if (!k.startsWith('src:') || k in parts) continue;
          if (targetInAsset === n.id) parts[k] = id;
          else if (parts[`src:${targetInAsset}`]) parts[k] = parts[`src:${targetInAsset}`];
        }
      }
      add({ id, parent: n.id === rootSrc ? h.parent ?? null : rename(n.parent), order: n.order, from: n.id, parts });
      addedIds.push(id);
    }
    const rootInstId = rename(rootSrc);
    for (let i = addedIds.length - 1; i >= 0; i--) {
      const cn = nodes.get(addedIds[i]);
      if (!cn?.parts || cn.id === rootInstId) continue;
      const pn = nodes.get(cn.parent);
      if (!pn?.parts) continue;
      for (const [k, v] of Object.entries(cn.parts)) {
        if (k.startsWith('src:') && !(k in pn.parts)) pn.parts[k] = v;
      }
    }
    return true;
  };

  for (const s of seeds) {
    const g = parseGid(s);
    if (!g) continue;
    const h = ctx.held[s];
    if (h?.claims) collectClaims(h.claims);
    if (g.type === GID_FILE) { loadFile(g.guid); continue; }
    if (!h) { ctx.unseen.add(s); continue; }
    const assetGuid = h.prefab?.assetGuid ?? h.source ?? null;
    if (g.prefab !== '0' && assetGuid && expandInstance(g, h)) continue;
    let parts = null;
    if (h.comps) {
      parts = {};
      const counts = new Map();
      for (const c of h.comps) {
        const cg = c.gid ?? gidOf(g.type, g.guid, c.object, g.prefab ?? '0');
        registerPart(parts, counts, { cls: c.cls ?? 0, script: c.script ?? null, typeName: c.type ?? c.typeName ?? null, ordinal: c.ordinal }, cg);
        if (c.srcId) parts[`src:${c.srcId}`] = cg;
      }
    }
    const from = h.prefab?.srcChain?.[0] ?? (g.prefab !== '0' && assetGuid ? gidOf(GID_FILE, assetGuid, g.object, '0') : null);
    if (parts) {
      for (const sId of h.prefab?.srcChain ?? []) parts[`src:${sId}`] ??= s;
    }
    add({ id: s, parent: h.parent ?? null, order: typeof h.siblingIndex === 'number' ? h.siblingIndex : 0, from, parts });
  }
  for (const n of nodes.values()) {
    if (n.parent != null && !nodes.has(n.parent)) {
      if (!(n.parent in ctx.held) && parseGid(n.parent)) ctx.unseen.add(n.parent);
      n.parent = null;
    }
    if (n.from != null && !nodes.has(n.from)) {
      const fg = parseGid(n.from);
      if (fg?.type === GID_FILE && !loaded.has(fg.guid)) loadFile(fg.guid);
      if (!nodes.has(n.from)) {
        if (!(n.from in ctx.held) && fg) ctx.unseen.add(n.from);
        n.from = null;
      }
    }
  }
  return { nodes, loaded, claims: claimPairs, claimReasons };
}

const formatSuppressed = (suppressed, claimReasons) => suppressed.map(x => {
  const target = x.target?.node ?? x.target;
  const out = { ...x, ...(x.target !== undefined ? { target } : {}) };
  if (x.kind === 'claimed' && typeof target === 'string' && x.tattr) {
    const reason = claimReasons.get(canon([target, x.tattr]));
    if (reason) out.reason = reason;
  }
  return out;
});

// Members that bind a component as a value consume swaps as asset references.
// Its standalone component may still instantiate a completely different prefab.
// Keep this projection out of sourceBaseOf: mappings can change within a session.
function withAssetMembers(base, rules) {
  const members = new Set();
  for (const { k } of rules.lowered) {
    if (kindOf(k[1]) !== 'ref.component' || !k[3] || !k[2].startsWith('./src:') || !k[0].includes('/')) continue;
    if (rules.loweredByKey.get(k[0]).some(r => r.k[1] === '' && r.k[2].startsWith('='))) members.add(k[0]);
  }
  if (!members.size) return base;
  const slots = new Set(base.nodes.filter(n => n.names.some(x => x.reach === 'spec' && members.has(x.key))).map(n => n.id));
  const nodes = base.nodes.map(n => {
    if (slots.has(n.id)) return { ...n, from: null, proto: null };
    if (!slots.has(n.from) || n.entry?.node.type !== 'INSTANCE') return n;
    const names = n.names.filter(x => x.at !== 'component' || x.key !== x.token);
    return { ...n, proto: null, names };
  });
  return { ...base, nodes };
}

function targetScope(T, liveRecords, counterpart) {
  const ownerOf = new Map();
  for (const n of T.values()) { ownerOf.set(n.id, n); for (const id of Object.values(n.parts ?? {})) ownerOf.set(id, n); }
  const ownedRoots = new Set();
  for (const [s, t] of liveRecords) if (counterpart.get(s) === t) ownedRoots.add(t);
  const isMemberTarget = t => {
    const n = T.get(t), pf = n?.parent != null ? T.get(n.parent)?.from : null;
    if (!n?.from || !pf) return false;
    for (let x = T.get(n.from)?.parent; x != null; x = T.get(x)?.parent) if (x === pf) return true;
    return false;
  };
  const ownMemo = new Map();
  const ownsNode = t => {
    if (ownMemo.has(t)) return ownMemo.get(t);
    const n = T.get(t);
    const v = Boolean(n && (ownedRoots.has(t) || (n.parent != null && isMemberTarget(t) && ownsNode(n.parent))));
    ownMemo.set(t, v);
    return v;
  };
  const systemTarget = target => ownsNode(ownerOf.get(target)?.id ?? target);
  const assetRoot = target => {
    const owner = ownerOf.get(target);
    return owner != null && owner.parent == null && ownedRoots.has(owner.id);
  };
  return { ownerOf, systemTarget, assetRoot };
}

function readEffect(ctx, S, counterpart, scope, parentOf, imageDefaults, [sid, field], target, made) {
  if (field === SELF) return { value: { $ref: made?.unity ?? counterpart.get(sid) } };
  const constant = parseConstField(field);
  if (constant?.ok) return { value: constant.value };
  const e = S.byId.get(sid);
  if (!e) return { missing: 'missing source' };
  return valueAt(ctx, e, field, target, made?.cells?.(e), {
    parentEntry: parentOf(e), imageDefaults,
    assetRoot: !made && scope.assetRoot(target), imageDefault: !!made || scope.systemTarget(target),
  });
}

// Keep only the last workspace for each trust mode. Generated IDs are workspace
// data, while object snapshots and claims belong to the individual request.
const executing = ctx => ctx.req.projection === 'commit' || ctx.req.projection === 'targets';

function workspaceSlot(ctx, trust) {
  if (ctx.req.detachedNodes?.length || !ctx.planCache || ctx.req.refresh === true || ctx.req.claims?.length
    || (!executing(ctx) && Object.keys(ctx.held ?? {}).length)) return null;
  const { ws, rowIndex, writtenOverrides } = ctx;
  const { generated, generatedComponents, prefabSlots, componentSlots } = ctx.req;
  const made = ctx.req.made ?? [];
  const view = ctx.view();
  const key = executing(ctx) ? ctx.req.projection : trust ? 'trusted' : 'strict';
  const bindings = JSON.stringify([ctx.req.companionWrites, ctx.held, ctx.req.additiveTypes, ctx.req.refreshMaster]);
  const cached = ctx.planCache.get(key);
  if (cached && cached.bindings === bindings && cached.ws === ws && cached.rowIndex === rowIndex && cached.view === view
    && cached.writtenOverrides === writtenOverrides && cached.generated === generated && cached.generatedComponents === generatedComponents
    && cached.prefabSlots === prefabSlots && cached.componentSlots === componentSlots
    && cached.made.length === made.length && cached.made.every((id, i) => id === made[i])
    && [...cached.files].every(([guid, file]) => ctx.unityFile(guid) === file)) return cached;
  const slot = { bindings, ws, rowIndex, view, writtenOverrides, generated, generatedComponents, prefabSlots, componentSlots,
    made: [...made], files: new Map(), unseen: new Set() };
  ctx.planCache.set(key, slot);
  return slot;
}

function workspacePlan(ctx, trust, includeLeaves) {
  const slot = workspaceSlot(ctx, trust);
  const scoped = slot ? {
    ...ctx, unseen: slot.unseen,
    unityFile(guid) {
      const file = ctx.unityFile(guid);
      slot.files.set(guid, file);
      return file;
    },
  } : ctx;
  const plan = slot?.plan ?? buildPlan(scoped, null, trust);
  if (slot) {
    slot.plan = plan;
    // Sync still has to request unresolved objects on a cache hit.
    for (const id of slot.unseen) ctx.unseen.add(id);
  }
  if (!includeLeaves) return plan;
  const result = slot?.leaves ?? lowerLeaves(scoped, plan, null);
  if (slot) slot.leaves = result;
  return result;
}

export function planOf(ctx, place = null, trust = place != null) {
  return place ? buildPlan(ctx, place, trust) : workspacePlan(ctx, trust, false);
}

function buildPlan(ctx, place, trust) {
  const base = sourceBaseOf(ctx);
  const compiled = compileRules(ctx, base);
  const S = withAssetMembers(base, compiled);
  const R = place ? { ...compiled, tables: compiled.tables.map(t => [...t]) } : compiled;
  if (place) {
    const byId = new Map(S.nodes.map(n => [n.id, n]));
    for (const id of place.nodes ?? [place.node]) {
      const key = byId.get(id)?.names.find(x => x.reach === 'spec')?.key;
      if (!key) throw new Error(`node ${id} has no name of its own to place it by`);
      (R.tables[0] ??= []).push([key, '', `^${place.into}`, '']);
    }
  }
  const specOwner = new Map();
  for (const n of S.nodes) for (const x of n.names) if (x.reach === 'spec' && !specOwner.has(x.key)) specOwner.set(x.key, n.id);
  const made = new Set(ctx.req.made ?? []);
  const records = [
    ...R.records.map(r => [specOwner.get(r[0]), r[2]]),
    ...R.lowered.filter(l => l.k[1] === '' && l.k[2][0] === '=' && made.has(l.k[2].slice(1)) && specOwner.has(l.k[0]))
      .map(l => [specOwner.get(l.k[0]), l.k[2].slice(1)]),
  ].filter(([s]) => s);
  const seeds = new Set([
    ...R.rows.filter(r => !parseType(r[2]) && parseGid(r[2])).map(r => r[2]),
    ...(ctx.req.componentRoot ? [] : ctx.req.made ?? []), ...Object.keys(ctx.held),
  ]);
  const { nodes: T, loaded, claims, claimReasons } = targetOf(ctx, seeds);
  if (place) T.set(place.into, T.get(place.into) ?? { id: place.into, parent: null, order: 0, from: null, parts: {} });
  if (trust) {
    for (const id of seeds) {
      const g = parseGid(id);
      if (g && g.type !== GID_FILE && !T.has(id) && !(id in ctx.held)) T.set(id, { id, parent: null, order: 0, from: null, parts: null });
    }
  }
  const partIds = new Set([...T.values()].flatMap(n => Object.values(n.parts ?? {})));
  const gone = id => { if (T.has(id) || partIds.has(id)) return false; const g = parseGid(id); return g?.type === GID_FILE ? loaded.has(g.guid) : id in ctx.held && ctx.held[id] == null; };
  const absent = new Set();
  const alive = t => { if (!t.startsWith('=') || !gone(t.slice(1))) return true; absent.add(t.slice(1)); return false; };
  const tables = R.tables.map(t => t.filter(k => alive(k[2])));
  const live = records.filter(([, t]) => alive(`=${t}`));
  const written = (ctx.writtenOverrides ?? []).filter(w => Array.isArray(w) && w.length >= 3 && typeof w[0] === 'string' && typeof w[1] === 'string' && typeof w[2] === 'string').map(w => [w[0], w[1], w[2]]);
  const detached = ctx.req.componentRoot ? [] : (ctx.req.detachedNodes ?? []).map(k => specOwner.get(k)).filter(Boolean);
  const inheritedParts = R.lowered.filter(l => l.k[2].startsWith('./src:')).map(l => l.k[2].slice(2));
  const batch = collect({ nodes: S.nodes }, { nodes: [...T.values()], inheritedParts, complete: false }, tables, { records: live, claims, written, detached }, { declarations: R.declarations, insertions: true, execution: executing(ctx), targetsOnly: ctx.req.projection === 'targets' });
  const counterpart = new Map(batch.plan.pairs);
  const effectiveParentOf = effectiveParentFn(S, R);
  let scope;
  const out = finish(batch, c => {
    if (c.intent === 'unset' || c.target.node === undefined) return c.intent;
    scope ??= targetScope(T, live, counterpart);
    const defaults = new Map();
    const effect = readEffect(ctx, S, counterpart, scope, effectiveParentOf, defaults, c.by, c.target.node);
    return { set: quantize(defaults.size ? { ...effect, images: [...defaults.values()] } : effect) };
  });
  for (const id of out.needs) if (gone(id)) absent.add(id);
  out.needs = out.needs.filter(id => !absent.has(id));
  out.faults.push(...[...absent].sort().map(target => ({ kind: 'missing-target', target })));

  const supersededTypesBySeed = new Map();
  const supersededObjBySeed = new Map();
  const specWritePartsBySeed = new Map();
  for (const n of S.nodes) {
    const sid = n.id;
    const entry = n.entry ?? S.byId.get(sid);
    if (!entry) continue;
    const genName = n.names.find(x => x.reach === 'gen')?.key ?? entry.node?.type;
    const genArchs = genName ? R.winningArchetypesByKey.get(genName) : null;
    if (genArchs && genArchs.size > 0) {
      const d = decide(ctx, entry, R);
      // The generated root owns its visual layer. A nested project button
      // owns its own graphics, even when it also has an input binding.
      const autoRoot = ctx.req.componentRoot && entry === ctx.ws.authoritative.get(ctx.req.componentRoot);
      if (d.kind === 'types' && d.key && d.key !== genName && !(autoRoot && additiveRule(ctx.req, d))) {
        const won = new Set(d.rows.map(r => r[2]));
        const sup = new Set([...genArchs].filter(t => !won.has(t)));
        if (sup.size > 0) supersededTypesBySeed.set(sid, sup);
      } else if (d.kind === 'object' && d.key && d.key !== genName) {
        supersededObjBySeed.set(sid, new Set(genArchs));
      }
    }
    const specParts = new Set();
    for (const nm of n.names) {
      if (nm.reach !== 'spec') continue;
      for (const l of R.loweredByKey.get(nm.key) ?? []) {
        if (!whole(l.row) && l.row.target.family === 'type' && l.row[2] !== 'type:1') specParts.add(l.row[2]);
      }
    }
    if (specParts.size > 0) specWritePartsBySeed.set(sid, specParts);
  }
  out.superseded ??= [];
  if (supersededTypesBySeed.size > 0) {
    const templateParts = new Map();
    for (const c of out.plan.creates ?? []) {
      const sup = supersededTypesBySeed.get(c.seed);
      if (sup && Array.isArray(c.parts)) c.parts = c.parts.filter(p => !sup.has(p));
      // A fresh nested instance has no saved parts yet. Only its known
      // template can prove that a shadowed generic part is absent.
      if (sup && ctx.req.componentRoot && ctx.req.additiveTypes?.length && c.from)
        templateParts.set(c.seed, T.get(c.from)?.parts);
    }
    const isSupersededContributor = (sid, attr, tattr, partHint) => {
      const parts = templateParts.get(sid);
      if (!parts || Object.hasOwn(parts, partHint) || !supersededTypesBySeed.get(sid)?.has(partHint)) return null;
      const e = S.byId.get(sid);
      if (!e) return null;
      for (const n of e.names) {
        if (R.loweredByKey.get(n.key)?.some(l => l.k[1] === attr && l.k[2] === `./${partHint}` && l.k[3] === tattr))
          return n.at === 'type' ? partHint : null;
      }
      return null;
    };
    const filterWrites = list => list.filter(item => {
      const partHint = item.target?.part ?? null;
      const hitParts = item.by.map(([sid, attr]) => isSupersededContributor(sid, attr, item.attr, partHint));
      if (hitParts.length > 0 && hitParts.every(Boolean)) {
        out.suppressed.push({ kind: 'shadowed-archetype', source: item.by[0][0], attr: item.by[0][1], tattr: item.attr, target: hitParts[0] });
        return false;
      }
      return true;
    });
    out.plan.puts = filterWrites(out.plan.puts ?? []);
    out.plan.clears = filterWrites(out.plan.clears ?? []);
  }
  if (supersededTypesBySeed.size > 0 || supersededObjBySeed.size > 0) {
    out.faults = (out.faults ?? []).filter(f => {
      if (f.kind !== 'missing-part' || !f.part) return true;
      const supType = supersededTypesBySeed.get(f.source)?.has(f.part) ?? false;
      const supObj = (supersededObjBySeed.get(f.source)?.has(f.part) ?? false) && !(specWritePartsBySeed.get(f.source)?.has(f.part) ?? false);
      if (!supType && !supObj) return true;
      out.suppressed.push({ kind: 'shadowed-archetype', source: f.source, target: f.target, part: f.part });
      return false;
    });
  }
  out.supersededTypesBySeed = supersededTypesBySeed;
  return { S, R, T, out, claimReasons, liveRecords: live, claims, counterpart, effectiveParentOf, scope, declarations: batch.declarations };
}

const effectiveParentFn = (S, R) => {
  const passKeys = new Set(R.lowered.filter(l => l.k[2] === PASS && l.k[1] === '').map(l => l.k[0]));
  const passed = new Set(S.nodes.filter(n => n.names.some(x => (x.reach === 'spec' || x.reach === 'comp') && passKeys.has(x.key))).map(n => n.id));
  return e => {
    let x = e?.parent ?? null;
    while (x && passed.has(S.idOf(x))) x = x.parent;
    return x;
  };
};

const buildReplaces = (ctx, S, T, out, leaves, fresh, effectiveParentOf = null, imageDefaults = null) => {
  const rawReplaces = out.plan.replaces ?? [];
  if (rawReplaces.length === 0) return [];
  const resolveParent = effectiveParentOf ?? (e => e?.parent ?? null);
  const createBySeed = new Map((out.plan.creates ?? []).map(c => [c.seed, c]));
  const underSeed = root => {
    const set = new Set([root]);
    for (let grew = true; grew;) {
      grew = false;
      for (const n of S.nodes) if (!set.has(n.id) && set.has(n.parent)) { set.add(n.id); grew = true; }
    }
    return set;
  };
  return rawReplaces.map(r => {
    const tg = parseGid(r.to);
    const toAssetGuid = tg?.type === GID_FILE ? tg.guid : null;
    const sub = underSeed(r.seed);
    const keepOverrides = [];
    const seenKeep = new Set();
    const pushKeep = entry => {
      const k = canon([entry.source, entry.target, entry.property]);
      if (seenKeep.has(k)) return;
      seenKeep.add(k);
      keepOverrides.push(entry);
    };
    for (const l of leaves) {
      if (sub.has(l.at) && !l.clear) {
        pushKeep({ source: l.at, field: l.declared[1], target: l.pair[2], property: l.pair[3], value: quantize(l.value), ...(l.box ? { box: quantize(l.box) } : {}), ...(l.frame ? { frame: quantize(l.frame) } : {}) });
      }
    }
    for (const l of fresh) {
      if (l.source && sub.has(l.source) && !l.clear) {
        pushKeep({ source: l.source, field: l.field, target: l.unity ?? l.type, type: l.type, property: l.property, value: quantize(l.value), ...(l.box ? { box: quantize(l.box) } : {}), ...(l.frame ? { frame: quantize(l.frame) } : {}) });
      }
    }
    for (const p of out.plan.puts ?? []) {
      const [sid, attr] = p.by[0];
      if (!sub.has(sid)) continue;
      const e = S.byId.get(sid);
      if (!e) continue;
      let target = p.target.node;
      let type;
      let sourceMember;
      if (target === undefined) {
        const cr = createBySeed.get(p.target.seed);
        sourceMember = cr?.from ?? undefined;
        type = p.target.part ?? 'type:1';
        const partGid = sourceMember && p.target.part ? (T.get(sourceMember)?.parts?.[p.target.part] ?? null) : sourceMember;
        target = partGid ?? p.target.part ?? p.target.seed;
      }
      let value, box, frame;
      const cst = parseConstField(attr);
      if (attr === SELF) {
        value = { $ref: sourceMember ?? target };
      } else if (cst?.ok) {
        value = quantize(cst.value);
      } else {
        const v = valueAt(ctx, e, attr, target, undefined, { parentEntry: resolveParent(e), imageDefault: true, imageDefaults });
        if (v.missing !== undefined || v.value === undefined) continue;
        value = quantize(v.value);
        if (v.box) box = quantize(v.box);
        if (v.frame) frame = quantize(v.frame);
      }
      pushKeep({
        source: sid,
        field: attr,
        target,
        ...(sourceMember ? { toTarget: target, sourceMember } : {}),
        ...(type ? { type } : {}),
        property: p.attr,
        value,
        ...(box ? { box } : {}),
        ...(frame ? { frame } : {}),
      });
    }
    const e = S.byId.get(r.seed);
    const superseded = (e?.doc?.superseded ?? []).filter(x => x.id === e?.node?.id || x.swappedTo === e?.node?.componentId);
    const dropOverrides = superseded.map(x => ({ addr: x.addr ?? null, guidPath: x.guidPath ?? [], fields: x.fields ?? {} }));
    return {
      seed: r.seed,
      target: r.target.node ?? r.target,
      from: r.from,
      to: r.to,
      toAssetGuid,
      keepOverrides,
      dropOverrides,
    };
  });
};

export function leavesOf(ctx, trust = false, planned = null, made = null) {
  if (!planned && !made) return workspacePlan(ctx, trust, true);
  return lowerLeaves(ctx, planned ?? planOf(ctx, null, trust), made);
}

const DEFAULT_LAYOUT_SLOT_LIST = [...DEFAULT_LAYOUT_SLOTS];
const layoutCellMaps = new WeakMap();

function cellsMapOf(node) {
  let map = layoutCellMaps.get(node);
  if (!map) layoutCellMaps.set(node, map = new Map(cellsOf(node).map(x => [x.path, x.v])));
  return map;
}

function inheritedLayoutFact(S, sid) {
  const sources = S.overrideSourceByNode?.get(sid);
  if (!sources) return false;
  for (const [path, source] of sources)
    if (isLayoutField(path) && (source === 'inherited' || source === 'synthetic')) return true;
  return false;
}

function layoutNodeOf(node) {
  const cells = cellsMapOf(node);
  return {
    type: node.type,
    size: { x: cells.get('size.x'), y: cells.get('size.y') },
    transform: { m02: cells.get('transform.m02'), m12: cells.get('transform.m12') },
    constraints: cells.get('constraints'),
    horizontalConstraint: cells.get('horizontalConstraint'),
    verticalConstraint: cells.get('verticalConstraint'),
    anchorMin: cells.get('anchorMin'),
    anchorMax: cells.get('anchorMax'),
    pivot: cells.get('pivot'),
    anchorKnown: cells.get('anchorKnown'),
    constraintsKnown: cells.get('constraintsKnown'),
    layoutMode: cells.get('layoutMode'),
    layoutPositioning: cells.get('layoutPositioning'),
  };
}

function defaultLayouts({ S, R, T, out, claims, counterpart }, made, writes) {
  const groups = new Map();
  const groupOf = sid => {
    if (!groups.has(sid)) groups.set(sid, []);
    return groups.get(sid);
  };
  for (const w of writes) if (!w.clear && !w.created) groupOf(w.sid).push(w);
  for (const w of writes) if (!w.clear && w.created?.index >= 0) groupOf(w.sid).push(w);
  for (const sid of counterpart.keys()) groupOf(sid);
  if (made) for (const sid of made.keys()) groupOf(sid);

  const absorbed = new Set(out.plan.absorbed);
  const layouts = new Map();
  for (const [sid, group] of groups) {
    const e = S.byId.get(sid);
    if (!e?.parent || absorbed.has(sid) || inheritedLayoutFact(S, sid)) continue;
    const parent = e.parent.names[0].key;
    const parentTarget = counterpart.get(parent) ?? made?.get(parent)?.unity;
    if (!parentTarget || group.some(w => !w.created && w.p.by.length > 1 && isLayoutProperty(w.p.attr))) continue;

    const slots = new Map();
    for (const w of group) {
      const key = `${w.field}|${w.p.attr}`;
      if (DEFAULT_LAYOUT_SLOTS.has(key) && !slots.has(key)) slots.set(key, w);
    }
    const first = slots.get(DEFAULT_LAYOUT_SLOT_LIST[0]);
    const complete = first && DEFAULT_LAYOUT_SLOT_LIST.every(k => slots.get(k)?.target === first.target);
    const nodeTarget = counterpart.get(sid);
    const node = T.get(nodeTarget);
    const created = made?.get(sid);
    const target = created?.unity ?? (complete ? first.target : node?.parts?.['type:224']);
    if (!target || (created ? created.index < 0 || created.parent !== parentTarget
      : node?.parent !== counterpart.get(parent) || (!complete && node?.from))) continue;
    if (!allowsLayout(e, R, complete)) continue;
    if (claims.some(([t, path]) => (t === target || t === nodeTarget) && DEFAULT_LAYOUT_PROPERTIES.some(([prop]) =>
      prop === path || prop.startsWith(path + '.') || path.startsWith(prop + '.')))) continue;

    const rect = pairedConstraintLayout(layoutNodeOf(e.node), layoutNodeOf(e.parent.node));
    if (!rect) continue;
    const ref = created ? { seed: sid, part: first?.p.target.part ?? 'type:224' } : { node: target };
    const values = DEFAULT_LAYOUT_PROPERTIES.map(([property, field, read]) => {
      const value = DYNAMIC_LAYOUT_PROPS.has(property) ? quantize(read(rect)) : read(rect);
      const p = { target: ref, attr: property, v: value, by: [[sid, field]] };
      return { p, sid, field, target, created, declared: [sid, field, 'type:224', property], effect: { value } };
    });
    if (values.every(w => Number.isFinite(w.effect.value))) layouts.set(sid, values);
  }
  return layouts;
}

function allowsLayout(e, R, complete) {
  for (const name of e.names) {
    for (const { row } of R.loweredByKey.get(name.key) ?? []) {
      if (whole(row)) continue;
      if ((isLayoutField(row[1]) || isLayoutProperty(row[3])) && !isBuiltinLayoutRow(row, e.node.type)) return false;
      if (!complete && !(row[0] === e.node.type && row[2].startsWith('type:'))) return false;
    }
  }
  return true;
}

function lowerLeaves(ctx, planned, made) {
  const { S, R, T, claimReasons, liveRecords, counterpart, effectiveParentOf, declarations } = planned;
  let { out } = planned;
  const fresh = [];
  const leaves = [];
  const ops = [];
  const imageDefaults = new Map();
  const writtenDelta = { add: [], remove: [] };
  const facts = {};
  const waiting = new Set();
  const unencodable = [];
  const ledger = { leaf: 0, awaits: 0, fault: 0 };
  const fault = x => { unencodable.push(x); ledger.fault++; };
  const scope = planned.scope ?? targetScope(T, liveRecords, counterpart);
  const { ownerOf, systemTarget } = scope;

  // Explicit component declarations also apply to objects already generated
  // by this workspace. A manual pair or an inherited prefab is never a grant
  // of ownership. Missing properties alone do not authorize adding a type.
  if (!made) {
    const seen = new Set();
    for (const [sid, target] of liveRecords) {
      if (counterpart.get(sid) !== target || parseGid(target)?.type !== GID_FILE) continue;
      const n = T.get(target), source = S.byId.get(sid);
      if (!source || !n?.parts || n.from) continue;
      const rule = decide(ctx, source, R);
      if (rule.kind !== 'types' || !rule.key || rule.key === source.node.type) continue;
      const components = [];
      for (const row of rule.rows) {
        const type = row[2];
        if (type === 'type:224' || Object.hasOwn(n.parts, type)) continue;
        const slot = JSON.stringify([target, type]);
        if (seen.has(slot)) continue;
        seen.add(slot);
        components.push(type);
      }
      if (components.length) ops.push({ kind: 'add-components', source: sid, target, components });
    }
  }

  const writes = [];
  for (const list of [out.plan.puts, out.plan.clears]) {
    const clear = list === out.plan.clears;
    for (const p of list) {
      if (!clear && ctx.req.refreshMaster && p.target.node === ctx.req.refreshMaster && p.attr === 'm_Name') continue;
      const created = p.target.node === undefined ? made?.get(p.target.seed) : undefined;
      const target = created?.unity ?? p.target.node;
      if (target === undefined) { waiting.add(p.target.seed); ledger.awaits++; continue; }
      const origin = !created && p.by.find(([sid]) => S.byId.has(sid));
      const [sid, field] = origin || p.by[0];
      const declared = origin && declarations.get(origin);
      if (!created && !declared) { fault({ kind: 'undeclared', source: sid, field, target, property: p.attr }); continue; }
      if (clear && !created && !ownerOf.get(target)?.from) {
        fault({ kind: 'unlowered-clear', source: sid, field, target, property: p.attr });
        continue;
      }
      const write = { p, sid, field, declared, target, created, clear };
      if (!clear) {
        const shared = !created && p.by.length > 1;
        if (!shared && !created && field === SELF && !counterpart.has(sid)) { waiting.add(sid); ledger.awaits++; continue; }
        const { missing, pendingImage, images, ...effect } = shared ? p.v
          : readEffect(ctx, S, counterpart, scope, effectiveParentOf, imageDefaults, origin || p.by[0], target, created);
        if (!shared && pendingImage) { ledger.awaits++; continue; }
        if (missing !== undefined || effect.value === undefined) {
          fault({ kind: 'unencodable', source: sid, field, target, property: p.attr, missing: missing ?? 'no value' });
          continue;
        }
        for (const asset of images ?? []) imageDefaults.set(asset.hash, asset);
        write.effect = effect;
      }
      writes.push(write);
    }
  }

  const layouts = defaultLayouts(planned, made, writes);
  const retained = p => {
    const [sid, field] = p.by[0];
    const layout = layouts.get(sid)?.[0];
    return !layout || (layout.created ? p.target.seed !== sid : p.target.node !== layout.target)
      || !DEFAULT_LAYOUT_SLOTS.has(`${field}|${p.attr}`);
  };
  const computed = [...layouts.values()].flat();
  if (computed.length) {
    const puts = [...out.plan.puts.filter(retained), ...computed.map(w => w.p)];
    out = { ...out, plan: { ...out.plan, puts } };
  }

  function emit({ p, sid, field, declared, target, created, clear, effect }, layout = false) {
    const property = p.attr;
    const type = created && (p.target.part ?? 'type:1');
    const derived = created ? created.derived : !!ownerOf.get(target)?.from;
    const kind = clear ? 'revert-mod' : derived ? 'set-mod' : 'set-prop';
    const composite = !clear && !created && !derived && field === 'opacity' && property === 'opacity' && systemTarget(target);
    const op = {
      kind, target, ...(created && { type }), property,
      ...(!clear && { value: layout ? effect.value : quantize(effect.value) }),
      ...(effect?.box && { box: quantize(effect.box) }),
      ...(effect?.frame && { frame: quantize(effect.frame) }),
      ...(composite && { composite }), source: sid, field: declared?.[1] ?? field, ...(declared && { declared }),
    };
    if (clear || derived) {
      const record = [sid, target, property];
      op[clear ? 'consumeWritten' : 'recordWritten'] = record;
      if (!created) writtenDelta[clear ? 'remove' : 'add'].push(record);
    }
    ops.push(op);
    const result = clear ? { clear } : effect;
    if (created) fresh.push({ index: created.index, type, field, property, source: sid, unity: target, ...result });
    else leaves.push({ pair: [declared[0], declared[1], target, property], declared, at: sid,
      ...(clear && { clear }), ...(p.by.length > 1 && { contributors: p.by }), ...effect });
    if (!clear && declared) facts[sid] ??= companionFacts(S.byId.get(sid).node);
    ledger.leaf++;
  }
  for (const w of writes) if (w.clear || retained(w.p)) emit(w);
  for (const w of computed) emit(w, true);
  const replaces = buildReplaces(ctx, S, T, out, leaves, fresh, effectiveParentOf, imageDefaults);
  const swapOps = replaces.map(r => ({ kind: 'swap-prefab', ...r }));
  const suppressed = formatSuppressed(out.suppressed ?? [], claimReasons);
  return { S, R, T, out, leaves, declarations, fresh, ops: [...swapOps, ...ops], imageAssets: [...imageDefaults.values()], replaces, suppressed, writtenDelta, facts, waiting, unencodable, ledger };
}

// Resolve actual document nodes. A source address can differ from its node id
// (especially inside an instance), and template links do not imply placement.
function generationScope(ctx, roots) {
  if (!Array.isArray(roots) || roots.some(id => typeof id !== 'string' || !id))
    throw new Error('generationRoots must be an array of non-empty node ids');
  const index = ctx.ws.sessions[ctx.req.doc ?? 0]?.index;
  const pending = roots.map(id => index?.byId.get(id));
  // A stale selection must never hide a problem in the global plan.
  if (!pending.length || pending.some(e => !e || e.internal)) return null;
  const scope = new Set();
  while (pending.length) {
    const entry = pending.pop();
    if (scope.has(entry)) continue;
    scope.add(entry);
    for (const child of entry.children) pending.push(child);
  }
  return scope;
}

function missingFonts(S, faults) {
  const fonts = new Map();
  for (const f of faults) {
    if (f.kind !== 'unencodable' || f.field !== 'fontName') continue;
    const node = S.byId.get(f.source)?.node;
    const { family, style } = node?.fontName ?? {};
    if (typeof family !== 'string' || typeof style !== 'string') continue;
    // The two fields can contain slashes. Keep their original boundaries.
    const key = JSON.stringify([family, style]);
    if (!fonts.has(key)) fonts.set(key, { family, style, count: 0, nodeId: node.id });
    fonts.get(key).count++;
  }
  return [...fonts.values()].sort((a, b) => b.count - a.count);
}

function generationReport(ctx, S, faults, leaves) {
  const scope = generationScope(ctx, ctx.req.generationRoots);
  if (!scope) return { local: faults, outside: [], fonts: missingFonts(S, faults), outsideWrites: 0 };
  const isOutside = id => S.byId.has(id) && !scope.has(S.byId.get(id));
  const local = [], outside = [];
  for (const f of faults) {
    (isOutside(f.source) ? outside : local).push(f);
  }
  const outsideWrites = leaves.filter(l => isOutside(l.at)
    && (!l.contributors || l.contributors.every(([id]) => isOutside(id)))).length;
  return { local, outside, fonts: missingFonts(S, local), outsideWrites };
}

function dependenciesOf(S, scope) {
  const refs = new Map();
  const anchors = new Set(S.nodes.filter(n => n.anchor && n.parent == null).map(n => n.id));
  for (const node of S.nodes) {
    if (node.anchor || (scope && !scope.has(node.id))) continue;
    for (const key of new Set([node.from, node.proto])) {
      if (!anchors.has(key)) continue;
      if (!refs.has(key)) refs.set(key, []);
      refs.get(key).push(node.id);
    }
  }
  return [...refs].map(([source, users]) => ({ source, users }));
}

// Structural sync is an explicit preflight, separate from property sync.
// Only a unique generated placement record grants a host here. The editor
// verifies the actual instance and its owned overrides before applying.
// Keep link declarations in source space until the target topology is known.
// The structural pass has only previously recorded Unity ids. The property
// pass also has inherited counterparts, including nested prefab members.
function designLinks(S, pairs) {
  if (!S.entries.some(e => e.node.uiLinks && Object.keys(e.node.uiLinks).length)) return {};
  const designNodes = S.entries.map(e => {
    const id = S.idOf(e);
    return { id, parent: e.parent ? S.idOf(e.parent) : null, role: e.node.role,
      uiLinks: e.node.uiLinks, unity: pairs.get(id) };
  });
  return { designNodes };
}

export function planStructures(ctx) {
  const { structureKeys } = ctx.req;
  if (structureKeys !== undefined && (!Array.isArray(structureKeys) || structureKeys.some(k => typeof k !== 'string')))
    throw new TypeError('structureKeys must be an array of placement keys');
  const requested = structureKeys && new Set(structureKeys);
  const empty = { structures: [] };
  if (!ctx.req.generatedComponents?.length || ctx.req.componentRoot) return empty;
  const S = sourceBaseOf(ctx), records = new Map(), used = new Set();
  for (const r of ctx.rows) {
    if (r.table !== ctx.recordTable) continue;
    if (!records.has(r[0])) records.set(r[0], new Set());
    records.get(r[0]).add(r[2]);
  }
  const selected = new Map(), additions = [], changed = new Map();
  for (const [e, host] of S.hosts) {
    const key = S.idOf(e);
    if (!records.has(key)) continue;
    const diff = Boolean(host.additions.length || host.removals.length);
    if (!diff && requested && !requested.has(key)) continue;
    // Descendants created by an insertion belong to that host, even if
    // they have their own records and instantiate another generated asset.
    let parent = e.parent;
    while (parent && !S.hosts.has(parent)) parent = parent.parent;
    if (parent) continue;
    if (!host.complete) {
      if (diff || requested?.has(key)) throw new Error(`Incomplete member list for ${key}`);
      continue;
    }
    const [unity] = records.get(key);
    if (records.get(key).size !== 1 || used.has(unity)) throw new Error(`Ambiguous generated placement: ${key}`);
    if (ctx.held[unity] === null || ![GID_FILE, '2'].includes(parseGid(unity)?.type)) continue;
    const rows = ctx.rowIndex.byKey.get(key) ?? [];
    if (rows.some(r => r.table !== ctx.recordTable && whole(r) && (r.target.family === 'unity' || r.target.none || r.target.pass))) continue;
    const templates = (ctx.rowIndex.byKey.get(host.key) ?? []).filter(r =>
      r.table !== ctx.recordTable && whole(r) && parseGid(r[2])?.type === GID_FILE);
    if (templates.length !== 1) throw new Error(`Missing or ambiguous generated prefab for ${key}`);
    const template = parseGid(templates[0][2]).guid;
    if (parseGid(unity).guid === template) throw new Error(`Placement ${key} points into its own definition`);
    selected.set(key, { key, unity, template, places: [], removals: [], added: [] });
    used.add(unity);
    if (diff) {
      changed.set(key, unity);
      additions.push(...host.additions);
    }
  }
  if (additions.length) {
    const pending = planComponents(ctx, additions[0], componentsOf, additions);
    if (pending.warnings.length) throw new Error(pending.warnings.join('\n'));
    if (pending.components.length) return { ...pending, structures: [] };
  }
  if (changed.size) {
    // Re-plan the desired copies together, without allowing yesterday's
    // Added records to claim today's inherited members or replacements.
    const fresh = { ...ctx, rows: ctx.rows.filter(r => r.table !== ctx.recordTable),
      req: { ...ctx.req, made: [] }, held: {}, unseen: new Set() };
    const top = S.byId.get(changed.keys().next().value);
    const result = addPlan(fresh, top, HOLDER, changed);
    for (const structure of result.structures) {
      const expected = selected.get(structure.key);
      if (expected?.unity !== structure.unity || expected.template !== structure.template)
        throw new Error(`Mismatched generated placement: ${structure.key}`);
      selected.set(structure.key, structure);
      changed.delete(structure.key);
    }
    if (changed.size) throw new Error(`Cannot plan generated placements: ${[...changed.keys()].join(', ')}`);
  }
  const unique = new Map([...records].filter(([, ids]) => ids.size === 1).map(([key, ids]) => [key, [...ids][0]]));
  return { structures: [...selected.values()], ...designLinks(S, unique) };
}

function pairedMembers(S, pairs, facts) {
  const links = [];
  const nearest = new Map();
  for (const e of S.entries) {
    const id = S.idOf(e);
    const parent = nearest.get(e.parent);
    if (!pairs.has(id)) {
      if (parent) nearest.set(e, parent);
      continue;
    }
    nearest.set(e, id);
    if (!parent) continue;
    links.push({ parent, source: id, target: pairs.get(id) });
    facts[id] ??= companionFacts(e.node);
  }
  return links;
}

export function syncReconcile(ctx) {
  const planned = leavesOf(ctx);
  const roots = ctx.req.generationRoots;
  const result = planned.sync ?? syncResult(ctx, planned);
  if (executing(ctx)) planned.sync = result;
  return roots === undefined ? result : { ...result, generationReport: generationReport(ctx, planned.S, result.faults, result.leaves) };
}

function syncResult(ctx, planned) {
  const { S, R, out, leaves, ops, imageAssets = [], replaces, suppressed, writtenDelta, facts, waiting, unencodable, ledger } = planned;
  const faults = [...(ctx.faults ?? []), ...out.faults, ...unencodable, ...[...waiting].sort().map(source => ({ kind: 'awaits-create', source }))];
  const pairs = new Map(out.plan.pairs);
  const hosts = out.plan.pairs.filter(([id,,via]) => via === 'rule' && S.byId.has(id)).map(([,target]) => target);
  const members = pairedMembers(S, pairs, facts);
  const links = designLinks(S, pairs);
  const linked = links.designNodes?.map(n => n.unity).filter(Boolean) ?? [];
  const result = {
    ...links, members,
    leaves, ops, ...(imageAssets.length ? { imageAssets } : {}), replaces, suppressed, writtenDelta, facts,
    ledger: { ...ledger, puts: out.plan.puts.length, clears: out.plan.clears.length },
    needs: [...new Set([...ctx.unseen, ...out.needs, ...hosts, ...linked, ...members.map(m => m.target), ...leaves.map(l => l.pair[2])])].sort(),
    faults,
  };
  const outcome = settle(S, R, out, S.nodes.map(n => n.id), new Map(out.plan.creates.map(c => [c.seed, 'planned'])), 'sync');
  if (executing(ctx)) return result;
  const outcomes = {};
  for (const o of outcome.values()) outcomes[o] = (outcomes[o] ?? 0) + 1;
  return { ...links, members, outcomes, dependencies: dependenciesOf(S), ...result,
    pairs: out.plan.pairs, absorbed: out.plan.absorbed ?? [] };
}

// One physical write can be inspected from several source fields. Each
// field must keep its own rule for editing, even when the value is shared.
function* fieldViews({ leaves, declarations }) {
  for (const leaf of leaves) {
    yield leaf;
    if (!leaf.contributors) continue;
    const [, field, target, property] = leaf.pair;
    for (const origin of leaf.contributors) {
      const [at, attr] = origin;
      if (at === leaf.at && attr === field) continue;
      const declared = declarations.get(origin);
      if (declared) yield { ...leaf, at, declared, pair: [declared[0], attr, target, property] };
    }
  }
}

const seedIndexOf = planned => {
  if (planned._seedIndex) return planned._seedIndex;
  const group = (items, keyFn) => {
    const map = new Map();
    for (const item of items) {
      const k = keyFn(item);
      if (!k) continue;
      let list = map.get(k);
      if (!list) { list = []; map.set(k, list); }
      list.push(item);
    }
    return map;
  };
  const replaces = new Map();
  for (const r of planned.replaces) if (r.seed && !replaces.has(r.seed)) replaces.set(r.seed, r);
  const idx = {
    leaves: group(fieldViews(planned), l => l.at),
    suppressed: group(planned.suppressed, s => s.source),
    faults: group([...planned.out.faults, ...planned.unencodable], f => f.source),
    replaces,
  };
  planned._seedIndex = idx;
  return idx;
};

const EMPTY_LIST = [];

export function fieldLeavesOf(ctx, e) {
  const sid = e.names[0].key;
  const planned = leavesOf(ctx, true);
  const seedIdx = seedIndexOf(planned);
  const mine = seedIdx.leaves.get(sid) ?? EMPTY_LIST;
  const bestRow = new Map();
  const supTypes = planned.out.supersededTypesBySeed?.get(sid);
  e.names.forEach((n, i) => {
    for (const l of planned.R.loweredByKey.get(n.key) ?? []) {
      const r = l.row;
      if (r[0] !== n.key || r.table === ctx.recordTable || whole(r)) continue;
      if (n.reach === 'gen' && supTypes?.has(r[2])) continue;
      const property = l.k[3];
      const slot = JSON.stringify([r[1], r[2], property]), b = bestRow.get(slot);
      if (!b || i < b.i || (i === b.i && r.table < b.r.table)) bestRow.set(slot, { i, r, property });
    }
  });
  const leaves = [...bestRow.values()].map(({ r, property }) => {
    const l = mine.find(x => x.declared === r && x.pair[3] === property);
    if (!l && property !== r[3]) return null;
    return {
      pair: l ? l.pair : r,
      declared: r,
      at: sid,
      ...(l && "value" in l ? { value: l.value, frame: l.frame, box: l.box } : {}),
      ...(l?.contributors ? { contributors: l.contributors } : {}),
      ...(l?.clear ? { clear: true } : {}),
    };
  }).filter(Boolean);
  const mySuppressed = seedIdx.suppressed.get(sid) ?? EMPTY_LIST;
  const suppressedByPath = new Map();
  for (const s of mySuppressed) {
    if (!s.attr) continue;
    if (!suppressedByPath.has(s.attr)) suppressedByPath.set(s.attr, []);
    suppressedByPath.get(s.attr).push(s);
  }
  const ctxFaults = (ctx.faults ?? []).filter(f => f.source === sid);
  const planFaults = seedIdx.faults.get(sid) ?? EMPTY_LIST;
  const myFaults = ctxFaults.length > 0 ? [...ctxFaults, ...planFaults] : planFaults;
  const myReplace = seedIdx.replaces.get(sid) ?? null;
  const nonOwnedSwap = mySuppressed.find(s => s.kind === 'non-owned-swap') ?? null;
  const mismatchFault = myFaults.find(f => f.kind === 'mismatch') ?? null;
  const swap = myReplace
    ? { from: myReplace.from, to: myReplace.to, toAssetGuid: myReplace.toAssetGuid, owned: true, keepCount: myReplace.keepOverrides.length, dropCount: myReplace.dropOverrides.length }
    : nonOwnedSwap && mismatchFault
      ? { from: planned.T.get(mismatchFault.target)?.from ?? null, to: mismatchFault.master, toAssetGuid: parseGid(mismatchFault.master)?.type === GID_FILE ? parseGid(mismatchFault.master).guid : null, owned: false, keepCount: 0, dropCount: 0 }
      : null;
  const myWritten = (ctx.writtenOverrides ?? []).filter(w => Array.isArray(w) && w[0] === sid);
  const componentProps = e.node.componentPropAssignments ?? e.node.componentPropertyDefinitions ?? null;
  return {
    leaves,
    components: decide(ctx, e, planned.R),
    facts: planned.facts[sid] ? { [sid]: planned.facts[sid] } : {},
    suppressed: mySuppressed,
    suppressedByPath,
    faults: myFaults,
    swap,
    componentProps,
    writtenOverrides: myWritten,
    overrideSourceByPath: planned.S.overrideSourceByNode.get(sid) ?? new Map(),
  };
}

export function addReconcile(ctx, top, into) {
  const { added, records, faults, dependencies, implied, absorbed, paired, outcomes, ledger, ops, replaces, suppressed, imageAssets, structures } = generate(ctx, top, into);
  return { added, records, faults, dependencies, implied, absorbed, paired, outcomes, ledger, ops, replaces, suppressed,
    ...(structures.length ? { structures } : {}),
    ...(imageAssets.length ? { imageAssets } : {}) };
}

// Add and structural sync share one ordered recipe. A nested addition lives
// in its outermost host's list, but removes members of its own source asset.
function structurePlans(S, R, T, added, unityOf) {
  const structures = [], owner = new Map();
  const assets = new Map(added.map(e => [e.unity, e.template]));
  // Missing members can be absent in the live source. Use the complete
  // binding index, restricted to the two saved template assets.
  function savedMember(binding, guid) {
    const ids = new Set((R.byKey.get(binding) ?? [])
      .filter(r => whole(r) && r.target.family === 'unity' && parseGid(r[2])?.guid === guid)
      .map(r => r[2]));
    const [id] = ids;
    return ids.size === 1 && (!T.get(id) || T.get(id).parent) ? id : null;
  }
  for (const entry of added) {
    const host = S.hosts.get(S.byId.get(entry.key));
    const removals = [];
    if (host?.removals.length) {
      for (const { binding, replacement, members } of host.removals) {
        const source = savedMember(binding, entry.template);
        if (!source) {
          const slash = binding.indexOf('/');
          const componentKey = slash > 0 ? binding.slice(0, slash) : binding;
          const savedKeys = [];
          const seenSaved = new Set();
          for (const [k, rows] of R.byKey ?? []) {
            if (!k.startsWith(componentKey + '/')) continue;
            if (!rows.some(r => whole(r) && r.target.family === 'unity' && parseGid(r[2])?.guid === entry.template)) continue;
            const suffix = k.slice(componentKey.length + 1);
            if (!seenSaved.has(suffix)) { seenSaved.add(suffix); savedKeys.push(suffix); }
          }
          if (savedKeys.length > 0) {
            const sample = savedKeys.slice(0, 5).join(', ');
            const incoming = slash > 0 ? binding.slice(slash + 1) : binding;
            throw new Error(
              `Cannot identify inherited member ${binding} of ${entry.key}. `
              + `Component definition drift for ${componentKey}: `
              + `incoming member '${incoming}' is absent from the saved master (${entry.template}), `
              + `which contains [${sample}${savedKeys.length > 5 ? ', ...' : ''}]. `
              + `Update stale component instances in Figma to the same library version, or enable 'Use layers' (expandComponents) for ${componentKey}.`
            );
          }
          throw new Error(`Cannot identify inherited member ${binding} of ${entry.key}`);
        }
        const target = replacement && unityOf.get(S.idOf(replacement));
        if (replacement && !target) throw new Error(`Cannot place replacement for ${binding} of ${entry.key}`);
        const change = { source, ...(target ? { replacement: target } : {}) };
        const template = assets.get(target);
        if (template && members?.length) {
          const pairs = members.map(([a, b]) => [savedMember(a, entry.template), savedMember(b, template)])
            .filter(([a, b]) => a && b);
          if (pairs.length) change.members = Object.fromEntries(pairs);
        }
        removals.push(change);
      }
      entry.removals = removals;
    }
    let structure = owner.get(entry.parent);
    if (structure) structure.added.push(entry);
    else if (host && (removals.length || host.additions.length)) {
      const { key, unity, template, places } = entry;
      if (!template) throw new Error(`Missing generated prefab for ${key}`);
      structure = { key, unity, template, places, removals, added: [] };
      structures.push(structure);
    }
    if (structure) {
      owner.set(entry.unity, structure);
      for (const p of entry.places ?? []) owner.set(p.unity, structure);
    }
  }
  return structures;
}

function addPlan(ctx, top, into, hosts = null) {
  const pg = parseGid(into ?? '');
  if (!pg || !(pg.type === '2' || pg.type === GID_FILE)) throw new Error(`generation needs a parent object, got ${into}`);
  const topId = top.names[0].key;
  if (top.internal) throw new Error(`node ${top.node.id} is internal to its document and is not generated`);
  const roots = hosts ? [...hosts.keys()] : [topId];
  const planned = planOf(ctx, { nodes: roots, into });
  const { S, R, T, out, claimReasons } = planned;
  const under = new Set(roots);
  for (let grew = true; grew;) { grew = false; for (const n of S.nodes) if (!under.has(n.id) && under.has(n.parent)) { under.add(n.id); grew = true; } }
  const masters = new Set(S.nodes.filter(n => under.has(n.id) && (n.from || n.proto)).flatMap(n => [n.from, n.proto].filter(Boolean)));
  const faults = out.faults.filter(x => under.has(x.source) || masters.has(x.source));
  if (out.plan.pairs.some(([sid]) => sid === topId)) throw new Error(`node ${top.node.id} already has a counterpart`);
  const kids = new Map();
  for (const n of S.nodes) if (under.has(n.id) && n.id !== topId) { if (!kids.has(n.parent)) kids.set(n.parent, []); kids.get(n.parent).push(n); }
  const preorder = [];
  const walk = id => { preorder.push(id); for (const k of (kids.get(id) ?? []).sort((x, y) => x.order - y.order)) walk(k.id); };
  roots.forEach(walk);
  const createOf = new Map(out.plan.creates.map(c => [c.seed, c]));
  const creates = preorder.filter(id => createOf.has(id)).map(id => createOf.get(id));
  if (!creates.some(c => c.seed === topId)) {
    if (out.needs.length && !faults.some(x => x.source === topId)) throw new Error(`node ${top.node.id} cannot be generated until these objects are known: ${out.needs.join(', ')}`);
    if (!faults.some(x => x.source === topId)) throw new Error(`node ${top.node.id} is marked not to generate`);
    throw new Error(`node ${top.node.id} cannot be generated: ${faults.filter(x => x.source === topId).map(x => x.kind).join(', ')}`);
  }
  const intoAsset = pg.type === GID_FILE || /^0+$/.test(pg.guid);
  const mint = (parent, seed) => { const g = parseGid(parent); return gidOf(g.type === GID_FILE ? GID_FILE : g.type, g.guid, `${mintFileId(seed)}`, '0'); };
  const unityOf = new Map(), owner = new Map();
  const added = [], after = new Map();
  const outcome = new Map();
  // An explicit placement declaration can add a component to that copy.
  // Inherited archetypes must never replace a project's prefab graphics.
  const placementParts = seed => {
    const rows = R.loweredByKey.get(seed) ?? [];
    return [...new Set(rows.filter(({ row }) => whole(row) && row.target.family === 'type'
      && row[2] !== 'type:1' && row[2] !== 'type:224').map(({ row }) => row[2]))];
  };
  const copiedMember = (c, unity) => {
    const components = placementParts(c.seed);
    return { key: c.seed, source: c.from, unity, ...(components.length ? { components } : {}) };
  };
  const nextSibling = new Map();
  for (const c of creates) {
    const siblingIndex = nextSibling.get(c.parent.seed) ?? 0;
    nextSibling.set(c.parent.seed, siblingIndex + 1);
    const host = owner.get(c.parent.seed);
    const parentUnity = c.parent.node !== undefined ? (c.parent.node === into ? into : undefined) : unityOf.get(c.parent.seed);
    if (parentUnity === undefined && !(c.implied && host?.template)) {
      faults.push({ kind: 'unplaceable', source: c.seed, parent: c.parent.seed ?? c.parent.node });
      outcome.set(c.seed, 'unplaceable');
      continue;
    }
    if (c.implied && (host?.template || host?.copy)) {
      owner.set(c.seed, host);
      outcome.set(c.seed, host.copy ? 'copied' : 'implied');
      if (host.copy || c.from) {
        const unity = host.copy ? mint(host.parent, `copy:${parseGid(host.copy).guid}/${c.seed}`)
          : mint(host.unity, `place:${host.template}/${c.seed}`);
        (host.members ?? host.places).push(copiedMember(c, unity));
        unityOf.set(c.seed, unity);
      }
      continue;
    }
    const e = S.byId.get(c.seed);
    after.set(c.seed, c.after?.node ?? unityOf.get(c.after?.seed) ?? null);
    const position = (ctx.req.componentRoot || S.mounts.has(e)) && c.parent.seed ? { siblingIndex } : {};
    const name = e?.node.name ?? c.seed;
    // An optional layer part is defined solely by opacity or clipping rows.
    // Explicit archetypes and components with other bindings stay unconditional.
    const layerFields = new Map();
    for (const nm of e?.names ?? []) for (const { row } of R.loweredByKey.get(nm.key) ?? []) {
      if (row.target.family !== 'type') continue;
      if (!layerFields.has(row[2])) layerFields.set(row[2], new Set());
      layerFields.get(row[2]).add(row[1]);
    }
    const opacity = e?.node.opacity;
    const clip = e?.node.clipsContent ?? (typeof e?.node.frameMaskDisabled === 'boolean' ? !e.node.frameMaskDisabled : undefined);
    const optionalLayer = (part, inherited) => {
      const fields = layerFields.get(part);
      if (!fields?.size || [...fields].some(f => f !== 'opacity' && f !== 'clipsContent')) return null;
      return (fields.has('opacity') && typeof opacity === 'number' && (!inherited || opacity < 1))
        || (fields.has('clipsContent') && typeof clip === 'boolean' && (!inherited || clip));
    };
    let proto = c.from ?? null;
    while (proto && parseGid(proto)?.type === GID_FILE && T.get(proto)?.parent != null && T.get(proto)?.from) proto = T.get(proto).from;
    const from = proto && (parseGid(proto)?.type !== GID_FILE || T.get(proto)?.parent == null) ? parseGid(proto) : null;
    if (proto && !from) faults.push({ kind: 'uninstantiable', source: c.seed, from: c.from });
    const instance = from && (from.type === GID_FILE || from.type === '2');
    const unity = instance ? hosts?.get(c.seed) ?? mint(parentUnity, `instance:${from.guid}/${c.seed}`)
      : mint(parentUnity, `plain:${parseGid(parentUnity).guid}/${c.seed}`);
    const entry = { id: e?.node.id ?? c.seed, key: c.seed, name, unity, parent: parentUnity };
    if (!instance) entry.components = ['type:224', ...c.parts.filter(p =>
      p.startsWith('type:') && p !== 'type:224' && p !== 'type:1' && optionalLayer(p, false) !== false)];
    Object.assign(entry, { planned: c.from ?? null }, position);
    if (instance) {
      const parts = [...new Set([...placementParts(c.seed), ...c.parts.filter(p => optionalLayer(p, true) === true)])];
      if (parts.length) entry.components = parts;
      if (from.type === '2') Object.assign(entry, { copy: proto, members: [] });
      else Object.assign(entry, { template: from.guid, places: [] });
    }
    added.push(entry);
    unityOf.set(c.seed, unity);
    owner.set(c.seed, entry);
    outcome.set(c.seed, 'made');
  }
  settle(S, R, out, preorder, outcome, 'add');
  if (ctx.req.componentRoot) {
    for (const a of added) {
      for (const part of [a, ...(a.places ?? []), ...(a.members ?? [])]) {
        part.bindingKey = S.byId.get(part.key)?.names.find(n => n.token === ctx.req.componentRoot)?.key;
      }
    }
  }
  const pairOf = new Map(out.plan.pairs.map(([sid, t]) => [sid, t]));
  const implied = preorder.filter(id => outcome.get(id) === 'implied');
  const absorbed = preorder.filter(id => outcome.get(id) === 'absorbed');
  const paired = preorder.filter(id => outcome.get(id) === 'kept').map(id => [id, pairOf.get(id)]);
  // Selectable.Awake fills a null targetGraphic from a Graphic on the
  // same object. A declared optional link must remain nullable on reload.
  for (const scope of S.entries) {
    for (const [field, value] of Object.entries(scope.node.uiLinks ?? {})) {
      if (typeof value !== 'string' || !value.endsWith('?')) continue;
      const dot = field.lastIndexOf('.');
      if (field.slice(dot + 1) !== 'targetGraphic') continue;
      let e = scope;
      for (const role of dot < 0 ? [] : field.slice(0, dot).split('/')) {
        const choices = e.children.filter(x => x.node.role === role);
        if (choices.length !== 1) { e = null; break; }
        e = choices[0];
      }
      const key = e && S.idOf(e);
      const entry = owner.get(key);
      if (entry && entry.key === key) entry.optionalGraphic = true;
    }
  }
  const structures = structurePlans(S, R, T, added, unityOf);
  const root = owner.get(topId);
  const definition = !ctx.req.componentRoot && intoAsset && root && !root.copy && !root.template && isMasterType(top.node);
  const records = [...unityOf].filter(([key]) => outcome.get(key) !== 'implied')
    .map(([key, unity]) => [definition && key === topId ? top.node.component : key, '', unity, '']);
  return { added, after, records, faults, implied, absorbed, paired, structures, outcomes: Object.fromEntries(preorder.map(id => [id, outcome.get(id)])), planned };
}

function creationOp({ key, name, parent, unity, siblingIndex, template, places, copy, members, components, removals }, after) {
  const kind = template || copy ? 'instantiate-prefab' : 'create-go';
  const op = { kind, seed: key, key, name, parent, after, unity };
  const position = siblingIndex === undefined ? {} : { siblingIndex };
  if (kind === 'create-go') return { ...op, components, ...position };
  return { ...op, ...position, ...(copy ? { copy, members } : { template, places }),
    ...(components && { components }), ...(removals && { removals }) };
}

function settle(S, R, out, ids, outcome, command) {
  const pairOf = new Map(out.plan.pairs.map(([sid, t]) => [sid, t]));
  const byId = new Map(S.nodes.map(n => [n.id, n]));
  const up = id => { const xs = []; for (let x = id; x != null; x = byId.get(x)?.parent) xs.push(x); return xs; };
  const noneKeys = new Set(R.lowered.filter(l => l.k[2] === NONE && l.k[1] === '').map(l => l.k[0]));
  const passKeys = new Set(R.lowered.filter(l => l.k[2] === PASS && l.k[1] === '').map(l => l.k[0]));
  const blocking = new Set(out.faults.filter(f => BLOCKING.has(f.kind)).map(f => f.source));
  const absorbed = new Set(out.plan.absorbed ?? []);
  const needs = new Set(out.needs);
  const heldKeys = new Set([...R.lowered.filter(l => l.k[1] === '' && l.k[2][0] === '=' && needs.has(l.k[2].slice(1))).map(l => l.k[0]),
    ...R.records.filter(r => needs.has(r[2])).map(r => r[0])]);
  const spec = (x, keys, allowComp = false) => byId.get(x)?.names.some(n => (n.reach === 'spec' || (allowComp && n.reach === 'comp')) && keys.has(n.key));
  for (const id of ids) {
    if (outcome.has(id)) continue;
    if (byId.get(id)?.anchor) { outcome.set(id, 'definition'); continue; }
    if (pairOf.has(id)) outcome.set(id, 'kept');
    else if (absorbed.has(id)) outcome.set(id, 'absorbed');
    else if (up(id).some(x => spec(x, noneKeys))) outcome.set(id, 'excluded');
    else if (spec(id, passKeys, true)) outcome.set(id, 'passed');
    else if (up(id).some(x => blocking.has(x))) outcome.set(id, 'blocked');
    else if (up(id).some(x => spec(x, heldKeys))) outcome.set(id, 'waiting');
    else throw new Error(`Ax5: ${id} has no outcome in ${command} (neither made, kept, excluded, passed, blocked nor waiting)`);
  }
  return outcome;
}

// Preview and add lower against a temporary object graph. Do not append proposed
// IDs to the workspace's shared row index or mutate a caller's scene snapshot.
const withMade = (ctx, added) => {
  const objectsOf = new Map(ctx.objectsOf);
  const held = { ...ctx.held };
  for (const a of added) {
    objectsOf.set(a.unity, [...(objectsOf.get(a.unity) ?? []), a.key]);
    held[a.unity] = { parent: a.parent };
  }
  return { ...ctx, objectsOf, held };
};

function generate(ctx, top, into, atOrigin = false) {
  const { added, after, records, faults, implied, absorbed, paired, outcomes, planned, structures } = addPlan(ctx, top, into);
  const origin = e => { const c = new Map(cellsOf(e.node).map(x => [x.path, x.v])); c.set('transform.m02', 0); c.set('transform.m12', 0); return c; };
  const made = new Map();
  added.forEach((a, index) => {
    const derived = Boolean(a.template || a.copy);
    made.set(a.key, { unity: a.unity, index, derived, parent: a.parent, ...(atOrigin && a.parent === into ? { cells: origin } : {}) });
    for (const x of [...(a.members ?? []), ...(a.places ?? [])]) made.set(x.key, { unity: x.unity, index: -1, derived: true });
  });
  const lowered = leavesOf(withMade(ctx, added), true, planned, made);
  const mine = f => made.has(f.source);
  return {
    added, records, structures,
    faults: [...faults, ...lowered.unencodable.filter(mine)],
    dependencies: dependenciesOf(planned.S, new Set(Object.keys(outcomes))),
    implied, absorbed, paired, outcomes,
    fresh: lowered.fresh,
    imageAssets: lowered.imageAssets,
    ops: [...added.map(entry => creationOp(entry, after.get(entry.key))), ...lowered.ops],
    replaces: lowered.replaces,
    suppressed: lowered.suppressed,
    ledger: lowered.ledger,
  };
}

const reverseZ = entries => {
  const byId = new Map(entries.map(e => [e.node.id, e]));
  const roots = [];
  const kids = new Map();
  for (const e of entries) {
    const p = e.parent && byId.get(e.parent.node.id);
    if (!p) { roots.push(e); continue; }
    if (!kids.has(p)) kids.set(p, []);
    kids.get(p).push(e);
  }
  const out = [];
  const walk = e => {
    out.push(e);
    const xs = kids.get(e) ?? [];
    for (let i = xs.length - 1; i >= 0; i--) walk(xs[i]);
  };
  for (let i = roots.length - 1; i >= 0; i--) walk(roots[i]);
  return out;
};

export function treeReconcile(ctx, d, conflicts = null) {
  const { S, R, T, out } = planOf(ctx, null, true);
  if (conflicts && out.faults.some(f => f.kind === 'conflict')) {
    const masters = new Map(S.nodes.filter(n => n.anchor).map(n => [n.id, n]));
    for (const f of out.faults) {
      const master = masters.get(f.source);
      if (f.kind !== 'conflict' || !master || !f.targets?.length) continue;
      const key = master.names[0].key;
      const example = d.index.all.find(e => !e.internal && e.names.some(n => n.key === key));
      if (!example) continue;
      const definition = ctx.ws.internalMasters?.get(key) ?? ctx.ws.authoritative?.get(key);
      conflicts.push({ key, label: [example.node.name, definition?.node.name].filter(Boolean).join(' / '), targets: f.targets });
    }
  }
  const pairOf = new Map(out.plan.pairs.map(([sid, t, via]) => [sid, { t, via }]));
  const namesOf = new Map(S.nodes.map(n => [n.id, n.names]));
  const rowOf = (sid, { t, via }) => {
    let fallback = null;
    for (const { key, reach } of namesOf.get(sid) ?? []) {
      if (reach !== 'spec') continue;
      for (const row of R.byKey.get(key) ?? []) {
        if (row[2] !== t || !whole(row)) continue;
        if ((row.table === ctx.recordTable) === (via === 'record')) return row;
        fallback ??= row;
      }
    }
    return fallback;
  };
  const hasWholeSentinel = (key, sentinel) =>
    (R.loweredByKey.get(key) ?? []).some(l => l.k[2] === sentinel);
  const excludedBy = sid => (namesOf.get(sid) ?? []).find(x => x.reach === 'spec' && hasWholeSentinel(x.key, NONE))?.key ?? null;
  const passedBy = sid => (namesOf.get(sid) ?? []).find(x => (x.reach === 'spec' || x.reach === 'comp') && hasWholeSentinel(x.key, PASS))?.key ?? null;
  const skipMemo = new Map();
  const skipOf = e => {
    if (!e) return null;
    if (skipMemo.has(e)) return skipMemo.get(e);
    const res = excludedBy(S.idOf(e)) ?? (e.parent ? skipOf(e.parent) : null);
    skipMemo.set(e, res);
    return res;
  };
  const instRootMemo = new Map();
  const isInstRoot = e => {
    if (instRootMemo.has(e)) return instRootMemo.get(e);
    const d0 = decide(ctx, e, R);
    let res = false;
    if (d0.kind === 'object') {
      const g = parseGid(d0.unity);
      res = Boolean(g && g.type === GID_FILE);
    }
    instRootMemo.set(e, res);
    return res;
  };
  const roleOf = e => {
    for (let p = e.parent; p; p = p.parent) if (isInstRoot(p)) return 'member';
    return isInstRoot(e) ? 'instance' : null;
  };

  const suppressedAll = out.suppressed;
  const suppCount = new Map();
  const nonOwnedSwapBy = new Map();
  for (const s of suppressedAll) {
    if (s.source) suppCount.set(s.source, (suppCount.get(s.source) ?? 0) + 1);
    if (s.kind === 'non-owned-swap') nonOwnedSwapBy.set(s.source, s);
  }
  const faultCount = new Map();
  const mismatchBy = new Map();
  for (const f of out.faults) {
    if (f.source) faultCount.set(f.source, (faultCount.get(f.source) ?? 0) + 1);
    if (f.kind === 'mismatch' && f.source) mismatchBy.set(f.source, f);
  }
  const builtReplaces = buildReplaces(ctx, S, T, out, [], []);
  const replaceBy = new Map(builtReplaces.map(r => [r.seed, r]));

  const includeInternal = ctx.req.includeInternal === true;
  const shown = d.index.all.filter(e => includeInternal || !e.internal);
  return reverseZ(shown).map(e => {
    const sid = S.idOf(e), p = pairOf.get(sid);
    const ab = e.node.absoluteBoundingBox;
    const root = d.index.byId.get(e.frame)?.node.absoluteBoundingBox;
    const wireNames = namesOf.get(sid) ?? [];
    const srcMap = S.overrideSourceByNode.get(sid);
    let overrideCount = 0;
    if (srcMap) {
      for (const src of srcMap.values())
        if (src === 'overridden' || src === 'component-prop' || src === 'derived-layout' || src === 'swapped') overrideCount++;
    }
    const rep = replaceBy.get(sid);
    const nonOwned = nonOwnedSwapBy.get(sid);
    const mis = mismatchBy.get(sid);
    const swap = rep
      ? { from: rep.from, to: rep.to, toAssetGuid: rep.toAssetGuid, owned: true, keepCount: rep.keepOverrides.length, dropCount: rep.dropOverrides.length }
      : nonOwned && mis
        ? { from: T.get(mis.target)?.from ?? null, to: mis.master, toAssetGuid: parseGid(mis.master)?.type === GID_FILE ? parseGid(mis.master).guid : null, owned: false, keepCount: 0, dropCount: 0 }
        : null;
    return {
      id: e.node.id,
      key: e.names[0].key,
      names: e.names.map((n, i) => {
        const scope = { key: n.key, at: n.at, reach: wireNames[i]?.reach === 'spec' ? 'spec' : 'gen' };
        if (n.scopeKind) {
          scope.kind = n.scopeKind;
          const master = ctx.ws.authoritative.get(n.token) ?? ctx.ws.internalMasters.get(n.token);
          if (master) scope.label = master.node.name;
        }
        return scope;
      }),
      name: e.node.name,
      type: e.node.type,
      assetKeys: sourceAssetKeys(e.node),
      ...(typeof (e.node.textData?.characters ?? e.node.characters) === 'string'
        ? { characters: e.node.textData?.characters ?? e.node.characters } : {}),
      depth: e.depth,
      parent: e.parent?.node.id ?? null,
      unity: p?.t ?? null,
      pair: p ? rowOf(sid, p) : null,
      corrKind: p ? p.via : 'unpaired',
      rect: ab ? [ab.x - (root?.x ?? 0), ab.y - (root?.y ?? 0), ab.width, ab.height] : [0, 0, e.node.size?.x ?? 0, e.node.size?.y ?? 0],
      visible: e.node.visible !== false,
      skip: skipOf(e),
      pass: passedBy(sid),
      swap,
      internal: Boolean(e.internal),
      overrideCount,
      ...(mis?.master ? { mismatchMaster: mis.master } : {}),
      faultCount: faultCount.get(sid) ?? 0,
      suppressedCount: suppCount.get(sid) ?? 0,
      role: roleOf(e),
    };
  });
}

const HOLDER = 'GlobalObjectId_V1-2-00000000000000000000000000000000-0-0';

export function previewReconcile(ctx, d, top) {
  const w = top.node.size?.x ?? 0, h = top.node.size?.y ?? 0;
  const tree = new Map(treeReconcile(ctx, d).map(n => [n.id, n]));
  const t = tree.get(top.node.id);
  if (t?.unity) return { paired: t.unity, w, h, added: [], leaves: [], ops: [], replaces: [], suppressed: [] };
  if (t?.skip) return { skipped: true, w: 0, h: 0, added: [], leaves: [], ops: [], replaces: [], suppressed: [] };
  const { added, faults, implied, absorbed, paired, outcomes, fresh, ops, replaces, suppressed } = generate(ctx, top, HOLDER, true);
  return {
    w, h, added, faults, implied, absorbed, paired, outcomes,
    leaves: fresh.filter(l => parseType(l.type) || l.index === -1),
    ops, replaces, suppressed,
  };
}
