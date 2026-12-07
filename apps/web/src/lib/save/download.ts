/**
 * Save as normal browser downloads, for browsers without folder access.
 *
 * Preferred: a streamed download through our service worker (public/sw.js),
 * which keeps memory flat for any file size. Fallback: collect the file in a
 * Blob and download that, which needs the whole file in memory (browsers page
 * large Blobs to disk, but this is the last resort).
 */
import type { FileEntry, FileSink, SinkFactory } from "@qrsendr/protocol";
import { sanitizeFileName, splitExtension } from "./names.ts";
import { archiveName, ZipStream, zipSize } from "./zip.ts";

export type DownloadMode = "stream" | "blob";

const SW_URL = "/sw.js";
const DOWNLOAD_PREFIX = "/__qrsendr/dl/";

let registration: Promise<ServiceWorkerRegistration | null> | null = null;

/** Register the download service worker once. Resolves `null` where unavailable. */
export function prepareStreamDownloads(): Promise<ServiceWorkerRegistration | null> {
  registration ??= (async () => {
    if (!("serviceWorker" in navigator) || !window.isSecureContext) return null;
    try {
      await navigator.serviceWorker.register(SW_URL, { scope: "/" });
      const ready = await navigator.serviceWorker.ready;
      return ready.active ? ready : null;
    } catch (err) {
      console.warn("[qrsendr] service worker unavailable; using Blob downloads", err);
      return null;
    }
  })();
  return registration;
}

export async function bestDownloadMode(): Promise<DownloadMode> {
  return (await prepareStreamDownloads()) ? "stream" : "blob";
}

/** Bytes into one browser download. */
interface DownloadStream {
  write(data: Uint8Array): Promise<void>;
  close(): Promise<void>;
  abort(reason: string): Promise<void>;
}

export const BLOCKED_DOWNLOAD_MESSAGE =
  "The browser blocked or cancelled the download. Allow downloads for this site (the download icon in the address bar), or choose a folder instead.";

/**
 * Sinks for an accepted transfer saved as downloads. One file downloads as itself;
 * several arrive as ONE zip, because a page needs permission to start several
 * downloads and a browser never asks again once that's been declined.
 */
export function downloadSinkFactory(mode: DownloadMode, files: FileEntry[]): { factory: SinkFactory; archive: string | null } {
  if (files.length <= 1) return { factory: (entry) => openDownload(mode, sanitizeFileName(entry.name), entry.size), archive: null };
  const archive = archiveName(files.length);
  return { factory: zipSinkFactory(mode, files, archive), archive };
}

function zipSinkFactory(mode: DownloadMode, files: FileEntry[], archive: string): SinkFactory {
  // Unique, safe names inside the archive, decided up front so the size is exact.
  const taken = new Set<string>();
  const names = new Map<number, string>();
  for (const f of files) {
    let name = sanitizeFileName(f.name);
    const [base, ext] = splitExtension(name);
    for (let i = 1; taken.has(name.toLowerCase()); i++) name = `${base} (${i})${ext}`;
    taken.add(name.toLowerCase());
    names.set(f.id, name);
  }
  const infos = files.map((f) => ({ name: names.get(f.id)!, size: f.size, lastModified: f.lastModified }));
  const zip = new ZipStream();
  let download: Promise<DownloadStream> | null = null;
  let closed = 0;
  let aborted = false;
  const out = () => (download ??= openDownload(mode, archive, zipSize(infos)));

  // The receiver creates, writes and closes sinks strictly in file order, one at a time.
  return async (entry: FileEntry): Promise<FileSink> => {
    const stream = await out();
    await stream.write(zip.begin({ name: names.get(entry.id)!, size: entry.size, lastModified: entry.lastModified }));
    return {
      write: (data) => stream.write(zip.data(data)),
      async close() {
        await stream.write(zip.end());
        if (++closed === files.length) {
          await stream.write(zip.finish());
          await stream.close();
        }
      },
      async abort(reason) {
        if (aborted) return;
        aborted = true;
        await stream.abort(reason);
      },
    };
  };
}

async function openDownload(mode: DownloadMode, name: string, size: number): Promise<DownloadStream> {
  if (mode === "stream") {
    const stream = await openStreamDownload(name, size);
    if (stream) return stream;
  }
  return openBlobDownload(name);
}

async function openStreamDownload(name: string, size: number): Promise<DownloadStream | null> {
  const reg = await prepareStreamDownloads();
  const worker = reg?.active;
  if (!worker) return null;

  const id = crypto.getRandomValues(new Uint32Array(2)).join("");
  const { port1: port, port2 } = new MessageChannel();
  // The worker asks for data one piece at a time ("pull"), so at most a few
  // MiB are ever queued between this page and the download.
  let credit = 0;
  let waiter: (() => void) | null = null;
  let failed: Error | null = null;
  port.onmessage = (event: MessageEvent<{ type: "registered" | "pull" | "cancel" }>) => {
    if (event.data.type === "pull") credit++;
    else if (event.data.type === "cancel") failed = new Error(BLOCKED_DOWNLOAD_MESSAGE);
    else return;
    const wake = waiter;
    waiter = null;
    wake?.();
  };

  const ok = await new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => resolve(false), 3000);
    const ack = (event: MessageEvent<{ type: string }>) => {
      if (event.data.type === "registered") {
        clearTimeout(timer);
        resolve(true);
      }
    };
    port.addEventListener("message", ack, { once: true });
    worker.postMessage({ type: "register", id, name, size, port: port2 }, [port2]);
  });
  if (!ok) {
    port.close();
    return null;
  }
  startDownload(`${DOWNLOAD_PREFIX}${id}/${encodeURIComponent(name)}`);

  const waitForCredit = async () => {
    while (credit === 0 && !failed) await new Promise<void>((resolve) => (waiter = resolve));
    if (failed) throw failed;
    credit--;
  };

  return {
    async write(data) {
      if (data.byteLength === 0) return;
      await waitForCredit();
      // Transfer when we own the whole buffer; copy small views (zip headers share nothing anyway).
      const owned = data.byteOffset === 0 && data.byteLength === data.buffer.byteLength ? data : data.slice();
      const buffer = owned.buffer as ArrayBuffer;
      port.postMessage({ type: "data", buffer, offset: owned.byteOffset, length: owned.byteLength }, [buffer]);
    },
    async close() {
      port.postMessage({ type: "end" });
      port.close();
    },
    async abort(reason) {
      port.postMessage({ type: "abort", reason });
      port.close();
    },
  };
}

function openBlobDownload(name: string): DownloadStream {
  let parts: BlobPart[] = [];
  return {
    async write(data) {
      parts.push(data as Uint8Array<ArrayBuffer>);
    },
    async close() {
      // Generic type on purpose, so no browser renames the file to match its type.
      const blob = new Blob(parts, { type: "application/octet-stream" });
      parts = [];
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = name;
      a.rel = "noopener";
      document.body.append(a);
      a.click();
      a.remove();
      // Give the download manager time to read it before freeing the memory.
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    },
    async abort() {
      parts = [];
    },
  };
}

function startDownload(url: string): void {
  const iframe = document.createElement("iframe");
  iframe.hidden = true;
  iframe.src = url;
  document.body.append(iframe);
  // The download keeps going after the iframe is gone; remove it eventually.
  setTimeout(() => iframe.remove(), 60_000);
}
