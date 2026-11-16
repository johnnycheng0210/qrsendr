/** File-name hygiene for saving on Windows (the strictest target). */

const RESERVED = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/i;
// Control characters and the characters Windows forbids in file names.
// eslint-disable-next-line no-control-regex
const ILLEGAL = /[\u0000-\u001f\u007f<>:"/\\|?*]/g;
const MAX_LENGTH = 200;

export function splitExtension(name: string): [base: string, ext: string] {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
}

/** Make a sender-supplied name safe to create in a folder. Never returns "". */
export function sanitizeFileName(raw: string): string {
  // Keep only the last path segment, in case a name smuggles in a path.
  let name = raw.split(/[/\\]/).pop() ?? "";
  name = name.normalize("NFC").replace(ILLEGAL, "_").trim();
  name = name.replace(/[. ]+$/, ""); // Windows strips trailing dots and spaces
  let [base, ext] = splitExtension(name);
  if (RESERVED.test(base)) base = `_${base}`;
  if (ext.length > 20) [base, ext] = [base + ext, ""];
  if (base.length + ext.length > MAX_LENGTH) base = base.slice(0, MAX_LENGTH - ext.length);
  name = base + ext;
  return name.replace(/^\.+/, "") || "file";
}

/** `name`, or `name (1)`, `name (2)`, … — the first one `isTaken` rejects. */
export async function uniqueName(name: string, isTaken: (candidate: string) => boolean | Promise<boolean>): Promise<string> {
  const [base, ext] = splitExtension(name);
  for (let i = 0; i < 10_000; i++) {
    const candidate = i === 0 ? name : `${base} (${i})${ext}`;
    if (!(await isTaken(candidate))) return candidate;
  }
  throw new Error(`no free name for ${name}`);
}
