/**
 * Save as normal browser downloads, for browsers without folder access.
 *
 * Preferred: a streamed download through our service worker (public/sw.js),
 * which keeps memory flat for any file size. Fallback: collect the file in a
 * Blob and download that, which needs the whole file in memory (browsers page
 * large Blobs to disk, but this is the last resort).
 */
import type { FileEntry, FileSink, SinkFactory } from "@pc-drop/protocol";
import { sanitizeFileName } from "./names.ts";

export type DownloadMode = "stream" | "blob";

const SW_URL = "/sw.js";
const DOWNLOAD_PREFIX = "/__pcdrop/dl/";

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
      console.warn("[pcdrop] service worker unavailable; using Blob downloads", err);
      return null;
    }
  })();
  return registration;
}

export async function bestDownloadMode(): Promise<DownloadMode> {
  return (await prepareStreamDownloads()) ? "stream" : "blob";
}

export function downloadSinkFactory(mode: DownloadMode): SinkFactory {
  return mode === "stream" ? streamSink : blobSink;
}

async function streamSink(entry: FileEntry): Promise<FileSink> {
  const reg = await prepareStreamDownloads();
  const worker = reg?.active;
  if (!worker) return blobSink(entry);

  const id = crypto.getRandomValues(new Uint32Array(2)).join("");
  const name = sanitizeFileName(entry.name);
  const { port1: port, port2 } = new MessageChannel();
  // The worker asks for data one piece at a time ("pull"), so at most a few
  // MiB are ever queued between this page and the download.
  let credit = 0;
  let waiter: (() => void) | null = null;
  let failed: Error | null = null;
  port.onmessage = (event: MessageEvent<{ type: "registered" | "pull" | "cancel" }>) => {
    if (event.data.type === "pull") credit++;
    else if (event.data.type === "cancel") failed = new Error("Download was cancelled in the browser");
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
    worker.postMessage({ type: "register", id, name, size: entry.size, port: port2 }, [port2]);
  });
  if (!ok) {
    port.close();
    return blobSink(entry);
  }
  startDownload(`${DOWNLOAD_PREFIX}${id}/${encodeURIComponent(name)}`);

  const waitForCredit = async () => {
    while (credit === 0 && !failed) await new Promise<void>((resolve) => (waiter = resolve));
    if (failed) throw failed;
    credit--;
  };

  return {
    async write(data) {
      await waitForCredit();
      // Transfer, don't copy: the receiver never touches this buffer again.
      const buffer = data.buffer as ArrayBuffer;
      port.postMessage({ type: "data", buffer, offset: data.byteOffset, length: data.byteLength }, [buffer]);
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

async function blobSink(entry: FileEntry): Promise<FileSink> {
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
      a.download = sanitizeFileName(entry.name);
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
