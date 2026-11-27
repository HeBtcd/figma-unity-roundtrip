import { identity } from '../identity.mjs';

const annotate = node => {
  if (typeof node.id === 'string' && node.id.includes(';'))
    node.master = node.id.split(';').at(-1).replace(/^I(?!\:)/, '');
  node.origin = node.master ?? node.id;
  for (const c of node.children ?? []) annotate(c);
};

const isMaster = node => node.type === 'SYMBOL' || node.type === 'COMPONENT';

export const fullName = (node, parent) =>
  parent != null && (parent.type === 'COMPONENT_SET' || parent.isStateGroup === true)
    ? `${parent.name} / ${node.name}` : node.name;

const stamp = (node, parent, tokenOf, within, ident) => {
  if (isMaster(node) || node.type === 'INSTANCE') {
    node.component = tokenOf(node, parent);
    if (node.component !== undefined && node.component !== null) {
      const setKey = ident.componentSetKey(node.type === 'INSTANCE' ? node.componentId : node.id);
      if (setKey !== undefined) node.componentSet = setKey;
    }
  }
  if (within !== undefined) node.within = within;
  for (const c of node.children ?? []) stamp(c, node, tokenOf, node.component ?? within, ident);
};

const collect = exported => {
  const ident = identity(exported, exported.fileKey ?? exported.documentId ?? null);
  const tokenOf = new Map();
  const walk = (node, parent) => {
    if (isMaster(node)) {
      const own = ident.componentKey(node.id);
      const name = fullName(node, parent);
      const tok = own ?? `~${exported.documentId}/${node.id}`;
      tokenOf.set(node.id, tok);
    }
    for (const c of node.children ?? []) walk(c, node);
  };
  for (const p of exported.document?.children ?? []) walk(p, null);
  return { tokenOf, ident };
};

export const docOf = exported => {
  const { tokenOf, ident } = collect(exported);
  const pages = structuredClone(exported.document.children);
  const addressed = n => { n.address = ident.address(n.id); for (const c of n.children ?? []) addressed(c); };
  for (const p of pages) {
    annotate(p);
    addressed(p);
    stamp(p, null, (n, parent) =>
      n.type === 'INSTANCE' ? tokenOf.get(n.componentId) ?? `~${exported.documentId}/${n.componentId}`
                          : tokenOf.get(n.id), undefined, ident);
  }
  return { id: exported.documentId, pages };
};
