// Read the same resolved export as the editor, without a persistent workspace.
// The adapter's resolver expects a full DOCUMENT, not an arbitrary subtree.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as bundled from 'figma-adapter/translator/bundle';
import { designJsonOf, documentOf } from '../../frontend/figma/session.mjs';

export function readDesign(file, adapter = bundled) {
  if (typeof file !== 'string' || !/\.(zip|json)$/i.test(file))
    throw new Error('readDesign: expected an exported .zip or design.json');
  if (/\.json$/i.test(file)) {
    const raw = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
    const node = raw?.document ?? raw;
    if (node?.type !== 'DOCUMENT') {
      if (!node?.id || typeof node.type !== 'string') throw new Error('readDesign: invalid design node');
      return raw.document ? raw : { document: raw };
    }
    if (!raw.document) return adapter.resolveDesign(raw);
    return documentOf(file, adapter).document;
  }
  const temp = mkdtempSync(join(tmpdir(), 'fur-design-'));
  try {
    return documentOf(designJsonOf(file, temp, adapter), adapter).document;
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

export function selectDesignNode(design, id) {
  const root = design.document ?? design;
  if (id === undefined) return root;
  let found;
  const stack = [root];
  while (stack.length) {
    const n = stack.pop();
    if (n.id === id) {
      if (found) throw new Error('ambiguous design node ' + id);
      found = n;
    }
    for (const c of n.children ?? []) stack.push(c);
  }
  if (!found) throw new Error('design node not found: ' + id);
  return found;
}

export const describeLayer = ({ id, type, name, visible, children }) => ({
  id, type, name, visible: visible !== false, children: children?.length ?? 0,
});

export function listDesignLayers(design, id) {
  const root = selectDesignNode(design, id);
  const nodes = root.type === 'DOCUMENT' ? (root.children ?? []).flatMap(page =>
    (page.children ?? []).map(child => ({ page: page.name, ...describeLayer(child) }))) : (root.children ?? []).map(describeLayer);
  return { root: describeLayer(root), nodes };
}

export function designLayer(design, id) {
  const source = selectDesignNode(design, id);
  if (['DOCUMENT', 'CANVAS'].includes(source.type))
    throw new Error('select a layer with --node (use list to see IDs)');
  const missing = new Set((design._resolve?.unresolved ?? [])
    .filter(f => f.member === 'componentId').map(f => f.id));
  if (missing.size) {
    const pending = [source];
    while (pending.length) {
      const n = pending.pop();
      if (missing.has(n.id)) throw new Error('unresolved component on ' + n.id + ' (supply the complete export)');
      for (const child of n.children ?? []) pending.push(child);
    }
  }
  return source;
}
