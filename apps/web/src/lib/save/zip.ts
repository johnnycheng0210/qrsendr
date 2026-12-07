/**
 * Streaming ZIP writer ("stored": no compression, every byte kept as sent).
 *
 * Used to deliver several received files as ONE download: browsers only allow a page
 * to start several downloads with permission, and once that's denied they never ask
 * again. Entries are written as their data arrives (sizes and CRC follow each file in
 * a data descriptor), so memory stays flat. ZIP64 records are used only where a size
 * or offset needs them, so ordinary archives open everywhere (Windows Explorer too).
 * Because sizes are known up front, the exact archive size is computed in advance.
 */

const SIG_LOCAL = 0x04034b50;
const SIG_DESCRIPTOR = 0x08074b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_ZIP64_END = 0x06064b50;
const SIG_ZIP64_LOCATOR = 0x07064b50;
const SIG_END = 0x06054b50;
const FLAGS = 0x0808; // bit 3: sizes in data descriptor; bit 11: UTF-8 names
const MAX32 = 0xffffffff;
const MAX16 = 0xffff;

// ---- CRC-32 (IEEE) -----------------------------------------------------------------

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(data: Uint8Array, crc = 0): number {
  let c = ~crc >>> 0;
  for (let i = 0; i < data.length; i++) c = CRC_TABLE[(c ^ data[i]!) & 0xff]! ^ (c >>> 8);
  return ~c >>> 0;
}

// ---- helpers -----------------------------------------------------------------------

const utf8 = new TextEncoder();

/** MS-DOS date/time fields (local time; clamped to the format's 1980–2107 range). */
function dosDateTime(ms: number): { time: number; date: number } {
  const d = new Date(ms > 0 ? ms : Date.now());
  const year = Math.min(Math.max(d.getFullYear(), 1980), 2107);
  return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2),
    date: ((year - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
  };
}

class Writer {
  readonly bytes: Uint8Array;
  private readonly view: DataView;
  private pos = 0;
  constructor(size: number) {
    this.bytes = new Uint8Array(size);
    this.view = new DataView(this.bytes.buffer);
  }
  u16(v: number) {
    this.view.setUint16(this.pos, v, true);
    this.pos += 2;
  }
  u32(v: number) {
    this.view.setUint32(this.pos, v >>> 0, true);
    this.pos += 4;
  }
  u64(v: number) {
    this.view.setBigUint64(this.pos, BigInt(v), true);
    this.pos += 8;
  }
  raw(b: Uint8Array) {
    this.bytes.set(b, this.pos);
    this.pos += b.length;
  }
}

export interface ZipEntryInfo {
  name: string;
  size: number;
  lastModified: number;
}

interface Entry {
  name: Uint8Array;
  size: number;
  zip64: boolean;
  offset: number;
  crc: number;
  time: number;
  date: number;
}

const localHeaderSize = (name: Uint8Array, zip64: boolean) => 30 + name.length + (zip64 ? 20 : 0);
const descriptorSize = (zip64: boolean) => (zip64 ? 24 : 16);
const centralExtra = (zip64: boolean, offset: number) => {
  const fields = (zip64 ? 2 : 0) + (offset >= MAX32 ? 1 : 0);
  return fields ? 4 + 8 * fields : 0;
};

/** Exact size of the archive `ZipStream` will produce for these entries. */
export function zipSize(entries: ZipEntryInfo[]): number {
  let offset = 0;
  let central = 0;
  for (const e of entries) {
    const name = utf8.encode(e.name);
    const zip64 = e.size >= MAX32;
    central += 46 + name.length + centralExtra(zip64, offset);
    offset += localHeaderSize(name, zip64) + e.size + descriptorSize(zip64);
  }
  const needs64 = entries.length >= MAX16 || offset >= MAX32 || central >= MAX32;
  return offset + central + (needs64 ? 56 + 20 : 0) + 22;
}

/**
 * Produces the archive's bytes in order. For each file call `begin()`, feed its data
 * through `data()` (which also tracks the CRC), then `end()`; finally `finish()`.
 */
export class ZipStream {
  private readonly entries: Entry[] = [];
  private offset = 0;
  private current: Entry | null = null;
  private received = 0;

  begin(info: ZipEntryInfo): Uint8Array {
    if (this.current) throw new Error("previous zip entry not ended");
    const name = utf8.encode(info.name);
    const zip64 = info.size >= MAX32;
    const { time, date } = dosDateTime(info.lastModified);
    const entry: Entry = { name, size: info.size, zip64, offset: this.offset, crc: 0, time, date };
    const w = new Writer(localHeaderSize(name, zip64));
    w.u32(SIG_LOCAL);
    w.u16(zip64 ? 45 : 20);
    w.u16(FLAGS);
    w.u16(0); // stored
    w.u16(time);
    w.u16(date);
    w.u32(0); // CRC: in the data descriptor
    w.u32(zip64 ? MAX32 : 0);
    w.u32(zip64 ? MAX32 : 0);
    w.u16(name.length);
    w.u16(zip64 ? 20 : 0);
    w.raw(name);
    if (zip64) {
      w.u16(0x0001);
      w.u16(16);
      w.u64(0);
      w.u64(0);
    }
    this.current = entry;
    this.received = 0;
    this.offset += w.bytes.length;
    return w.bytes;
  }

  data(chunk: Uint8Array): Uint8Array {
    const entry = this.current;
    if (!entry) throw new Error("zip data outside an entry");
    entry.crc = crc32(chunk, entry.crc);
    this.received += chunk.length;
    this.offset += chunk.length;
    return chunk;
  }

  end(): Uint8Array {
    const entry = this.current;
    if (!entry) throw new Error("no zip entry to end");
    if (this.received !== entry.size) throw new Error(`${entry.size} bytes announced, ${this.received} written`);
    const w = new Writer(descriptorSize(entry.zip64));
    w.u32(SIG_DESCRIPTOR);
    w.u32(entry.crc);
    if (entry.zip64) {
      w.u64(entry.size);
      w.u64(entry.size);
    } else {
      w.u32(entry.size);
      w.u32(entry.size);
    }
    this.entries.push(entry);
    this.current = null;
    this.offset += w.bytes.length;
    return w.bytes;
  }

  /** Central directory and end records. */
  finish(): Uint8Array {
    if (this.current) throw new Error("zip entry still open");
    const centralStart = this.offset;
    const centralSize = this.entries.reduce((n, e) => n + 46 + e.name.length + centralExtra(e.zip64, e.offset), 0);
    const needs64 = this.entries.length >= MAX16 || centralStart >= MAX32 || centralSize >= MAX32;
    const w = new Writer(centralSize + (needs64 ? 76 : 0) + 22);
    for (const e of this.entries) {
      const extra = centralExtra(e.zip64, e.offset);
      w.u32(SIG_CENTRAL);
      w.u16(45); // made by: ZIP 4.5, MS-DOS attributes
      w.u16(e.zip64 || e.offset >= MAX32 ? 45 : 20);
      w.u16(FLAGS);
      w.u16(0);
      w.u16(e.time);
      w.u16(e.date);
      w.u32(e.crc);
      w.u32(e.zip64 ? MAX32 : e.size);
      w.u32(e.zip64 ? MAX32 : e.size);
      w.u16(e.name.length);
      w.u16(extra);
      w.u16(0); // comment
      w.u16(0); // disk
      w.u16(0); // internal attributes
      w.u32(0); // external attributes
      w.u32(e.offset >= MAX32 ? MAX32 : e.offset);
      w.raw(e.name);
      if (extra) {
        w.u16(0x0001);
        w.u16(extra - 4);
        if (e.zip64) {
          w.u64(e.size); // uncompressed
          w.u64(e.size); // compressed
        }
        if (e.offset >= MAX32) w.u64(e.offset);
      }
    }
    if (needs64) {
      const zip64EndOffset = centralStart + centralSize;
      w.u32(SIG_ZIP64_END);
      w.u64(44);
      w.u16(45);
      w.u16(45);
      w.u32(0);
      w.u32(0);
      w.u64(this.entries.length);
      w.u64(this.entries.length);
      w.u64(centralSize);
      w.u64(centralStart);
      w.u32(SIG_ZIP64_LOCATOR);
      w.u32(0);
      w.u64(zip64EndOffset);
      w.u32(1);
    }
    w.u32(SIG_END);
    w.u16(0);
    w.u16(0);
    w.u16(Math.min(this.entries.length, MAX16));
    w.u16(Math.min(this.entries.length, MAX16));
    w.u32(needs64 ? MAX32 : centralSize);
    w.u32(needs64 ? MAX32 : centralStart);
    w.u16(0);
    this.offset += w.bytes.length;
    return w.bytes;
  }

  get bytesWritten(): number {
    return this.offset;
  }
}

/** "QRsendr 2026-11-18 14.32 (5 files).zip" */
export function archiveName(count: number, now = Date.now()): string {
  const d = new Date(now);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `QRsendr ${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}.${pad(d.getMinutes())} (${count} files).zip`;
}
