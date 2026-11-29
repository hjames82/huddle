import { open, type FileHandle } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import zlib from 'node:zlib';
import { Readable, Transform } from 'node:stream';

/**
 * A small, defensive ZIP reader and writer (no dependencies).
 *
 * Reader: reads only the central directory up front, then one entry at a time on demand, so a
 * multi-gigabyte archive is never held in memory. Every archive is checked before anything is
 * read from it:
 *   - entry count and total declared uncompressed size are capped;
 *   - names must be relative paths without "..", backslashes, drive letters or NUL bytes
 *     (the whole archive is refused otherwise — nothing is ever extracted to disk by name);
 *   - encrypted entries and methods other than stored/deflate are refused;
 *   - an entry whose declared compression ratio is absurd is refused (zip bomb), and while
 *     inflating, the real output is counted: going past the declared size, the per-entry cap or the
 *     archive-wide cap aborts at once, so lying headers don't help; CRC-32 is verified.
 * ZIP64 archives (over 4 GB or 65,535 entries) are supported.
 *
 * Writer: sequential, sizes known up front (deflate for buffers, stored for files), ZIP64 when needed.
 */

export class ZipError extends Error {
  constructor(
    public code: 'not_zip' | 'unsafe_path' | 'too_many_entries' | 'too_large' | 'zip_bomb' | 'unsupported' | 'corrupt',
    message: string,
  ) {
    super(message);
  }
}

export interface ZipLimits {
  maxEntries: number;
  /** Sum of all entries' uncompressed sizes (declared and actual). */
  maxTotalBytes: number;
  /** Largest single entry we will inflate. */
  maxEntryBytes: number;
  /** Largest uncompressed/compressed ratio allowed for entries over 1 MB. */
  maxRatio: number;
}

export const DEFAULT_ZIP_LIMITS: ZipLimits = {
  maxEntries: 200_000,
  maxTotalBytes: 20 * 1024 ** 3,
  maxEntryBytes: 1024 ** 3,
  maxRatio: 1000,
};

export interface ZipEntry {
  name: string;
  method: number;
  crc: number;
  compressedSize: number;
  size: number;
  localOffset: number;
  isDir: boolean;
  isSymlink: boolean;
}

const SIG_EOCD = 0x06054b50;
const SIG_EOCD64 = 0x06064b50;
const SIG_EOCD64_LOC = 0x07064b50;
const SIG_CEN = 0x02014b50;
const SIG_LOC = 0x04034b50;
const U32 = 0xffffffff;

/** Refuse names that could escape a directory or confuse anything that treats them as paths. */
export function safeEntryName(name: string): boolean {
  if (!name || name.length > 1024) return false;
  if (name.includes('\0') || name.includes('\\')) return false;
  if (name.startsWith('/') || /^[a-zA-Z]:/.test(name)) return false;
  return !name.split('/').some((seg) => seg === '..');
}

const big = (b: Buffer, o: number) => Number(b.readBigUInt64LE(o));

export class ZipReader {
  private totalRead = 0;
  private constructor(
    private fh: FileHandle,
    private path: string,
    public readonly entries: ZipEntry[],
    private limits: ZipLimits,
  ) {}

  static async open(path: string, limits: ZipLimits = DEFAULT_ZIP_LIMITS): Promise<ZipReader> {
    const fh = await open(path, 'r');
    try {
      const entries = await readCentralDirectory(fh, limits);
      return new ZipReader(fh, path, entries, limits);
    } catch (e) {
      await fh.close();
      throw e;
    }
  }

  async close() {
    await this.fh.close().catch(() => {});
  }

  get(name: string): ZipEntry | undefined {
    return this.entries.find((e) => e.name === name);
  }

  /** A stream of the entry's uncompressed bytes, with every limit enforced as it flows. */
  async stream(entry: ZipEntry, maxBytes = this.limits.maxEntryBytes): Promise<Readable> {
    if (entry.size > maxBytes) throw new ZipError('too_large', `${entry.name} is too large`);
    const head = Buffer.alloc(30);
    await this.fh.read(head, 0, 30, entry.localOffset);
    if (head.readUInt32LE(0) !== SIG_LOC) throw new ZipError('corrupt', `Bad local header for ${entry.name}`);
    const start = entry.localOffset + 30 + head.readUInt16LE(26) + head.readUInt16LE(28);
    const raw = entry.compressedSize
      ? createReadStream(this.path, { start, end: start + entry.compressedSize - 1, highWaterMark: 256 * 1024 })
      : Readable.from([]);
    const inflated: Readable = entry.method === 8 ? raw.pipe(zlib.createInflateRaw()) : raw;
    raw.on('error', (e: Error) => inflated.destroy(e));
    let seen = 0;
    let crc = 0;
    const self = this;
    const guard = new Transform({
      transform(chunk: Buffer, _enc, cb) {
        seen += chunk.length;
        self.totalRead += chunk.length;
        if (seen > entry.size || seen > maxBytes) return cb(new ZipError('zip_bomb', `${entry.name} is bigger than its header says`));
        if (self.totalRead > self.limits.maxTotalBytes) return cb(new ZipError('zip_bomb', 'The archive expands to more than the allowed size'));
        crc = zlib.crc32(chunk, crc);
        cb(null, chunk);
      },
      flush(cb) {
        if (seen !== entry.size) return cb(new ZipError('corrupt', `${entry.name} is truncated`));
        if ((crc >>> 0) !== entry.crc) return cb(new ZipError('corrupt', `${entry.name} failed its checksum`));
        cb();
      },
    });
    inflated.on('error', (e) => guard.destroy(e instanceof ZipError ? e : new ZipError('corrupt', `${entry.name}: ${e.message}`)));
    guard.on('close', () => {
      raw.destroy();
      if (inflated !== raw) inflated.destroy();
    });
    return inflated.pipe(guard);
  }

  /** The whole entry as a buffer (capped). */
  async read(entry: ZipEntry, maxBytes = 256 * 1024 * 1024): Promise<Buffer> {
    const s = await this.stream(entry, maxBytes);
    const chunks: Buffer[] = [];
    for await (const c of s) chunks.push(c as Buffer);
    return Buffer.concat(chunks);
  }

  /** Parse a JSON entry; null when missing. */
  async json<T = unknown>(name: string, maxBytes?: number): Promise<T | null> {
    const e = this.get(name);
    if (!e) return null;
    const buf = await this.read(e, maxBytes);
    try {
      return JSON.parse(buf.toString('utf8').replace(/^\uFEFF/, '')) as T;
    } catch {
      throw new ZipError('corrupt', `${name} is not valid JSON`);
    }
  }
}

async function readCentralDirectory(fh: FileHandle, limits: ZipLimits): Promise<ZipEntry[]> {
  const { size: fileSize } = await fh.stat();
  if (fileSize < 22) throw new ZipError('not_zip', 'This is not a ZIP file');
  const tailLen = Math.min(fileSize, 22 + 65535 + 20);
  const tail = Buffer.alloc(tailLen);
  await fh.read(tail, 0, tailLen, fileSize - tailLen);
  let eocd = -1;
  for (let i = tailLen - 22; i >= 0; i--) {
    if (tail.readUInt32LE(i) === SIG_EOCD) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new ZipError('not_zip', 'This is not a ZIP file');
  let count = tail.readUInt16LE(eocd + 10);
  let cdSize = tail.readUInt32LE(eocd + 12);
  let cdOffset = tail.readUInt32LE(eocd + 16);
  if (count === 0xffff || cdSize === U32 || cdOffset === U32) {
    const loc = eocd - 20;
    if (loc < 0 || tail.readUInt32LE(loc) !== SIG_EOCD64_LOC) throw new ZipError('corrupt', 'Missing ZIP64 locator');
    const rec = Buffer.alloc(56);
    await fh.read(rec, 0, 56, big(tail, loc + 8));
    if (rec.readUInt32LE(0) !== SIG_EOCD64) throw new ZipError('corrupt', 'Bad ZIP64 directory');
    count = big(rec, 32);
    cdSize = big(rec, 40);
    cdOffset = big(rec, 48);
  }
  if (count > limits.maxEntries) throw new ZipError('too_many_entries', `The archive has ${count.toLocaleString()} files (limit ${limits.maxEntries.toLocaleString()})`);
  if (cdOffset + cdSize > fileSize || cdSize > 512 * 1024 * 1024) throw new ZipError('corrupt', 'The archive directory is damaged');
  const cd = Buffer.alloc(cdSize);
  await fh.read(cd, 0, cdSize, cdOffset);

  const entries: ZipEntry[] = [];
  let total = 0;
  let p = 0;
  for (let i = 0; i < count; i++) {
    if (p + 46 > cd.length || cd.readUInt32LE(p) !== SIG_CEN) throw new ZipError('corrupt', 'The archive directory is damaged');
    const flags = cd.readUInt16LE(p + 8);
    const method = cd.readUInt16LE(p + 10);
    const crc = cd.readUInt32LE(p + 16);
    let compressedSize = cd.readUInt32LE(p + 20);
    let size = cd.readUInt32LE(p + 24);
    const nameLen = cd.readUInt16LE(p + 28);
    const extraLen = cd.readUInt16LE(p + 30);
    const commentLen = cd.readUInt16LE(p + 32);
    const extAttr = cd.readUInt32LE(p + 38);
    let localOffset = cd.readUInt32LE(p + 42);
    const name = cd.subarray(p + 46, p + 46 + nameLen).toString('utf8');
    const extra = cd.subarray(p + 46 + nameLen, p + 46 + nameLen + extraLen);
    for (let x = 0; x + 4 <= extra.length; ) {
      const id = extra.readUInt16LE(x);
      const len = extra.readUInt16LE(x + 2);
      if (id === 0x0001) {
        let o = x + 4;
        if (size === U32 && o + 8 <= x + 4 + len) (size = big(extra, o)), (o += 8);
        if (compressedSize === U32 && o + 8 <= x + 4 + len) (compressedSize = big(extra, o)), (o += 8);
        if (localOffset === U32 && o + 8 <= x + 4 + len) localOffset = big(extra, o);
      }
      x += 4 + len;
    }
    p += 46 + nameLen + extraLen + commentLen;

    if (!safeEntryName(name)) throw new ZipError('unsafe_path', `The archive contains an unsafe file name (${name.slice(0, 80)})`);
    if (flags & 0x1) throw new ZipError('unsupported', 'Encrypted archives are not supported');
    const isDir = name.endsWith('/');
    const isSymlink = ((extAttr >>> 16) & 0o170000) === 0o120000;
    if (!isDir && method !== 0 && method !== 8) throw new ZipError('unsupported', `Unsupported compression in ${name}`);
    if (localOffset + compressedSize > fileSize) throw new ZipError('corrupt', `${name} is outside the archive`);
    if (size > 1024 * 1024 && size / Math.max(1, compressedSize) > limits.maxRatio) throw new ZipError('zip_bomb', `${name} expands suspiciously far (possible zip bomb)`);
    total += size;
    if (total > limits.maxTotalBytes) throw new ZipError('too_large', 'The archive expands to more than the allowed size');
    entries.push({ name, method, crc, compressedSize, size, localOffset, isDir, isSymlink });
  }
  return entries;
}

// ---------------------------------------------------------------- writer

function dosTime(d: Date) {
  const time = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
  const date = (Math.max(0, d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  return { time, date };
}

interface Written {
  name: Buffer;
  method: number;
  crc: number;
  csize: number;
  size: number;
  offset: number;
  time: number;
  date: number;
}

export class ZipWriter {
  private offset = 0;
  private written: Written[] = [];
  private names = new Set<string>();
  private constructor(private fh: FileHandle) {}

  static async create(path: string) {
    return new ZipWriter(await open(path, 'w'));
  }

  get bytesWritten() {
    return this.offset;
  }

  private async write(b: Buffer) {
    await this.fh.write(b, 0, b.length, this.offset);
    this.offset += b.length;
  }

  /** Unique name inside the archive (adds " (2)" before the extension on clashes). */
  uniqueName(name: string) {
    let n = name;
    for (let i = 2; this.names.has(n); i++) n = name.replace(/(\.[^./]*)?$/, (ext) => ` (${i})${ext ?? ''}`);
    return n;
  }

  private async header(name: string, method: number, crc: number, csize: number, size: number) {
    const n = Buffer.from(name, 'utf8');
    if (!safeEntryName(name)) throw new ZipError('unsafe_path', `unsafe name ${name}`);
    this.names.add(name);
    const { time, date } = dosTime(new Date());
    const z64 = size >= U32 || csize >= U32;
    const extra = z64 ? Buffer.alloc(20) : Buffer.alloc(0);
    if (z64) {
      extra.writeUInt16LE(0x0001, 0);
      extra.writeUInt16LE(16, 2);
      extra.writeBigUInt64LE(BigInt(size), 4);
      extra.writeBigUInt64LE(BigInt(csize), 12);
    }
    const h = Buffer.alloc(30);
    h.writeUInt32LE(SIG_LOC, 0);
    h.writeUInt16LE(z64 ? 45 : 20, 4);
    h.writeUInt16LE(0x0800, 6); // UTF-8 names
    h.writeUInt16LE(method, 8);
    h.writeUInt16LE(time, 10);
    h.writeUInt16LE(date, 12);
    h.writeUInt32LE(crc >>> 0, 14);
    h.writeUInt32LE(z64 ? U32 : csize, 18);
    h.writeUInt32LE(z64 ? U32 : size, 22);
    h.writeUInt16LE(n.length, 26);
    h.writeUInt16LE(extra.length, 28);
    this.written.push({ name: n, method, crc, csize, size, offset: this.offset, time, date });
    await this.write(Buffer.concat([h, n, extra]));
  }

  async addBuffer(name: string, data: Buffer | string) {
    const buf = typeof data === 'string' ? Buffer.from(data, 'utf8') : data;
    const crc = zlib.crc32(buf);
    const deflated = buf.length > 64 ? zlib.deflateRawSync(buf, { level: 6 }) : null;
    const useDeflate = !!deflated && deflated.length < buf.length;
    const body = useDeflate ? deflated! : buf;
    await this.header(name, useDeflate ? 8 : 0, crc, body.length, buf.length);
    await this.write(body);
  }

  /** Copy a file from a stream factory (read twice: once for the CRC, once to copy). Stored, not compressed. */
  async addStream(name: string, open: () => Readable) {
    let crc = 0;
    let size = 0;
    for await (const c of open()) {
      crc = zlib.crc32(c as Buffer, crc);
      size += (c as Buffer).length;
    }
    await this.header(name, 0, crc, size, size);
    let copied = 0;
    for await (const c of open()) {
      const b = c as Buffer;
      const room = size - copied;
      if (room <= 0) break;
      await this.write(b.length > room ? b.subarray(0, room) : b);
      copied += Math.min(b.length, room);
    }
    if (copied !== size) throw new Error(`${name} changed while it was being exported`);
  }

  async finish() {
    const cdStart = this.offset;
    for (const w of this.written) {
      const z64 = w.size >= U32 || w.csize >= U32 || w.offset >= U32;
      const extra = z64 ? Buffer.alloc(28) : Buffer.alloc(0);
      if (z64) {
        extra.writeUInt16LE(0x0001, 0);
        extra.writeUInt16LE(24, 2);
        extra.writeBigUInt64LE(BigInt(w.size), 4);
        extra.writeBigUInt64LE(BigInt(w.csize), 12);
        extra.writeBigUInt64LE(BigInt(w.offset), 20);
      }
      const h = Buffer.alloc(46);
      h.writeUInt32LE(SIG_CEN, 0);
      h.writeUInt16LE((3 << 8) | (z64 ? 45 : 20), 4); // made by Unix
      h.writeUInt16LE(z64 ? 45 : 20, 6);
      h.writeUInt16LE(0x0800, 8);
      h.writeUInt16LE(w.method, 10);
      h.writeUInt16LE(w.time, 12);
      h.writeUInt16LE(w.date, 14);
      h.writeUInt32LE(w.crc >>> 0, 16);
      h.writeUInt32LE(z64 ? U32 : w.csize, 20);
      h.writeUInt32LE(z64 ? U32 : w.size, 24);
      h.writeUInt16LE(w.name.length, 28);
      h.writeUInt16LE(extra.length, 30);
      h.writeUInt32LE((0o100644 << 16) >>> 0, 38);
      h.writeUInt32LE(z64 ? U32 : w.offset, 42);
      await this.write(Buffer.concat([h, w.name, extra]));
    }
    const cdSize = this.offset - cdStart;
    const n = this.written.length;
    const z64 = n >= 0xffff || cdStart >= U32 || cdSize >= U32;
    if (z64) {
      const rec = Buffer.alloc(56);
      rec.writeUInt32LE(SIG_EOCD64, 0);
      rec.writeBigUInt64LE(44n, 4);
      rec.writeUInt16LE(45, 12);
      rec.writeUInt16LE(45, 14);
      rec.writeBigUInt64LE(BigInt(n), 24);
      rec.writeBigUInt64LE(BigInt(n), 32);
      rec.writeBigUInt64LE(BigInt(cdSize), 40);
      rec.writeBigUInt64LE(BigInt(cdStart), 48);
      const recAt = this.offset;
      await this.write(rec);
      const loc = Buffer.alloc(20);
      loc.writeUInt32LE(SIG_EOCD64_LOC, 0);
      loc.writeBigUInt64LE(BigInt(recAt), 8);
      loc.writeUInt32LE(1, 16);
      await this.write(loc);
    }
    const e = Buffer.alloc(22);
    e.writeUInt32LE(SIG_EOCD, 0);
    e.writeUInt16LE(z64 ? 0xffff : n, 8);
    e.writeUInt16LE(z64 ? 0xffff : n, 10);
    e.writeUInt32LE(z64 ? U32 : cdSize, 12);
    e.writeUInt32LE(z64 ? U32 : cdStart, 16);
    await this.write(e);
    await this.fh.close();
  }

  async abort() {
    await this.fh.close().catch(() => {});
  }
}
