import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { archiveName, crc32, ZipStream, zipSize, type ZipEntryInfo } from "./zip.ts";

function build(files: { info: ZipEntryInfo; data: Uint8Array }[], pieces = 3): Uint8Array {
  const zip = new ZipStream();
  const parts: Uint8Array[] = [];
  for (const f of files) {
    parts.push(zip.begin(f.info));
    // Feed the data in a few pieces, as the receiver does.
    const step = Math.max(1, Math.ceil(f.data.length / pieces));
    for (let i = 0; i < f.data.length; i += step) parts.push(zip.data(f.data.subarray(i, i + step)));
    parts.push(zip.end());
  }
  parts.push(zip.finish());
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  expect(zip.bytesWritten).toBe(out.length);
  return out;
}

const random = (n: number, seed: number) => {
  const a = new Uint8Array(n);
  let x = seed;
  for (let i = 0; i < n; i++) a[i] = (x = (x * 1103515245 + 12345) >>> 0) >>> 24;
  return a;
};

/** Verify with Python's zipfile (an independent implementation), when available. */
function pythonCheck(bytes: Uint8Array): { name: string; size: number; crc: number }[] | null {
  const probe = spawnSync("python3", ["-c", "print(1)"]);
  if (probe.status !== 0) return null;
  const dir = mkdtempSync(join(tmpdir(), "qrsendr-zip-"));
  try {
    const path = join(dir, "t.zip");
    writeFileSync(path, bytes);
    const script = `import zipfile,json,sys
z=zipfile.ZipFile(sys.argv[1])
bad=z.testzip()
assert bad is None, bad
print(json.dumps([{"name":i.filename,"size":i.file_size,"crc":i.CRC} for i in z.infolist()]))`;
    const r = spawnSync("python3", ["-c", script, path], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
    if (r.status !== 0) throw new Error(r.stderr);
    return JSON.parse(r.stdout);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("crc32", () => {
  it("matches the standard check value", () => {
    expect(crc32(new TextEncoder().encode("123456789"))).toBe(0xcbf43926);
  });
  it("is incremental", () => {
    const d = random(1000, 7);
    expect(crc32(d.subarray(300), crc32(d.subarray(0, 300)))).toBe(crc32(d));
  });
});

describe("ZipStream", () => {
  const files = [
    { info: { name: "Video_2026-11-18_14-32-05.mov", size: 70_000, lastModified: Date.UTC(2026, 10, 18) }, data: random(70_000, 1) },
    { info: { name: "empty.txt", size: 0, lastModified: 0 }, data: new Uint8Array() },
    { info: { name: "ünïcödé 写真.heic", size: 1234, lastModified: Date.UTC(2026, 0, 1) }, data: random(1234, 2) },
  ];

  it("predicts its exact size", () => {
    expect(build(files).length).toBe(zipSize(files.map((f) => f.info)));
  });

  it("produces an archive Python's zipfile accepts, with exact contents", () => {
    const result = pythonCheck(build(files));
    if (!result) return; // python3 not installed
    expect(result).toEqual(files.map((f) => ({ name: f.info.name, size: f.info.size, crc: crc32(f.data) })));
  });

  it("switches to ZIP64 end records past 65,535 entries", () => {
    const many = Array.from({ length: 65_536 }, (_, i) => ({ info: { name: `${i}`, size: 0, lastModified: 0 }, data: new Uint8Array() }));
    const bytes = build(many, 1);
    expect(bytes.length).toBe(zipSize(many.map((f) => f.info)));
    const result = pythonCheck(bytes);
    if (result) expect(result).toHaveLength(65_536);
  }, 60_000);

  it("refuses a file whose byte count doesn't match", () => {
    const zip = new ZipStream();
    zip.begin({ name: "a", size: 10, lastModified: 0 });
    zip.data(new Uint8Array(4));
    expect(() => zip.end()).toThrow(/10 bytes announced, 4 written/);
  });
});

describe("archiveName", () => {
  it("names the archive by date and count", () => {
    expect(archiveName(5, new Date(2026, 10, 18, 14, 32).getTime())).toBe("QRsendr 2026-11-18 14.32 (5 files).zip");
  });
});
