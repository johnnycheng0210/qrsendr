import { MAX_FILE_NAME_LENGTH, MAX_FILES_PER_TRANSFER, MAX_U32 } from "./constants.ts";
import { ProtocolError } from "./errors.ts";

/** One file announced in a manifest. */
export interface FileEntry {
  /** u32 id used in chunk headers; unique within a transfer. */
  id: number;
  name: string;
  /** Size in bytes. */
  size: number;
  /** MIME type as reported by the sending browser; may be empty. */
  type: string;
  /** Milliseconds since the epoch. */
  lastModified: number;
}

/** Sender → receiver: the files it wants to send. */
export interface ManifestMessage {
  type: "manifest";
  transferId: string;
  /** Payload bytes per chunk (the final chunk of a file may be shorter). */
  chunkSize: number;
  files: FileEntry[];
}

/** Receiver → sender: go ahead. */
export interface AcceptMessage {
  type: "accept";
  transferId: string;
}

/** Receiver → sender: declined, or failed while saving. */
export interface RejectMessage {
  type: "reject";
  transferId: string;
  reason?: string;
}

/** Sender → receiver: every chunk of file `id` has been sent. */
export interface FileDoneMessage {
  type: "fileDone";
  transferId: string;
  id: number;
  /** Total bytes the sender sent for this file; the receiver checks it. */
  size: number;
}

export interface ResumePosition {
  id: number;
  /** Index of the first chunk the receiver does NOT have yet. */
  nextChunk: number;
}

/**
 * Receiver → sender, after a reconnect: where to continue. Also implies
 * acceptance, in case the original `accept` was lost with the old channel.
 */
export interface ResumeMessage {
  type: "resume";
  transferId: string;
  files: ResumePosition[];
}

/**
 * Sender → receiver: all files sent. Receiver → sender: all files saved,
 * which completes the transfer on both sides.
 */
export interface DoneMessage {
  type: "done";
  transferId: string;
}

export type ControlMessage =
  | ManifestMessage
  | AcceptMessage
  | RejectMessage
  | FileDoneMessage
  | ResumeMessage
  | DoneMessage;

export type ControlType = ControlMessage["type"];

export function encodeControl(message: ControlMessage): string {
  return JSON.stringify(message);
}

// ---- validation -----------------------------------------------------------

type Json = Record<string, unknown>;

function isObject(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function str(obj: Json, key: string, { max = 256, allowEmpty = false } = {}): string {
  const value = obj[key];
  if (typeof value !== "string" || value.length > max || (!allowEmpty && value.length === 0)) {
    throw new ProtocolError(`invalid ${key}`);
  }
  return value;
}

function u32(obj: Json, key: string): number {
  const value = obj[key];
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > MAX_U32) {
    throw new ProtocolError(`invalid ${key}`);
  }
  return value;
}

function nonNegativeInt(obj: Json, key: string): number {
  const value = obj[key];
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new ProtocolError(`invalid ${key}`);
  }
  return value;
}

function parseFileEntry(value: unknown): FileEntry {
  if (!isObject(value)) throw new ProtocolError("invalid file entry");
  return {
    id: u32(value, "id"),
    name: str(value, "name", { max: MAX_FILE_NAME_LENGTH }),
    size: nonNegativeInt(value, "size"),
    type: str(value, "type", { max: 255, allowEmpty: true }),
    lastModified: nonNegativeInt(value, "lastModified"),
  };
}

function parseManifest(obj: Json): ManifestMessage {
  const files = obj.files;
  if (!Array.isArray(files) || files.length === 0 || files.length > MAX_FILES_PER_TRANSFER) {
    throw new ProtocolError("invalid files");
  }
  const entries = files.map(parseFileEntry);
  if (new Set(entries.map((f) => f.id)).size !== entries.length) {
    throw new ProtocolError("duplicate file id");
  }
  const chunkSize = u32(obj, "chunkSize");
  if (chunkSize === 0) throw new ProtocolError("invalid chunkSize");
  for (const file of entries) {
    if (Math.ceil(file.size / chunkSize) > MAX_U32) throw new ProtocolError("file too large");
  }
  return { type: "manifest", transferId: str(obj, "transferId"), chunkSize, files: entries };
}

function parseResume(obj: Json): ResumeMessage {
  const files = obj.files;
  if (!Array.isArray(files) || files.length > MAX_FILES_PER_TRANSFER) {
    throw new ProtocolError("invalid files");
  }
  return {
    type: "resume",
    transferId: str(obj, "transferId"),
    files: files.map((value) => {
      if (!isObject(value)) throw new ProtocolError("invalid resume position");
      return { id: u32(value, "id"), nextChunk: u32(value, "nextChunk") };
    }),
  };
}

/** Parse and validate a JSON control message. Throws `ProtocolError` on anything malformed. */
export function parseControl(text: string): ControlMessage {
  let obj: unknown;
  try {
    obj = JSON.parse(text);
  } catch {
    throw new ProtocolError("control message is not JSON");
  }
  if (!isObject(obj)) throw new ProtocolError("control message is not an object");
  switch (obj.type) {
    case "manifest":
      return parseManifest(obj);
    case "accept":
      return { type: "accept", transferId: str(obj, "transferId") };
    case "reject": {
      const message: RejectMessage = { type: "reject", transferId: str(obj, "transferId") };
      if (obj.reason !== undefined) message.reason = str(obj, "reason", { max: 1000, allowEmpty: true });
      return message;
    }
    case "fileDone":
      return {
        type: "fileDone",
        transferId: str(obj, "transferId"),
        id: u32(obj, "id"),
        size: nonNegativeInt(obj, "size"),
      };
    case "resume":
      return parseResume(obj);
    case "done":
      return { type: "done", transferId: str(obj, "transferId") };
    default:
      throw new ProtocolError(`unknown control message type: ${String(obj.type)}`);
  }
}
