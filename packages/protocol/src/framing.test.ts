import { describe, expect, it } from "vitest";
import { CHUNK_HEADER_BYTES } from "./constants.ts";
import { ProtocolError } from "./errors.ts";
import { chunkCount, chunkLength, decodeChunk, encodeChunk } from "./framing.ts";

describe("encodeChunk / decodeChunk", () => {
  it("round-trips ids and payload", () => {
    const payload = new Uint8Array([1, 2, 3, 250]);
    const buf = encodeChunk(7, 123456, payload);
    expect(buf.byteLength).toBe(CHUNK_HEADER_BYTES + 4);
    const decoded = decodeChunk(buf);
    expect(decoded.fileId).toBe(7);
    expect(decoded.chunkIndex).toBe(123456);
    expect([...decoded.payload]).toEqual([1, 2, 3, 250]);
  });

  it("writes a big-endian [fileId u32][chunkIndex u32] header", () => {
    const buf = new Uint8Array(encodeChunk(0x01020304, 0xa0b0c0d0, new Uint8Array()));
    expect([...buf]).toEqual([1, 2, 3, 4, 0xa0, 0xb0, 0xc0, 0xd0]);
  });

  it("accepts the u32 extremes", () => {
    const decoded = decodeChunk(encodeChunk(0xffffffff, 0, new Uint8Array(1)));
    expect(decoded.fileId).toBe(0xffffffff);
    expect(decoded.chunkIndex).toBe(0);
  });

  it("encodes from a subarray view without leaking neighbouring bytes", () => {
    const backing = new Uint8Array([9, 9, 1, 2, 9]);
    const decoded = decodeChunk(encodeChunk(1, 1, backing.subarray(2, 4)));
    expect([...decoded.payload]).toEqual([1, 2]);
  });

  it("decodes the payload as a zero-copy view", () => {
    const buf = encodeChunk(1, 2, new Uint8Array(16));
    expect(decodeChunk(buf).payload.buffer).toBe(buf);
  });

  it.each([-1, 2 ** 32, 1.5, Number.NaN])("rejects out-of-range id %s", (bad) => {
    expect(() => encodeChunk(bad, 0, new Uint8Array())).toThrow(ProtocolError);
    expect(() => encodeChunk(0, bad, new Uint8Array())).toThrow(ProtocolError);
  });

  it("rejects frames shorter than the header", () => {
    expect(() => decodeChunk(new ArrayBuffer(7))).toThrow(ProtocolError);
  });
});

describe("chunk arithmetic", () => {
  it("counts chunks", () => {
    expect(chunkCount(0, 64)).toBe(0);
    expect(chunkCount(1, 64)).toBe(1);
    expect(chunkCount(64, 64)).toBe(1);
    expect(chunkCount(65, 64)).toBe(2);
  });

  it("sizes the final short chunk", () => {
    expect(chunkLength(100, 64, 0)).toBe(64);
    expect(chunkLength(100, 64, 1)).toBe(36);
    expect(chunkLength(100, 64, 2)).toBe(0);
    expect(chunkLength(128, 64, 1)).toBe(64);
  });
});
