const UNSET = 0xffffffff;
const g = (x) => (x && x.sessionID !== undefined && x.sessionID !== UNSET ? `${x.sessionID}:${x.localID}` : null);

export const stripI = (s) => (/^I(?!\:)/.test(s) ? s.slice(1) : s);

export function identity(design, fileKey = design?._origin?.fileKey ?? null) {
  const layer = new Map(), key = new Map(), name = new Map(), setName = new Map(), setKey = new Map(), remote = new Map();
  const put = (id, n) => {
    if (!id || !n || typeof n !== "object") return;
    if (n.overrideKey || !layer.has(id)) layer.set(id, g(n.overrideKey) ?? id);
    if (n.componentKey) key.set(id, n.componentKey);
    else if (n.key && (n.type === "SYMBOL" || n.type === "COMPONENT")) key.set(id, n.key);
    if ((n.type === "SYMBOL" || n.type === "COMPONENT") && n.name) name.set(id, n.name);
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
      if (parent.remote !== undefined && !remote.has(id)) {
        remote.set(id, Boolean(parent.remote));
      }
    }
  };
  const compSetsMeta = design.componentSets ?? {};
  for (const [id, meta] of Object.entries(design.components ?? {})) {
    if (!meta || typeof meta !== "object") continue;
    if (meta.key && !key.has(id)) key.set(id, meta.key);
    if (meta.name && !name.has(id)) name.set(id, meta.name);
    if (meta.remote !== undefined) remote.set(id, Boolean(meta.remote));
    if (meta.componentSetId) {
      const cs = compSetsMeta[meta.componentSetId];
      if (cs?.name && !setName.has(id)) setName.set(id, cs.name);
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
