/**
 * Remember the folder the user picked, across visits. Folder handles can't go
 * in localStorage, but they can be stored in IndexedDB. Chrome then only asks
 * to confirm access (one click) instead of showing the picker again.
 */
const DB = "qrsendr";
const STORE = "settings";
const KEY = "folder";

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function run<T>(mode: IDBTransactionMode, fn: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open();
  try {
    return await new Promise<T>((resolve, reject) => {
      const req = fn(db.transaction(STORE, mode).objectStore(STORE));
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  } finally {
    db.close();
  }
}

export async function loadRememberedFolder(): Promise<FileSystemDirectoryHandle | null> {
  try {
    const value = await run("readonly", (s) => s.get(KEY));
    return value instanceof FileSystemDirectoryHandle ? value : null;
  } catch {
    return null; // no IndexedDB (private mode) or no FileSystemDirectoryHandle support
  }
}

export async function rememberFolder(dir: FileSystemDirectoryHandle): Promise<void> {
  try {
    await run("readwrite", (s) => s.put(dir, KEY));
  } catch {
    /* best effort */
  }
}
