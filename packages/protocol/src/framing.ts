import { CHUNK_HEADER_BYTES, MAX_U32 } from "./constants.ts";
import { ProtocolError } from "./errors.ts";

export interface DecodedChunk {
  fileId: number;
  chunkIndex: number;
  /** A view into the original buffer; no copy is made. */
  payload: Uint8Array;
}

function assertU32(value: number, what: string): void {
  if (!Number.isInteger(value) || value < 0 || value > MAX_U32) {
    throw new ProtocolError(`${what} must be a u32, got ${value}`);
  }
}

/**
 * Frame one chunk as `[fileId u32 BE][chunkIndex u32 BE][payload]`.
 * Returns a freshly allocated ArrayBuffer of exactly the framed size.
 */
export function encodeChunk(fileId: number, chunkIndex: number, payload: Uint8Array): ArrayBuffer {
  assertU32(fileId, "fileId");
  assertU32(chunkIndex, "chunkIndex");
  const buffer = new ArrayBuffer(CHUNK_HEADER_BYTES + payload.byteLength);
  const view = new DataView(buffer);
  view.setUint32(0, fileId);
  view.setUint32(4, chunkIndex);
  new Uint8Array(buffer, CHUNK_HEADER_BYTES).set(payload);
  return buffer;
}

/** Parse a framed chunk. The returned payload is a zero-copy view. */
export function decodeChunk(buffer: ArrayBuffer): DecodedChunk {
  if (buffer.byteLength < CHUNK_HEADER_BYTES) {
    throw new ProtocolError(`chunk too short: ${buffer.byteLength} bytes`);
  }
  const view = new DataView(buffer);
  return {
    fileId: view.getUint32(0),
    chunkIndex: view.getUint32(4),
    payload: new Uint8Array(buffer, CHUNK_HEADER_BYTES),
  };
}

/** Number of chunks a file of `size` bytes is split into. Empty files have zero chunks. */
export function chunkCount(size: number, chunkSize: number): number {
  return Math.ceil(size / chunkSize);
}

/** Byte length of chunk `index` of a file of `size` bytes. */
export function chunkLength(size: number, chunkSize: number, index: number): number {
  return Math.max(0, Math.min(chunkSize, size - index * chunkSize));
}
