/**
 * Readable, sortable names for photos and videos picked from the iPhone's library,
 * whose own names (IMG_2296.HEIC, image.jpg, trim.6F3A….MOV) say nothing useful:
 *
 *   Photo_2026-11-18_14-32-05.heic
 *   Video_2026-11-18_14-32-05.mov
 *   Video_2026-11-18_14-32-05_2.mov   (same second)
 *
 * The time is the file's own timestamp as Safari reports it (falling back to now).
 */

const VIDEO_EXT = new Set(["mov", "mp4", "m4v", "hevc", "avi", "3gp"]);
const PHOTO_EXT = new Set(["heic", "heif", "jpg", "jpeg", "png", "gif", "webp", "dng", "tif", "tiff", "avif"]);
/** Times before this are bogus (unset clocks, epoch defaults). */
const PLAUSIBLE_AFTER = Date.UTC(2005, 0, 1);

export type MediaKind = "photo" | "video";

export function mediaKind(name: string, type: string): MediaKind | null {
  const ext = extensionOf(name);
  if (type.startsWith("video/") || VIDEO_EXT.has(ext)) return "video";
  if (type.startsWith("image/") || PHOTO_EXT.has(ext)) return "photo";
  return null;
}

function extensionOf(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
}

const MIME_EXT: Record<string, string> = {
  "image/heic": "heic",
  "image/heif": "heif",
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/gif": "gif",
  "image/webp": "webp",
  "video/quicktime": "mov",
  "video/mp4": "mp4",
};

const pad = (n: number) => String(n).padStart(2, "0");

/** Local time as 2026-11-18_14-32-05 (filesystem-safe on Windows). */
export function timestamp(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}-${pad(d.getMinutes())}-${pad(d.getSeconds())}`;
}

/**
 * New names for `files` (same order). Non-media files keep their names.
 * `now` is used when a file has no plausible timestamp.
 */
export function mediaNames(files: { name: string; type: string; lastModified: number }[], now = Date.now()): string[] {
  const used = new Map<string, number>();
  return files.map((file) => {
    const kind = mediaKind(file.name, file.type);
    if (!kind) return file.name;
    const ext = extensionOf(file.name) || MIME_EXT[file.type] || (kind === "video" ? "mov" : "jpg");
    const time = file.lastModified > PLAUSIBLE_AFTER ? file.lastModified : now;
    const base = `${kind === "video" ? "Video" : "Photo"}_${timestamp(time)}`;
    const n = (used.get(`${base}.${ext}`) ?? 0) + 1;
    used.set(`${base}.${ext}`, n);
    return n === 1 ? `${base}.${ext}` : `${base}_${n}.${ext}`;
  });
}

/** `files` with media renamed. Wrapping a File is free: no bytes are copied. */
export function withMediaNames(files: File[], now = Date.now()): File[] {
  const names = mediaNames(files, now);
  return files.map((file, i) =>
    names[i] === file.name ? file : new File([file], names[i]!, { type: file.type, lastModified: file.lastModified }),
  );
}
