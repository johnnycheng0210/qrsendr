import { describe, expect, it } from "vitest";
import { ProtocolError } from "./errors.ts";
import { encodeControl, parseControl, type ControlMessage } from "./messages.ts";

const manifest: ControlMessage = {
  type: "manifest",
  transferId: "t1",
  chunkSize: 65536,
  files: [
    { id: 0, name: "IMG_0001.HEIC", size: 2_345_678, type: "image/heic", lastModified: 1_700_000_000_000 },
    { id: 1, name: "empty.txt", size: 0, type: "", lastModified: 0 },
  ],
};

describe("control messages", () => {
  it.each<ControlMessage>([
    manifest,
    { type: "accept", transferId: "t1" },
    { type: "reject", transferId: "t1" },
    { type: "reject", transferId: "t1", reason: "Declined" },
    { type: "fileDone", transferId: "t1", id: 3, size: 1024 },
    { type: "resume", transferId: "t1", files: [{ id: 0, nextChunk: 17 }] },
    { type: "done", transferId: "t1" },
  ])("round-trips $type", (message) => {
    expect(parseControl(encodeControl(message))).toEqual(message);
  });

  it("drops unknown fields", () => {
    const parsed = parseControl(JSON.stringify({ type: "accept", transferId: "t", extra: { evil: true } }));
    expect(parsed).toEqual({ type: "accept", transferId: "t" });
  });

  it.each([
    ["not JSON", "{"],
    ["an array", "[]"],
    ["unknown type", JSON.stringify({ type: "nope", transferId: "t" })],
    ["missing transferId", JSON.stringify({ type: "accept" })],
    ["empty transferId", JSON.stringify({ type: "accept", transferId: "" })],
    ["empty file list", JSON.stringify({ ...manifest, files: [] })],
    ["zero chunk size", JSON.stringify({ ...manifest, chunkSize: 0 })],
    ["negative size", JSON.stringify({ ...manifest, files: [{ ...manifest.files[0], size: -1 }] })],
    ["fractional size", JSON.stringify({ ...manifest, files: [{ ...manifest.files[0], size: 1.5 }] })],
    ["empty name", JSON.stringify({ ...manifest, files: [{ ...manifest.files[0], name: "" }] })],
    ["duplicate ids", JSON.stringify({ ...manifest, files: [manifest.files[0], manifest.files[0]] })],
    ["id beyond u32", JSON.stringify({ type: "fileDone", transferId: "t", id: 2 ** 32, size: 1 })],
    ["bad resume entry", JSON.stringify({ type: "resume", transferId: "t", files: [{ id: 0 }] })],
  ])("rejects %s", (_label, text) => {
    expect(() => parseControl(text)).toThrow(ProtocolError);
  });

  it("rejects files that would need more than 2^32 chunks", () => {
    const huge = { ...manifest, chunkSize: 1, files: [{ ...manifest.files[0], size: 2 ** 33 }] };
    expect(() => parseControl(JSON.stringify(huge))).toThrow(/too large/);
  });
});
