import zlib from "node:zlib";

function readUInt64LE(buf, offset) {
  const lo = buf.readUInt32LE(offset);
  const hi = buf.readUInt32LE(offset + 4);
  const val = hi * 4294967296 + lo;
  if (!Number.isSafeInteger(val)) throw new Error("zip: 64-bit offset exceeds safe integer range");
  return val;
}

function findEocd(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 22) throw new Error("not a zip: buffer too small");
  const minOff = Math.max(0, buf.length - 65557);
  for (let p = buf.length - 22; p >= minOff; p--) {
    if (buf.readUInt32LE(p) !== 0x06054b50) continue;
    const commentLen = buf.readUInt16LE(p + 20);
    if (p + 22 + commentLen === buf.length) return p;
  }
  throw new Error("not a zip: no end of central directory");
}

function readZip64Extra(extra, needUncomp, needComp, needLocal) {
  let off = 0;
  while (off + 4 <= extra.length) {
    const id = extra.readUInt16LE(off);
    const sz = extra.readUInt16LE(off + 2);
    off += 4;
    if (off + sz > extra.length) break;
    if (id === 0x0001) {
      let cur = off;
      const out = {};
      if (needUncomp && cur + 8 <= off + sz) { out.uncompSize = readUInt64LE(extra, cur); cur += 8; }
      if (needComp && cur + 8 <= off + sz) { out.compSize = readUInt64LE(extra, cur); cur += 8; }
      if (needLocal && cur + 8 <= off + sz) { out.localOffset = readUInt64LE(extra, cur); cur += 8; }
      return out;
    }
    off += sz;
  }
  return null;
}

export function unzip(rawInput) {
  const buf = Buffer.isBuffer(rawInput) ? rawInput : Buffer.from(rawInput);
  const eocd = findEocd(buf);
  let count = buf.readUInt16LE(eocd + 10);
  let cdSize = buf.readUInt32LE(eocd + 12);
  let cdOffset = buf.readUInt32LE(eocd + 16);

  if (count === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    if (eocd < 20 || buf.readUInt32LE(eocd - 20) !== 0x07064b50)
      throw new Error("zip: missing zip64 end of central directory locator");
    const z64Off = readUInt64LE(buf, eocd - 12);
    if (z64Off + 56 > buf.length || buf.readUInt32LE(z64Off) !== 0x06064b50)
      throw new Error("zip: invalid zip64 end of central directory");
    count = readUInt64LE(buf, z64Off + 32);
    cdSize = readUInt64LE(buf, z64Off + 40);
    cdOffset = readUInt64LE(buf, z64Off + 48);
  }

  if (cdOffset + cdSize > buf.length) throw new Error("zip: central directory out of bounds");

  const files = new Map();
  let p = cdOffset;
  for (let i = 0; i < count; i++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50)
      throw new Error("zip: broken central directory");
    const flags = buf.readUInt16LE(p + 8);
    const method = buf.readUInt16LE(p + 10);
    const crc = buf.readUInt32LE(p + 16);
    let compSize = buf.readUInt32LE(p + 20);
    let uncompSize = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    let local = buf.readUInt32LE(p + 42);
    if (p + 46 + nameLen + extraLen + commentLen > buf.length)
      throw new Error("zip: central directory entry truncated");

    const name = buf.toString("utf8", p + 46, p + 46 + nameLen);
    if ((flags & 1) !== 0) throw new Error(`zip: ${name} is encrypted`);
    if (uncompSize === 0xffffffff || compSize === 0xffffffff || local === 0xffffffff) {
      const extra = buf.subarray(p + 46 + nameLen, p + 46 + nameLen + extraLen);
      const z64 = readZip64Extra(extra, uncompSize === 0xffffffff, compSize === 0xffffffff, local === 0xffffffff);
      if (!z64) throw new Error(`zip: ${name} missing zip64 extra field`);
      if (z64.uncompSize !== undefined) uncompSize = z64.uncompSize;
      if (z64.compSize !== undefined) compSize = z64.compSize;
      if (z64.localOffset !== undefined) local = z64.localOffset;
    }

    if (local + 30 > buf.length || buf.readUInt32LE(local) !== 0x04034b50)
      throw new Error(`zip: ${name} invalid local file header`);
    const localNameLen = buf.readUInt16LE(local + 26);
    const localExtraLen = buf.readUInt16LE(local + 28);
    const start = local + 30 + localNameLen + localExtraLen;
    if (start + compSize > buf.length) throw new Error(`zip: ${name} payload out of bounds`);

    const raw = buf.subarray(start, start + compSize);
    if (!name.endsWith("/")) {
      let data;
      if (method === 0) data = raw;
      else if (method === 8) data = zlib.inflateRawSync(raw);
      else throw new Error(`zip: ${name} uses compression method ${method}`);
      if (data.length !== uncompSize)
        throw new Error(`zip: ${name} size mismatch (${data.length} != ${uncompSize})`);
      if (zlib.crc32(data) !== crc)
        throw new Error(`zip: ${name} CRC-32 mismatch`);
      files.set(name, data);
    }
    p += 46 + nameLen + extraLen + commentLen;
  }
  return files;
}
