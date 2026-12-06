import { describe, expect, it } from "vitest";
import type { ManifestMessage } from "./messages.ts";
import { TransferReceiver } from "./receiver.ts";
import { TransferRouter } from "./router.ts";
import { TransferSender } from "./sender.ts";
import { FakeChannel, MemorySink, channelPair, memorySource, patternBytes, until } from "./testing.ts";

const CHUNK = 1024;
const opts = { chunkSize: CHUNK, readBlockSize: 4 * CHUNK, backpressure: { highWater: 8 * CHUNK, lowWater: 2 * CHUNK } };

/** One side of a link: a router that auto-accepts into memory sinks. */
class Side {
  readonly sinks = new Map<number, MemorySink>();
  autoAccept = true;
  readonly router = new TransferRouter((manifest: ManifestMessage) => {
    const receiver = new TransferReceiver(manifest, {
      createSink: async (file) => {
        const sink = new MemorySink();
        this.sinks.set(file.id, sink);
        return sink;
      },
      writeBatchSize: 3 * CHUNK,
    });
    this.router.setIncoming(receiver);
    if (this.autoAccept) receiver.accept();
  });

  send(transferId: string, ...data: Uint8Array[]): TransferSender {
    const sender = new TransferSender({ transferId, files: data.map((d, i) => memorySource(i, `f${i}`, d)), ...opts });
    this.router.setOutgoing(sender);
    return sender;
  }
}

function link(a: Side, b: Side) {
  let pair = channelPair();
  const wire = () => {
    pair.setReceivers((d) => a.router.handleMessage(d), (d) => b.router.handleMessage(d));
    a.router.attach(pair.a);
    b.router.attach(pair.b);
  };
  wire();
  return {
    reconnect() {
      pair.cut();
      a.router.detach();
      b.router.detach();
      pair = channelPair();
      wire();
    },
  };
}

describe("TransferRouter", () => {
  it("carries transfers in both directions at the same time", async () => {
    const pc = new Side();
    const phone = new Side();
    link(pc, phone);
    const up = patternBytes(CHUNK * 40 + 7, 1);
    const down = patternBytes(CHUNK * 33 + 1, 2);
    const fromPhone = phone.send("up", up);
    const fromPc = pc.send("down", down);
    await until(() => fromPhone.state === "complete" && fromPc.state === "complete");
    expect(pc.sinks.get(0)!.bytes()).toEqual(up);
    expect(phone.sinks.get(0)!.bytes()).toEqual(down);
    expect(pc.router.incoming?.state).toBe("complete");
    expect(phone.router.incoming?.state).toBe("complete");
  });

  it("resumes both directions after the link drops", async () => {
    const pc = new Side();
    const phone = new Side();
    const l = link(pc, phone);
    const up = patternBytes(CHUNK * 120, 3);
    const down = patternBytes(CHUNK * 90, 4);
    const fromPhone = phone.send("up", up);
    const fromPc = pc.send("down", down);
    await until(() => (pc.router.incoming?.receivedBytes ?? 0) > CHUNK * 20 && (phone.router.incoming?.receivedBytes ?? 0) > CHUNK * 20);
    l.reconnect();
    await until(() => fromPhone.state === "complete" && fromPc.state === "complete", 5000);
    expect(pc.sinks.get(0)!.bytes()).toEqual(up);
    expect(phone.sinks.get(0)!.bytes()).toEqual(down);
  });

  it("declining one direction doesn't disturb the other", async () => {
    const pc = new Side();
    const phone = new Side();
    phone.autoAccept = false;
    link(pc, phone);
    const fromPc = pc.send("down", patternBytes(5000));
    const fromPhone = phone.send("up", patternBytes(CHUNK * 20));
    await until(() => phone.router.incoming !== null);
    phone.router.incoming!.reject("No thanks");
    await until(() => fromPc.state === "rejected" && fromPhone.state === "complete");
    expect(fromPc.detail).toBe("No thanks");
  });

  it("tells a second sender the receiver is busy", () => {
    const pc = new Side();
    pc.autoAccept = false;
    const channel = new FakeChannel();
    pc.router.attach(channel);
    const manifest = (transferId: string) =>
      JSON.stringify({ type: "manifest", transferId, chunkSize: CHUNK, files: [{ id: 0, name: "a", size: 1, type: "", lastModified: 0 }] });
    pc.router.handleMessage(manifest("first"));
    pc.router.handleMessage(manifest("second"));
    expect(pc.router.incoming?.transferId).toBe("first");
    expect(JSON.parse(channel.sent.at(-1) as string)).toMatchObject({ type: "reject", transferId: "second", reason: "Busy with another transfer" });
    // The same offer repeated (after a reconnect) is not "busy", just ignored.
    const before = channel.sent.length;
    pc.router.handleMessage(manifest("first"));
    expect(channel.sent.length).toBe(before);
  });

  it("ignores chunks and control messages for unknown transfers", () => {
    const pc = new Side();
    pc.router.attach(new FakeChannel());
    expect(() => pc.router.handleMessage(new ArrayBuffer(12))).not.toThrow();
    expect(() => pc.router.handleMessage(JSON.stringify({ type: "done", transferId: "nope" }))).not.toThrow();
  });

  it("answers a late resume for a transfer it cancelled and cleared with the real reason", () => {
    const phone = new Side();
    const channel = new FakeChannel();
    phone.router.attach(channel);
    const sender = phone.send("t1", patternBytes(10 * CHUNK));
    sender.cancel("Cancelled on the phone");
    phone.router.setOutgoing(null); // cleared from the screen
    phone.router.handleMessage(JSON.stringify({ type: "resume", transferId: "t1", files: [{ id: 0, nextChunk: 3 }] }));
    const last = JSON.parse(channel.sent.at(-1) as string);
    expect(last).toEqual({ type: "reject", transferId: "t1", reason: "Cancelled on the phone" });
    // A transfer it never had still gets the generic answer.
    phone.router.handleMessage(JSON.stringify({ type: "resume", transferId: "zz", files: [] }));
    expect(JSON.parse(channel.sent.at(-1) as string).reason).toBe("The other device no longer has this transfer");
  });
});
