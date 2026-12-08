import { identity, stripI } from './identity.mjs';

const hidden = (obj, k, value) => Object.defineProperty(obj, k, { value, enumerable: false, configurable: true, writable: true });

const annotate = node => {
  if (typeof node.id === 'string' && node.id.includes(';')) {
    const chain = node.id.split(';').map(stripI);
    node.master = chain.at(-1);
    hidden(node, 'slotChain', chain);
  } else {
    hidden(node, 'slotChain', typeof node.id === 'string' ? [stripI(node.id)] : []);
  }
  node.origin = node.master ?? node.id;
  for (const c of node.children ?? []) annotate(c);
};

const isMaster = node => node.type === 'SYMBOL' || node.type === 'COMPONENT';

export const fullName = (node, parent) =>
  parent != null && (parent.type === 'COMPONENT_SET' || parent.isStateGroup === true)
    ? `${parent.name} / ${node.name}` : node.name;

const collect = exported => {
  const ident = identity(exported, exported.fileKey ?? exported.documentId ?? null);
  const tokenOf = new Map();
  const walk = (node, parent) => {
    if (isMaster(node)) {
      const own = ident.componentKey(node.id);
      const tok = own ?? `~${exported.documentId}/${node.id}`;
      tokenOf.set(node.id, tok);
    }
    for (const c of node.children ?? []) walk(c, node);
  };
  for (const p of exported.document?.children ?? []) walk(p, null);
  return { tokenOf, ident };
};

const collectInlineOverrides = pages => {
  const byId = new Map();
  const add = (id, fields) => {
    if (!id || !Array.isArray(fields) || fields.length === 0) return;
    const prev = byId.get(id) ?? [];
    byId.set(id, [...new Set([...prev, ...fields])]);
  };
  const walk = n => {
    if (n?.type === 'INSTANCE' && Array.isArray(n.overrides)) {
      for (const ov of n.overrides) if (ov?.id) add(ov.id, ov.overriddenFields);
    }
    if (Array.isArray(n?.overriddenFields)) add(n.id, n.overriddenFields);
    for (const c of n?.children ?? []) walk(c);
  };
  for (const p of pages) walk(p);
  return byId;
};

export const docOf = exported => {
  const { tokenOf, ident } = collect(exported);
  const resolveToken = compId => (compId == null ? null : tokenOf.get(compId) ?? ident.componentKey(compId) ?? `~${exported.documentId}/${compId}`);
  const pages = structuredClone(exported.document.children);
  const inlineOvs = collectInlineOverrides(pages);
  const rawProv = exported._resolve?.provenance ?? null;
  const restOvs = exported._restOverrides ?? {};
  const provenance = new Map();

  const stamp = (node, parent, within) => {
    if (isMaster(node) || node.type === 'INSTANCE') {
      node.component = node.type === 'INSTANCE' ? resolveToken(node.componentId) : tokenOf.get(node.id);
      if (node.component !== undefined && node.component !== null) {
        const setKey = ident.componentSetKey(node.type === 'INSTANCE' ? node.componentId : node.id);
        if (setKey !== undefined) node.componentSet = setKey;
      }
    }
    if (within !== undefined) node.within = within;

    const id = node.id;
    const ov = rawProv?.ovByAddr?.[id] ?? null;
    const cpa = rawProv?.componentPropAssignments?.[id] ?? null;
    const der = rawProv?.derivedOf?.[id] ?? null;
    const swap = rawProv?.swappedTo?.[id] ?? null;
    const scale = rawProv?.uniformScaleFactor?.[id] ?? null;
    const styles = rawProv?.styles?.[id] ?? null;
    const structDiff = rawProv?.structuralDiffs?.[id] ?? null;
    const restOv = restOvs[id] ?? null;
    const inlineFields = inlineOvs.get(id) ?? null;

    const overriddenFields = [...new Set([
      ...(ov?.fields ?? []),
      ...(restOv?.fields ?? []),
      ...(inlineFields ?? []),
    ])];
    const derivedFields = [...new Set(der?.fields ?? [])];
    const propFields = [...new Set(cpa?.fields ?? [])];
    const wasCompId = swap?.wasComp ?? node.wasComponentId ?? null;
    const wasComponent = wasCompId != null ? resolveToken(wasCompId) : (node.wasComponent ?? null);
    const propDefs = ident.componentPropertyDefinitions(node.type === 'INSTANCE' ? node.componentId : node.id);

    const entry = {
      id,
      slotChain: node.slotChain,
      hasProvenance: rawProv != null || restOv != null || inlineFields != null,
      overriddenFields,
      derivedFields,
      propFields,
      ovByAddr: ov,
      componentPropAssignments: cpa,
      derivedOf: der,
      swappedTo: swap ? { ...swap, wasToken: wasComponent, toToken: resolveToken(swap.toComp) }
        : (wasCompId != null ? { wasComp: wasCompId, wasToken: wasComponent, toComp: node.componentId ?? null, toToken: node.component ?? null, via: 'direct' } : null),
      uniformScaleFactor: scale,
      styles,
      structuralDiffs: structDiff,
      componentPropertyDefinitions: propDefs,
    };
    provenance.set(id, entry);
    hidden(node, 'wasComponent', wasComponent);
    hidden(node, 'overriddenFields', overriddenFields);
    hidden(node, 'componentPropAssignments', cpa);
    hidden(node, 'componentPropertyDefinitions', propDefs);
    hidden(node, 'provenance', entry);

    for (const c of node.children ?? []) stamp(c, node, node.component ?? within);
  };

  const addressed = n => { n.address = ident.address(n.id); for (const c of n.children ?? []) addressed(c); };
  for (const p of pages) {
    annotate(p);
    addressed(p);
    stamp(p, null, undefined);
  }
  return {
    id: exported.documentId,
    pages,
    ident,
    provenance,
    superseded: exported._resolve?.superseded ?? [],
    unresolved: exported._resolve?.unresolved ?? [],
  };
};
