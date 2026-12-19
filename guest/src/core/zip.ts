import { inflateBounded } from "./inflate.ts";
import { HttpError } from "./types.ts";

export interface ZipEntry {
  name: string;
  method: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
  flags: number;
}

export interface ZipLimits {
  maxEntries: number;
  maxTotalUncompressed: number;
  maxRatio: number;
}

const bad = (code = "corrupt_file", msg = "The file appears to be damaged and could not be read.") =>
  new HttpError(422, code, msg);

/** Reads the central directory of a ZIP container (no ZIP64, no encryption). */
export function readZipDirectory(buf: Uint8Array, limits: ZipLimits): ZipEntry[] {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const minEocd = 22;
  if (buf.length < minEocd) throw bad();
  let eocd = -1;
  const stop = Math.max(0, buf.length - 0xffff - minEocd);
  for (let i = buf.length - minEocd; i >= stop; i--) {
    if (dv.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw bad();
  const count = dv.getUint16(eocd + 10, true);
  const cdSize = dv.getUint32(eocd + 12, true);
  const cdOffset = dv.getUint32(eocd + 16, true);
  if (count === 0xffff || cdOffset === 0xffffffff) {
    throw bad("unsupported_zip64", "Very large workbooks (ZIP64) are not supported.");
  }
  if (count > limits.maxEntries) throw bad("too_many_parts", "The workbook has more internal parts than TAXXY allows.");
  if (cdOffset + cdSize > buf.length) throw bad();
  const entries: ZipEntry[] = [];
  let p = cdOffset;
  let totalUncompressed = 0;
  const td = new TextDecoder();
  for (let i = 0; i < count; i++) {
    if (p + 46 > buf.length || dv.getUint32(p, true) !== 0x02014b50) throw bad();
    const flags = dv.getUint16(p + 8, true);
    const method = dv.getUint16(p + 10, true);
    const compressedSize = dv.getUint32(p + 20, true);
    const uncompressedSize = dv.getUint32(p + 24, true);
    const nameLen = dv.getUint16(p + 28, true);
    const extraLen = dv.getUint16(p + 30, true);
    const commentLen = dv.getUint16(p + 32, true);
    const localHeaderOffset = dv.getUint32(p + 42, true);
    const name = td.decode(buf.subarray(p + 46, p + 46 + nameLen));
    if (flags & 0x1) throw bad("encrypted_file", "Password-protected files are not supported.");
    if (name.includes("..") || name.startsWith("/") || name.includes("\\")) throw bad();
    totalUncompressed += uncompressedSize;
    if (totalUncompressed > limits.maxTotalUncompressed) {
      throw bad("decompression_limit", "The file expands beyond TAXXY's safety limits.");
    }
    if (compressedSize > 0 && uncompressedSize / compressedSize > limits.maxRatio) {
      throw bad("decompression_limit", "The file expands beyond TAXXY's safety limits.");
    }
    entries.push({ name, method, compressedSize, uncompressedSize, localHeaderOffset, flags });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

export async function readZipEntry(buf: Uint8Array, e: ZipEntry, maxOut: number): Promise<Uint8Array> {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const p = e.localHeaderOffset;
  if (p + 30 > buf.length || dv.getUint32(p, true) !== 0x04034b50) throw bad();
  const nameLen = dv.getUint16(p + 26, true);
  const extraLen = dv.getUint16(p + 28, true);
  const start = p + 30 + nameLen + extraLen;
  const end = start + e.compressedSize;
  if (end > buf.length) throw bad();
  const data = buf.subarray(start, end);
  // Declared sizes are attacker-controlled; the inflate cap is the real guard.
  const cap = Math.min(maxOut, Math.max(e.uncompressedSize, 1) + 1024);
  if (e.method === 0) {
    if (data.length > maxOut) throw bad("decompression_limit", "The file expands beyond TAXXY's safety limits.");
    return data.slice();
  }
  if (e.method === 8) return inflateBounded(data, "deflate-raw", cap);
  throw bad("unsupported_compression", "The workbook uses an unsupported compression method.");
}

// ---------------------------------------------------------------- ZIP writer

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

export function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) c = CRC_TABLE[(c ^ data[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** Writes an uncompressed (STORE) ZIP. Used for the XLSX export. */
export function writeZipStore(files: { name: string; data: Uint8Array }[]): Uint8Array {
  const te = new TextEncoder();
  const locals: Uint8Array[] = [];
  const centrals: Uint8Array[] = [];
  let offset = 0;
  for (const f of files) {
    const name = te.encode(f.name);
    const crc = crc32(f.data);
    const lh = new Uint8Array(30 + name.length);
    const l = new DataView(lh.buffer);
    l.setUint32(0, 0x04034b50, true);
    l.setUint16(4, 20, true);
    l.setUint16(6, 0x0800, true); // UTF-8 names
    l.setUint16(8, 0, true);
    l.setUint32(14, crc, true);
    l.setUint32(18, f.data.length, true);
    l.setUint32(22, f.data.length, true);
    l.setUint16(26, name.length, true);
    lh.set(name, 30);
    const ch = new Uint8Array(46 + name.length);
    const c = new DataView(ch.buffer);
    c.setUint32(0, 0x02014b50, true);
    c.setUint16(4, 20, true);
    c.setUint16(6, 20, true);
    c.setUint16(8, 0x0800, true);
    c.setUint32(16, crc, true);
    c.setUint32(20, f.data.length, true);
    c.setUint32(24, f.data.length, true);
    c.setUint16(28, name.length, true);
    c.setUint32(42, offset, true);
    ch.set(name, 46);
    locals.push(lh, f.data);
    centrals.push(ch);
    offset += lh.length + f.data.length;
  }
  const cdSize = centrals.reduce((s, x) => s + x.length, 0);
  const eocd = new Uint8Array(22);
  const e = new DataView(eocd.buffer);
  e.setUint32(0, 0x06054b50, true);
  e.setUint16(8, files.length, true);
  e.setUint16(10, files.length, true);
  e.setUint32(12, cdSize, true);
  e.setUint32(16, offset, true);
  const all = [...locals, ...centrals, eocd];
  const out = new Uint8Array(all.reduce((s, x) => s + x.length, 0));
  let o = 0;
  for (const a of all) {
    out.set(a, o);
    o += a.length;
  }
  return out;
}
