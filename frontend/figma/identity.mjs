const UNSET = 0xffffffff;
const g = (x) => (x && x.sessionID !== undefined && x.sessionID !== UNSET ? `${x.sessionID}:${x.localID}` : null);

export const stripI = (s) => (/^I(?!\:)/.test(s) ? s.slice(1) : s);

export function identity(design, fileKey = design?._origin?.fileKey ?? null) {
  const layer = new Map(), byOverrideKey = new Map();
  const key = new Map(), name = new Map(), setName = new Map(), setKey = new Map(), remote = new Map();
  const propDefs = new Map(), variantAxes = new Map();

  const indexOverrideKey = (localId, ok) => {
    layer.set(localId, ok);
    if (!byOverrideKey.has(ok)) byOverrideKey.set(ok, []);
    const list = byOverrideKey.get(ok);
    if (!list.includes(localId)) list.push(localId);
  };

  const recordPropDefs = (id, defs) => {
    if (!id || !defs || typeof defs !== "object") return;
    propDefs.set(id, { ...(propDefs.get(id) ?? {}), ...defs });
    const axes = {};
    for (const [k, d] of Object.entries(defs)) {
      if (d && typeof d === "object" && (String(d.type ?? "").toLowerCase() === "variant" || Array.isArray(d.variantOptions))) {
        axes[k] = d;
      }
    }
    if (Object.keys(axes).length > 0) variantAxes.set(id, { ...(variantAxes.get(id) ?? {}), ...axes });
  };

  const put = (id, n) => {
    if (!id || !n || typeof n !== "object") return;
    const ok = g(n.overrideKey) ?? (typeof n.overrideKey === "string" ? n.overrideKey : null);
    if (ok || !layer.has(id)) indexOverrideKey(id, ok ?? id);
    if (n.componentKey) key.set(id, n.componentKey);
    else if (n.key && (n.type === "SYMBOL" || n.type === "COMPONENT")) key.set(id, n.key);
    if ((n.type === "SYMBOL" || n.type === "COMPONENT") && n.name) name.set(id, n.name);
    if (n.componentPropertyDefinitions) recordPropDefs(id, n.componentPropertyDefinitions);
    if (n.remote !== undefined || n.isRemote !== undefined) {
      remote.set(id, Boolean(n.remote ?? n.isRemote));
    } else if (n.libraryFileKey && fileKey && n.libraryFileKey !== fileKey) {
      remote.set(id, true);
    }
  };
  const inSet = (id, parent) => {
    if (parent?.type === "COMPONENT_SET" || parent?.isStateGroup) {
      if (parent.name) setName.set(id, parent.name);
      const sk = parent.componentKey ?? parent.key ?? parent.id ?? g(parent.guid);
      if (sk) setKey.set(id, String(sk));
      if (parent.componentPropertyDefinitions) recordPropDefs(id, parent.componentPropertyDefinitions);
      if (parent.remote !== undefined && !remote.has(id)) {
        remote.set(id, Boolean(parent.remote));
      }
    }
  };
  const compSetsMeta = design.componentSets ?? {};
  for (const [csId, cs] of Object.entries(compSetsMeta)) {
    if (cs?.componentPropertyDefinitions) recordPropDefs(csId, cs.componentPropertyDefinitions);
  }
  for (const [id, meta] of Object.entries(design.components ?? {})) {
    if (!meta || typeof meta !== "object") continue;
    if (meta.key && !key.has(id)) key.set(id, meta.key);
    if (meta.name && !name.has(id)) name.set(id, meta.name);
    if (meta.remote !== undefined) remote.set(id, Boolean(meta.remote));
    if (meta.componentPropertyDefinitions) recordPropDefs(id, meta.componentPropertyDefinitions);
    if (meta.componentSetId) {
      const cs = compSetsMeta[meta.componentSetId];
      if (cs?.name && !setName.has(id)) setName.set(id, cs.name);
      if (cs?.componentPropertyDefinitions) recordPropDefs(id, cs.componentPropertyDefinitions);
      const sk = cs?.key ?? meta.componentSetId;
      if (sk && !setKey.has(id)) setKey.set(id, String(sk));
    }
  }
  const fig = design._fig ?? {};
  const internal = [...(fig.internalNodes ?? []), ...(fig.orphanNodes ?? [])];
  const byGuid = new Map(internal.map((n) => [g(n.guid), n]));
  for (const n of internal) {
    const gid = g(n.guid);
    put(gid, n);
    if (gid && n.remote === undefined && !remote.has(gid) && n.componentKey) remote.set(gid, true);
    inSet(gid, byGuid.get(g(n.parentIndex?.guid)));
  }
  (function w(n, parent, inDepCanvas = false) {
    const isDep = inDepCanvas || (n?.type === "CANVAS" && (n.internalOnly === true || n.id === "0:dependencies"));
    put(n.id, n);
    if (n?.id && isDep && n.remote === undefined && !remote.has(n.id) && n.componentKey) {
      remote.set(n.id, true);
    }
    inSet(n.id, parent);
    (n.children ?? []).forEach((c) => w(c, n, isDep));
  })(design.document, null, false);

  const layerOf = (localId) => layer.get(localId) ?? localId;
  const segs = (id) => id.split(";").map((s) => (/^I(?!\:)/.test(s) ? s.slice(1) : s));
  const draft = fileKey ?? "";
  const addressed = new Map();
  return {
    fileKey: fileKey ?? null,
    componentKey: (componentId) => key.get(componentId),
    componentName: (componentId) => name.get(componentId),
    componentSet: (componentId) => setName.get(componentId),
    componentSetKey: (componentId) => setKey.get(componentId),
    componentRemote: (componentId) => remote.get(componentId) ?? false,
    overrideKeyOf: (localId) => layer.get(localId) ?? localId,
    localIdsOf: (overrideKey) => [...(byOverrideKey.get(overrideKey) ?? [])],
    componentPropertyDefinitions: (componentId) => propDefs.get(componentId) ?? null,
    variantAxes: (componentId) => variantAxes.get(componentId) ?? null,
    address: (id) => {
      let a = addressed.get(id);
      if (a === undefined) addressed.set(id, (a = `${draft};${segs(id).map(layerOf).join(";")}`));
      return a;
    },
    relative: (root, id) => {
      const r = segs(root), s = segs(id);
      if (s.length <= r.length || r.some((x, i) => x !== s[i])) return null;
      return s.slice(r.length).map(layerOf).join(";");
    },
  };
}

const relKey = (address, instAddress) => {
  if (address === instAddress) return '';
  const local = a => a.split(';').slice(1).map(stripI);
  const segs = local(address), head = local(instAddress);
  return segs.length > head.length && head.every((h, i) => segs[i] === h)
    ? segs.slice(head.length).join(';') : segs.join(';');
};

export const isInternalPage = p => p.internalOnly === true || p.id === '0:dependencies';
export const isMasterType = n => n.type === 'SYMBOL' || n.type === 'COMPONENT';

export const scopeOf = (node, outer) => {
  const own = (isMasterType(node) || node.type === 'INSTANCE') && node.component !== undefined
    ? node.component : null;
  return own === null ? outer : [...outer, { token: own, addr: node.address, node }];
};

export const componentName = (token, rel) => (rel === '' ? token : `${token}/${rel}`);
export const relOf = n => n.key === n.token ? '' : n.key.startsWith(`${n.token}/`) ? n.key.slice(n.token.length + 1) : null;

export const namesOf = (node, scope) => {
  if (scope.length === 0) return [{ key: node.address, at: 'only' }, { key: node.type, at: 'type' }];
  const out = [{ key: node.address, at: 'own' }];
  for (const c of scope) {
    const r = relKey(node.address, c.addr);
    const variant = c.node.componentSet !== undefined;
    out.push({ key: componentName(c.token, r), at: 'component', token: c.token, scopeKind: variant ? 'variant' : 'component' });
    if (variant)
      out.push({ key: componentName(c.node.componentSet, r), at: 'component', token: c.node.componentSet, scopeKind: 'set' });
  }
  out.push({ key: node.type, at: 'type' });
  return out;
};
