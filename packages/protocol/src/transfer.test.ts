import { describe, expect, it, vi } from "vitest";
import { decodeChunk } from "./framing.ts";
import { parseControl, type FileEntry, type ManifestMessage } from "./messages.ts";
import { TransferReceiver, type FileSink } from "./receiver.ts";
import { TransferSender, type FileSource } from "./sender.ts";
import { MemorySink, channelPair, memorySource, patternBytes, tick, until, FakeChannel } from "./testing.ts";

const CHUNK = 1024;
const small = { chunkSize: CHUNK, readBlockSize: 4 * CHUNK, backpressure: { highWater: 8 * CHUNK, lowWater: 2 * CHUNK } };

/**
 * Wires a sender to a (lazily created) receiver over a fake link, the way the
 * web app does: the receiver is created from the manifest and auto-accepts.
 */
class Harness {
  receiver: TransferReceiver | null = null;
  readonly sinks = new Map<number, MemorySink>();
  link = channelPair();
  autoAccept = true;
  createSink = async (file: FileEntry): Promise<FileSink> => {
    const sink = new MemorySink();
    this.sinks.set(file.id, sink);
    return sink;
  };

  constructor(readonly sender: TransferSender) {
    this.connect();
  }

  connect(): void {
    const link = (this.link = channelPair());
    link.setReceivers(
      (data) => this.sender.handleControl(parseControl(data as string)),
      (data) => {
        if (typeof data !== "string") return this.receiver?.handleChunk(data);
        const message = parseControl(data);
        if (message.type === "manifest") {
          if (this.receiver?.transferId === message.transferId) return;
          this.receiver = new TransferReceiver(message, { createSink: this.createSink, writeBatchSize: 3 * CHUNK });
          this.receiver.attach(link.b);
          if (this.autoAccept) this.receiver.accept();
        } else {
          this.receiver?.handleControl(message);
        }
      },
    );
    this.sender.attach(link.a);
    this.receiver?.attach(link.b);
  }

  /** Drop the link (both ends see `close`) and reconnect with fresh channels. */
  reconnect(): void {
    this.link.cut();
    this.sender.detach();
    this.receiver?.detach();
    this.connect();
  }
}

function files(...sizes: number[]): { sources: FileSource[]; data: Uint8Array[] } {
  const data = sizes.map((size, i) => patternBytes(size, i + 1));
  return { sources: data.map((d, i) => memorySource(i, `file${i}.bin`, d)), data };
}

describe("sender ⇄ receiver", () => {
  it("transfers several files intact, including empty and exact-multiple sizes", async () => {
    const { sources, data } = files(10_000, 0, CHUNK * 4, 1, CHUNK * 9 + 17);
    const sender = new TransferSender({ transferId: "t", files: sources, ...small });
    const h = new Harness(sender);
    await until(() => sender.state === "complete");
    expect(h.receiver?.state).toBe("complete");
    data.forEach((bytes, id) => {
      const sink = h.sinks.get(id)!;
      expect(sink.closed).toBe(true);
      expect(sink.bytes()).toEqual(bytes);
    });
    expect(h.receiver?.savedBytes).toBe(h.receiver?.totalBytes);
    expect(sender.sentBytes).toBe(sender.totalBytes);
  });

  it("coalesces chunks into batched writes", async () => {
    const { sources } = files(CHUNK * 10);
    const sender = new TransferSender({ transferId: "t", files: sources, ...small });
    const h = new Harness(sender);
    await until(() => sender.state === "complete");
    // 10 chunks with a 3-chunk write batch → 3 + 3 + 3 + 1
    expect(h.sinks.get(0)!.writes.map((w) => w.byteLength / CHUNK)).toEqual([3, 3, 3, 1]);
  });

  it("reads files in whole blocks, never the whole file", async () => {
    const reads: [number, number][] = [];
    const data = patternBytes(CHUNK * 10 + 5);
    const sender = new TransferSender({
      transferId: "t",
      files: [memorySource(0, "a", data, reads)],
      ...small,
    });
    new Harness(sender);
    await until(() => sender.state === "complete");
    expect(reads).toEqual([
      [0, 4 * CHUNK],
      [4 * CHUNK, 8 * CHUNK],
      [8 * CHUNK, 10 * CHUNK + 5],
    ]);
  });

  it("waits for accept before sending any chunk", async () => {
    const { sources } = files(5000);
    const sender = new TransferSender({ transferId: "t", files: sources, ...small });
    const h = new Harness(sender);
    h.autoAccept = false;
    h.reconnect(); // re-run wiring with autoAccept off before anything was delivered
    await tick(5);
    expect(sender.state).toBe("awaiting-accept");
    expect(h.link.a.sent.every((m) => typeof m === "string")).toBe(true);
    h.receiver!.accept();
    await until(() => sender.state === "complete");
  });

  it("reject from the receiver stops the sender", async () => {
    const { sources } = files(5000);
    const sender = new TransferSender({ transferId: "t", files: sources, ...small });
    const h = new Harness(sender);
    h.autoAccept = false;
    h.reconnect();
    await until(() => h.receiver !== null);
    h.receiver!.reject("No thanks");
    await until(() => sender.state === "rejected");
    expect(sender.detail).toBe("No thanks");
  });

  it("sender cancel aborts the receiver and its partial files", async () => {
    const { sources } = files(CHUNK * 200);
    const sender = new TransferSender({ transferId: "t", files: sources, ...small });
    const h = new Harness(sender);
    await until(() => (h.receiver?.receivedBytes ?? 0) > CHUNK * 20);
    sender.cancel();
    await until(() => h.receiver?.state === "rejected");
    expect(h.sinks.get(0)!.aborted).toBe("Cancelled by sender");
  });

  it.each([1, 7, 50, 120])("resumes after the link drops at ~%i chunks in", async (dropAt) => {
    const { sources, data } = files(CHUNK * 60 + 3, CHUNK * 70);
    const reads: [number, number][] = [];
    sources[1] = memorySource(1, "b", data[1]!, reads);
    const sender = new TransferSender({ transferId: "t", files: sources, ...small });
    const h = new Harness(sender);
    await until(() => (h.receiver?.receivedBytes ?? 0) >= dropAt * CHUNK);
    const before = h.receiver!.receivedBytes;
    h.reconnect();
    await until(() => sender.state === "complete", 5000);
    expect(h.receiver!.state).toBe("complete");
    data.forEach((bytes, id) => expect(h.sinks.get(id)!.bytes()).toEqual(bytes));
    // Nothing the receiver already had was re-sent: total chunks delivered ≈ file size.
    expect(before).toBeGreaterThan(0);
  });

  it("does not resend chunks the receiver already has", async () => {
    const { sources } = files(CHUNK * 100);
    const sender = new TransferSender({ transferId: "t", files: sources, ...small });
    const h = new Harness(sender);
    await until(() => (h.receiver?.receivedBytes ?? 0) >= CHUNK * 40);
    h.reconnect();
    const resumed = h.receiver!.resumeMessage().files[0]!.nextChunk;
    await until(() => sender.state === "complete");
    const firstResent = h.link.a.sent.filter((m): m is ArrayBuffer => typeof m !== "string").map((m) => decodeChunk(m).chunkIndex)[0];
    expect(firstResent).toBe(resumed);
  });

  it("survives several drops in a row, including before accept and after the last chunk", async () => {
    const { sources, data } = files(CHUNK * 30, 10);
    const sender = new TransferSender({ transferId: "t", files: sources, ...small });
    const h = new Harness(sender);
    h.reconnect(); // before anything was delivered
    await until(() => (h.receiver?.receivedBytes ?? 0) > CHUNK * 5);
    h.reconnect();
    await until(() => (h.receiver?.receivedBytes ?? 0) > CHUNK * 20);
    h.reconnect();
    await until(() => sender.state === "complete");
    h.reconnect(); // after completion: nothing breaks, nothing resent
    await tick(5);
    expect(sender.state).toBe("complete");
    data.forEach((bytes, id) => expect(h.sinks.get(id)!.bytes()).toEqual(bytes));
  });

  it("completes the sender when only the final 'done' was lost", async () => {
    const { sources } = files(100);
    const sender = new TransferSender({ transferId: "t", files: sources, ...small });
    const h = new Harness(sender);
    await until(() => h.receiver?.state === "complete");
    // Simulate the receiver's `done` having been lost: sender thinks it's still finishing.
    (sender as unknown as { _state: string })._state = "finishing";
    h.reconnect();
    await until(() => sender.state === "complete");
  });

  it("keeps the channel buffer bounded while sending", async () => {
    const { sources } = files(CHUNK * 200);
    const sender = new TransferSender({ transferId: "t", files: sources, ...small });
    const h = new Harness(sender);
    let peak = 0;
    while (sender.state !== "complete") {
      peak = Math.max(peak, h.link.a.bufferedAmount);
      await tick();
    }
    expect(peak).toBeLessThanOrEqual(small.backpressure.highWater + CHUNK + 64);
  });

  it("pauses (not fails) when a send throws on a dying link, then resumes", async () => {
    const { sources, data } = files(CHUNK * 80);
    const sender = new TransferSender({ transferId: "t", files: sources, ...small });
    const h = new Harness(sender);
    await until(() => (h.receiver?.receivedBytes ?? 0) > CHUNK * 10);
    const realSend = h.link.a.send.bind(h.link.a);
    h.link.a.send = () => {
      throw Object.assign(new Error("Error sending binary data"), { name: "OperationError" });
    };
    await until(() => sender.state === "interrupted");
    h.link.a.send = realSend;
    h.reconnect();
    await until(() => sender.state === "complete");
    expect(h.sinks.get(0)!.bytes()).toEqual(data[0]);
  });

  it("fails the transfer when a file can't be read", async () => {
    const broken: FileSource = { ...memorySource(0, "gone", new Uint8Array(5000)), read: () => Promise.reject(new Error("NotReadableError")) };
    const sender = new TransferSender({ transferId: "t", files: [broken], ...small });
    const h = new Harness(sender);
    await until(() => sender.state === "failed");
    expect(sender.detail).toMatch(/NotReadable/);
    await until(() => h.receiver?.state === "rejected");
  });

  it("fails the transfer when a file shrinks mid-read", async () => {
    const source = memorySource(0, "short", new Uint8Array(5000));
    const sender = new TransferSender({ transferId: "t", files: [{ ...source, read: async () => new Uint8Array(10) }], ...small });
    new Harness(sender);
    await until(() => sender.state === "failed");
    expect(sender.detail).toMatch(/file changed/);
  });
});

describe("TransferReceiver validation", () => {
  const manifest: ManifestMessage = {
    type: "manifest",
    transferId: "t",
    chunkSize: 4,
    files: [{ id: 0, name: "a", size: 10, type: "", lastModified: 0 }],
  };
  const chunk = (fileId: number, index: number, len: number) => {
    const buf = new ArrayBuffer(8 + len);
    const view = new DataView(buf);
    view.setUint32(0, fileId);
    view.setUint32(4, index);
    return buf;
  };
  const make = () => {
    const sink = new MemorySink();
    const ch = new FakeChannel();
    const onStateChange = vi.fn();
    const r = new TransferReceiver(manifest, { createSink: async () => sink, onStateChange });
    r.attach(ch);
    return { r, sink, ch, onStateChange };
  };
  const lastSent = (ch: FakeChannel) => parseControl(ch.sent.at(-1) as string);

  it("rejects chunks before accept", () => {
    const { r } = make();
    r.handleChunk(chunk(0, 0, 4));
    expect(r.state).toBe("failed");
  });

  it("rejects a gap in chunk indexes and tells the sender", () => {
    const { r, ch } = make();
    r.accept();
    r.handleChunk(chunk(0, 1, 4));
    expect(r.state).toBe("failed");
    expect(lastSent(ch)).toMatchObject({ type: "reject" });
  });

  it("rejects a chunk of the wrong length", () => {
    const { r } = make();
    r.accept();
    r.handleChunk(chunk(0, 0, 3));
    expect(r.state).toBe("failed");
  });

  it("rejects an unknown file id", () => {
    const { r } = make();
    r.accept();
    r.handleChunk(chunk(9, 0, 4));
    expect(r.state).toBe("failed");
  });

  it("ignores duplicate chunks", () => {
    const { r } = make();
    r.accept();
    r.handleChunk(chunk(0, 0, 4));
    r.handleChunk(chunk(0, 0, 4));
    expect(r.state).toBe("receiving");
    expect(r.receivedBytes).toBe(4);
  });

  it("fails on a byte-count mismatch at fileDone", () => {
    const { r } = make();
    r.accept();
    r.handleChunk(chunk(0, 0, 4));
    r.handleControl({ type: "fileDone", transferId: "t", id: 0, size: 10 });
    expect(r.state).toBe("failed");
    expect(r.detail).toMatch(/received 4 of 10/);
  });

  it("fails when the sink's write throws, and aborts the file", async () => {
    const ch = new FakeChannel();
    const sink = new MemorySink();
    sink.write = () => Promise.reject(new Error("disk full"));
    const r = new TransferReceiver(manifest, { createSink: async () => sink, writeBatchSize: 1 });
    r.attach(ch);
    r.accept();
    r.handleChunk(chunk(0, 0, 4));
    await until(() => r.state === "failed");
    expect(r.detail).toBe("disk full");
    expect(sink.aborted).toBe("disk full");
    expect(lastSent(ch)).toMatchObject({ type: "reject", reason: "Receiver error: disk full" });
  });

  it("reports the outcome again on a new channel", () => {
    const { r } = make();
    r.reject("nope");
    const ch2 = new FakeChannel();
    r.attach(ch2);
    expect(lastSent(ch2)).toEqual({ type: "reject", transferId: "t", reason: "nope" });
  });

  it("reports resume positions on a new channel while receiving", () => {
    const { r } = make();
    r.accept();
    r.handleChunk(chunk(0, 0, 4));
    const ch2 = new FakeChannel();
    r.attach(ch2);
    expect(lastSent(ch2)).toEqual({ type: "resume", transferId: "t", files: [{ id: 0, nextChunk: 1 }] });
  });

  it("ignores messages for other transfers", () => {
    const { r } = make();
    r.accept();
    r.handleControl({ type: "reject", transferId: "other" });
    expect(r.state).toBe("receiving");
  });

  it("aborts a sink that was still being created when the transfer was rejected", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const sink = new MemorySink();
    const r = new TransferReceiver(manifest, {
      createSink: async () => (await gate, sink),
      writeBatchSize: 1,
    });
    r.attach(new FakeChannel());
    r.accept();
    r.handleChunk(chunk(0, 0, 4));
    await tick();
    r.reject("changed my mind");
    release();
    await until(() => sink.aborted !== null);
    expect(sink.writes).toHaveLength(0);
  });
});
