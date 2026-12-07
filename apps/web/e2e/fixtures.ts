import { createHash, randomBytes } from "node:crypto";
import { createReadStream, mkdtempSync, readFileSync, rmSync, writeFileSync, openSync, writeSync, closeSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, expect, test as base, webkit, type Browser, type BrowserContext, type Page } from "@playwright/test";

export type SenderBrowser = "chromium" | "webkit";

export interface WorkerFixtures {
  senderBrowser: SenderBrowser;
  phoneBrowser: Browser;
}

export interface TestFixtures {
  /**
   * The PC's browser: a real on-disk Chromium profile (like a desktop browser),
   * so its private file system has a disk-sized quota.
   */
  pcContext: BrowserContext;
  /** Profile directory of `pcContext`. */
  pcProfileDir: string;
  /** The PC: receiver page, with a stubbed folder picker backed by OPFS. */
  pc: Page;
  /** The phone: sender page (not yet navigated). */
  phone: Page;
  /** Scratch directory for generated test files, removed after the test. */
  files: TestFiles;
}

// Chromium hides host IPs behind mDNS names by default; both browsers run on
// this machine and multicast DNS may not work in CI containers, so expose them.
const CHROMIUM_ARGS = ["--disable-features=WebRtcHideLocalIpsWithMdns"];
/** Marks a browser's root process so tests can find it in /proc (Chromium ignores unknown switches). */
const roleArg = (role: "pc" | "phone") => `--qrsendr-role=${role}`;

export const test = base.extend<TestFixtures, WorkerFixtures>({
  senderBrowser: ["webkit", { option: true, scope: "worker" }],
  phoneBrowser: [
    async ({ senderBrowser }, use) => {
      // QRSENDR_ROLE tags the browser's processes so tests can measure their memory.
      const env = { ...process.env, QRSENDR_ROLE: "phone" } as Record<string, string>;
      const browser = senderBrowser === "webkit" ? await webkit.launch({ env }) : await chromium.launch({ args: [...CHROMIUM_ARGS, roleArg("phone")], env });
      await use(browser);
      await browser.close();
    },
    { scope: "worker" },
  ],
  pcProfileDir: async ({}, use) => {
    const dir = mkdtempSync(join(tmpdir(), "qrsendr-pc-profile-"));
    await use(dir);
    rmSync(dir, { recursive: true, force: true });
  },
  pcContext: async ({ pcProfileDir, baseURL }, use) => {
    const env = { ...process.env, QRSENDR_ROLE: "pc" } as Record<string, string>;
    const context = await chromium.launchPersistentContext(pcProfileDir, { args: [...CHROMIUM_ARGS, roleArg("pc")], baseURL, acceptDownloads: true, env });
    await use(context);
    await context.close();
  },
  pc: async ({ pcContext }, use) => {
    const context = pcContext;
    const page = context.pages()[0] ?? (await context.newPage());
    await page.addInitScript(() => {
      // The real picker is a native dialog; hand out a private-file-system folder instead.
      (window as unknown as { showDirectoryPicker: () => Promise<FileSystemDirectoryHandle> }).showDirectoryPicker = async () => {
        const root = await navigator.storage.getDirectory();
        return root.getDirectoryHandle("Received", { create: true });
      };
    });
    forwardErrors(page, "pc");
    await use(page);
  },
  phone: async ({ phoneBrowser, baseURL }, use) => {
    const context = await phoneBrowser.newContext({
      baseURL,
      viewport: { width: 390, height: 844 },
      userAgent:
        "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
      hasTouch: true,
    });
    const page = await context.newPage();
    forwardErrors(page, "phone");
    await use(page);
    await context.close();
  },
  files: async ({}, use) => {
    const files = new TestFiles();
    await use(files);
    files.cleanup();
  },
});

export { expect };

/**
 * WebKit reports this to Playwright as a page error even when the app catches it
 * (verified with a bare try/catch around RTCDataChannel.send on a closed channel).
 */
const WEBKIT_CAUGHT_SEND_ERROR = "Error sending binary data through RTCDataChannel.";

function forwardErrors(page: Page, who: string): void {
  page.on("pageerror", (err) => {
    if (err.message !== WEBKIT_CAUGHT_SEND_ERROR) console.error(`[${who}] page error:`, err);
  });
  page.on("console", (msg) => {
    if (msg.type() === "error") console.error(`[${who}] console.error:`, msg.text());
  });
}

/** Files are verified as SHA-256 digests of consecutive 32 MiB segments, so even multi-GB files never need to fit in memory. */
export const SEGMENT_BYTES = 32 * 1024 * 1024;

export interface TestFile {
  path: string;
  name: string;
  size: number;
  /** Comma-joined SHA-256 per 32 MiB segment (empty file: digest of nothing). */
  sha256: string;
}

class SegmentHasher {
  private digests: string[] = [];
  private hash = createHash("sha256");
  private filled = 0;
  update(buf: Buffer): void {
    let offset = 0;
    while (offset < buf.length) {
      const take = Math.min(buf.length - offset, SEGMENT_BYTES - this.filled);
      this.hash.update(buf.subarray(offset, offset + take));
      this.filled += take;
      offset += take;
      if (this.filled === SEGMENT_BYTES) {
        this.digests.push(this.hash.digest("hex"));
        this.hash = createHash("sha256");
        this.filled = 0;
      }
    }
  }
  digest(): string {
    if (this.filled > 0 || this.digests.length === 0) this.digests.push(this.hash.digest("hex"));
    return this.digests.join(",");
  }
}

export class TestFiles {
  readonly dir = mkdtempSync(join(tmpdir(), "qrsendr-e2e-"));

  /** A file of `size` random bytes (written in 4 MiB pieces, so any size works). */
  create(name: string, size: number): TestFile {
    const path = join(this.dir, name);
    const hash = new SegmentHasher();
    const fd = openSync(path, "w");
    const piece = 4 * 1024 * 1024;
    for (let written = 0; written < size; ) {
      const buf = randomBytes(Math.min(piece, size - written));
      writeSync(fd, buf);
      hash.update(buf);
      written += buf.length;
    }
    closeSync(fd);
    return { path, name, size, sha256: hash.digest() };
  }

  createText(name: string, text: string): TestFile {
    const path = join(this.dir, name);
    writeFileSync(path, text);
    const hash = new SegmentHasher();
    hash.update(Buffer.from(text));
    return { path, name, size: Buffer.byteLength(text), sha256: hash.digest() };
  }

  cleanup(): void {
    rmSync(this.dir, { recursive: true, force: true });
  }
}

export function sha256File(path: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = new SegmentHasher();
    createReadStream(path)
      .on("data", (d) => hash.update(d as Buffer))
      .on("end", () => resolve(hash.digest()))
      .on("error", reject);
  });
}

// ---- flows -----------------------------------------------------------------

/** Open QRsendr on the PC and return the link encoded in the QR code. */
export async function openReceiver(pc: Page, query = ""): Promise<string> {
  await pc.goto(`/${query}`);
  await expect(pc.getByTestId("qr").locator("svg")).toBeVisible();
  const url = await pc.getByTestId("join-url").textContent();
  expect(url).toMatch(/\/r\/[0-9a-f]{32}$/);
  return url!;
}

/** Scan (open the link on the phone) and wait until both sides say connected. Returns ms taken. */
export async function pair(pc: Page, phone: Page, query = ""): Promise<number> {
  const url = await openReceiver(pc, query);
  const started = Date.now();
  await phone.goto(url);
  await expect(phone.getByText("Connected to computer")).toBeVisible();
  await expect(pc.getByText("Connected to iPhone")).toBeVisible();
  return Date.now() - started;
}

/** SHA-256 of every file in the receiver's (stubbed) chosen folder. */
export async function receivedFolder(pc: Page): Promise<Record<string, { size: number; sha256: string }>> {
  return pc.evaluate(async (segment) => {
    const hex = (buf: ArrayBuffer) => Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");
    const root = await navigator.storage.getDirectory();
    const dir = await root.getDirectoryHandle("Received", { create: true });
    const out: Record<string, { size: number; sha256: string }> = {};
    for await (const [name, handle] of (dir as unknown as { entries(): AsyncIterable<[string, FileSystemHandle]> }).entries()) {
      if (handle.kind !== "file") continue;
      const file = await (handle as FileSystemFileHandle).getFile();
      const digests: string[] = [];
      for (let start = 0; start < file.size || digests.length === 0; start += segment) {
        digests.push(hex(await crypto.subtle.digest("SHA-256", await file.slice(start, start + segment).arrayBuffer())));
      }
      out[name] = { size: file.size, sha256: digests.join(",") };
    }
    return out;
  }, SEGMENT_BYTES);
}

export async function clearReceivedFolder(pc: Page): Promise<void> {
  await pc.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    try {
      await root.removeEntry("Received", { recursive: true });
    } catch {
      /* not there */
    }
  });
}

/** Wait until the PC's transfer ends; fail immediately (with its message) if it ends badly. */
export async function expectPcTransferComplete(pc: Page, timeout = 60_000): Promise<void> {
  const outcome = pc.locator('[data-testid="transfer-complete"], [data-testid="transfer-failed"], [data-testid="transfer-rejected"]');
  await expect(outcome).toBeVisible({ timeout });
  const id = await outcome.getAttribute("data-testid");
  if (id !== "transfer-complete") throw new Error(`transfer ended as ${id}: ${await outcome.locator("h2").textContent()}`);
}

/** Read a ZIP archive (stored entries, as QRsendr writes them) → name → bytes. Checks each CRC. */
export function readZip(path: string): Map<string, Buffer> {
  const buf = readFileSync(path);
  const eocd = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (eocd < 0) throw new Error("not a zip");
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const out = new Map<string, Buffer>();
  for (let i = 0; i < count; i++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error("bad central directory");
    const crc = buf.readUInt32LE(p + 16);
    const size = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString("utf8");
    const dataStart = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const data = buf.subarray(dataStart, dataStart + size);
    if (zlibCrc32(data) !== crc) throw new Error(`CRC mismatch for ${name}`);
    out.set(name, data);
    p += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

function zlibCrc32(data: Buffer): number {
  let c = ~0 >>> 0;
  for (const b of data) {
    c ^= b;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  return ~c >>> 0;
}

/** Segmented SHA-256 of a buffer, comparable with `TestFile.sha256`. */
export function sha256Buffer(data: Buffer): string {
  const hash = new SegmentHasher();
  hash.update(data);
  return hash.digest();
}
