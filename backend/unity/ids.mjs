import { createHash } from 'node:crypto';

export function mintFileId(key) {
  const h = createHash('sha256').update(key, 'utf8').digest();
  const v = h.readBigInt64BE(0) & 0x7fffffffffffffffn;
  return v === 0n ? 1n : v;
}

const MASK = 0x7fffffffffffffffn;
export const fold = hops =>
  `${hops.map(h => BigInt.asUintN(64, BigInt(h))).reduce((a, b) => (a ^ b) & MASK)}`;

const stripI = s => (/^I(?!\:)/.test(s) ? s.slice(1) : s);

export const relKey = (address, instAddress) => {
  if (address === instAddress) return '';
  const local = a => a.split(';').slice(1).map(stripI);
  const segs = local(address), head = local(instAddress);
  return segs.length > head.length && head.every((h, i) => segs[i] === h)
    ? segs.slice(head.length).join(';') : segs.join(';');
};
