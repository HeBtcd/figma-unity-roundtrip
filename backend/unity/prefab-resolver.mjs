import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

// Index just Prefab metadata under the caller's explicit roots. Reuse the
// lookup across reads, but do not cache expanded objects across requests.
export function createPrefabResolver(root) {
  const roots = Array.isArray(root) ? root : [root];
  if (!roots.length || roots.some(dir => typeof dir !== 'string' || !dir.trim()))
    throw new Error('readPrefab: expected at least one prefab directory');
  const files = new Map(), visited = new Set();
  function scan(dir) {
    if (visited.has(dir)) return;
    visited.add(dir);
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const file = join(dir, entry.name);
      if (entry.isDirectory()) scan(file);
      if (!entry.isFile() || !/\.prefab\.meta$/i.test(entry.name)) continue;
      const meta = readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
      const guid = /^guid:[ \t]*([a-f0-9]{32})[ \t]*\r?$/im.exec(meta)?.[1].toLowerCase();
      if (!guid) throw new Error('readPrefab: invalid prefab metadata ' + file);
      const path = file.slice(0, -5);
      const prior = files.get(guid);
      if (prior && prior !== path)
        throw new Error('readPrefab: duplicate prefab GUID ' + guid + ' in ' + [path, prior].sort().join(' and '));
      files.set(guid, path);
    }
  }
  for (const dir of roots) scan(resolve(dir));
  return guid => {
    const path = files.get(guid.toLowerCase());
    return path ? readFileSync(path, 'utf8') : undefined;
  };
}
