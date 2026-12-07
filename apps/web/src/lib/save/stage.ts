/**
 * Receiving on the phone. Safari can't write into a folder or straight into
 * Photos, so incoming files are staged first and then handed to the share sheet
 * ("Save Image", "Save to Files") or downloaded.
 *
 * Staging prefers the origin-private file system (on disk, so a big video doesn't
 * sit in memory) and falls back to memory where writable OPFS files aren't
 * supported.
 */
import type { FileEntry, FileSink, SinkFactory } from "@qrsendr/protocol";
import { sanitizeFileName, uniqueName } from "./names.ts";

const STAGING_DIR = "qrsendr-incoming";

async function stagingDir(transferId: string): Promise<FileSystemDirectoryHandle | null> {
  try {
    if (!navigator.storage?.getDirectory || !("createWritable" in FileSystemFileHandle.prototype)) return null;
    const root = await navigator.storage.getDirectory();
    const all = await root.getDirectoryHandle(STAGING_DIR, { create: true });
    // One folder per transfer: two batches can contain the same file name.
    return await all.getDirectoryHandle(transferId.replace(/[^\w-]/g, "_"), { create: true });
  } catch {
    return null;
  }
}

/** Delete files staged by earlier sessions (they've been saved or abandoned). */
export async function clearStaging(): Promise<void> {
  try {
    const root = await navigator.storage.getDirectory();
    await root.removeEntry(STAGING_DIR, { recursive: true });
  } catch {
    /* nothing staged, or OPFS unavailable */
  }
}

/** Sinks that stage each file and report it, as a `File`, once complete. */
export function stagingSinkFactory(transferId: string, onStaged: (entry: FileEntry, file: File) => void): SinkFactory {
  const dirPromise = stagingDir(transferId);
  const taken = new Set<string>();
  return async (entry: FileEntry): Promise<FileSink> => {
    const dir = await dirPromise;
    const name = await uniqueName(sanitizeFileName(entry.name), (n) => taken.has(n));
    taken.add(name);
    const type = entry.type || "application/octet-stream";

    if (dir) {
      const handle = await dir.getFileHandle(name, { create: true });
      const writable = await handle.createWritable();
      return {
        write: (data) => writable.write(data as Uint8Array<ArrayBuffer>),
        async close() {
          await writable.close();
          const file = await handle.getFile();
          // OPFS files have no type; give the share sheet the real one so it offers "Save Image".
          onStaged(entry, new File([file], name, { type, lastModified: entry.lastModified || Date.now() }));
        },
        async abort() {
          await writable.abort().catch(() => {});
          await dir.removeEntry(name).catch(() => {});
        },
      };
    }

    let parts: BlobPart[] = [];
    return {
      async write(data) {
        parts.push(data as Uint8Array<ArrayBuffer>);
      },
      async close() {
        onStaged(entry, new File(parts, name, { type, lastModified: entry.lastModified || Date.now() }));
        parts = [];
      },
      async abort() {
        parts = [];
      },
    };
  };
}

/** Can this browser hand these files to the system share sheet? */
export function canShareFiles(files: File[]): boolean {
  try {
    return files.length > 0 && typeof navigator.canShare === "function" && navigator.canShare({ files });
  } catch {
    return false;
  }
}

/** Open the share sheet (must be called from a tap). Resolves false if the user dismissed it. */
export async function shareFiles(files: File[]): Promise<boolean> {
  try {
    await navigator.share({ files });
    return true;
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") return false;
    throw err;
  }
}

/** Plain downloads, one per file (fallback when sharing isn't available). */
export function downloadFiles(files: File[]): void {
  for (const file of files) {
    const url = URL.createObjectURL(file);
    const a = document.createElement("a");
    a.href = url;
    a.download = file.name;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  }
}
