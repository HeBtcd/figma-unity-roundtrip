import { createHash } from 'node:crypto';

export function mintFileId(key) {
  const h = createHash('sha256').update(key, 'utf8').digest();
  const v = h.readBigInt64BE(0) & 0x7fffffffffffffffn;
  return v === 0n ? 1n : v;
}

const MASK = 0x7fffffffffffffffn;
export const fold = hops =>
  `${hops.map(h => BigInt.asUintN(64, BigInt(h))).reduce((a, b) => (a ^ b) & MASK)}`;

export function instanceIds(instance, objects) {
  const ids = new Map();
  for (const id of objects.keys()) ids.set(id, fold([instance, id]));
  return ids;
}
