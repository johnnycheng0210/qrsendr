/**
 * Save into a folder the user picked, via the File System Access API
 * (Chrome and Edge on desktop). Bytes stream straight to disk.
 */
import type { FileEntry, FileSink, SinkFactory } from "@qrsendr/protocol";
import { sanitizeFileName, uniqueName } from "./names.ts";

declare global {
  interface Window {
    showDirectoryPicker?: (options?: { id?: string; mode?: "read" | "readwrite"; startIn?: string }) => Promise<FileSystemDirectoryHandle>;
  }
  interface FileSystemHandle {
    queryPermission?(descriptor: { mode: "read" | "readwrite" }): Promise<PermissionState>;
    requestPermission?(descriptor: { mode: "read" | "readwrite" }): Promise<PermissionState>;
  }
}

export function canPickFolder(): boolean {
  return typeof window.showDirectoryPicker === "function" && window.isSecureContext;
}

/** Ask the user for a folder. Resolves `null` if they cancel. */
export async function pickFolder(): Promise<FileSystemDirectoryHandle | null> {
  try {
    return await window.showDirectoryPicker!({ id: "qrsendr", mode: "readwrite", startIn: "pictures" });
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") return null;
    throw err;
  }
}

/** Make sure we may still write to a folder picked earlier (asks again if needed). */
export async function ensureWritable(dir: FileSystemDirectoryHandle): Promise<boolean> {
  const mode = { mode: "readwrite" } as const;
  if (!dir.queryPermission) return true;
  if ((await dir.queryPermission(mode)) === "granted") return true;
  return (await dir.requestPermission?.(mode)) === "granted";
}

/**
 * Is `name` taken by something worth keeping? An existing *empty* file isn't: it's
 * typically what an interrupted earlier attempt left behind (the browser creates the
 * file as soon as writing starts), so the retry reuses that name instead of saving
 * "photo (1).jpg" next to an empty "photo.jpg".
 */
async function exists(dir: FileSystemDirectoryHandle, name: string): Promise<boolean> {
  try {
    const handle = await dir.getFileHandle(name);
    return (await handle.getFile()).size > 0;
  } catch (err) {
    if (err instanceof DOMException && err.name === "NotFoundError") return false;
    if (err instanceof DOMException && err.name === "TypeMismatchError") return true; // a folder of that name
    throw err;
  }
}

export function folderSinkFactory(dir: FileSystemDirectoryHandle, onSavedName?: (entry: FileEntry, name: string) => void): SinkFactory {
  // Names handed out in this session, in case two files race for the same name.
  const claimed = new Set<string>();
  return async (entry: FileEntry): Promise<FileSink> => {
    const name = await uniqueName(sanitizeFileName(entry.name), async (n) => claimed.has(n.toLowerCase()) || exists(dir, n));
    claimed.add(name.toLowerCase());
    const handle = await dir.getFileHandle(name, { create: true });
    // Writes land in a swap file and appear atomically on close().
    const writable = await handle.createWritable({ keepExistingData: false });
    onSavedName?.(entry, name);
    return {
      write: (data) => writable.write(data as Uint8Array<ArrayBuffer>),
      close: () => writable.close(),
      async abort() {
        try {
          await writable.abort();
        } catch {
          /* already closed */
        }
        try {
          await dir.removeEntry(name);
        } catch {
          /* best effort */
        }
      },
    };
  };
}
