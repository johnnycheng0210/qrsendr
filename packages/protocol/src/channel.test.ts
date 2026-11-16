import { describe, expect, it } from "vitest";
import { BackpressuredChannel, trySend } from "./channel.ts";
import { ChannelClosedError } from "./errors.ts";
import { FakeChannel, tick } from "./testing.ts";

const opts = { highWater: 100, lowWater: 40 };

describe("BackpressuredChannel", () => {
  it("sets the low-water threshold on the channel", () => {
    const ch = new FakeChannel();
    new BackpressuredChannel(ch, opts);
    expect(ch.bufferedAmountLowThreshold).toBe(40);
  });

  it("uses 4 MiB / 1 MiB by default", () => {
    const bp = new BackpressuredChannel(new FakeChannel());
    expect(bp.highWater).toBe(4 * 1024 * 1024);
    expect(bp.lowWater).toBe(1024 * 1024);
  });

  it("sends immediately while under the high-water mark", async () => {
    const ch = new FakeChannel();
    const bp = new BackpressuredChannel(ch, opts);
    for (let i = 0; i < 4; i++) await bp.send(new ArrayBuffer(25));
    expect(ch.sent).toHaveLength(4);
    expect(ch.bufferedAmount).toBe(100); // exactly at the mark is still allowed
  });

  it("pauses above the high-water mark and resumes on bufferedamountlow", async () => {
    const ch = new FakeChannel();
    const bp = new BackpressuredChannel(ch, opts);
    await bp.send(new ArrayBuffer(101));
    let sent = false;
    const pending = bp.send(new ArrayBuffer(10)).then(() => (sent = true));
    await tick();
    expect(sent).toBe(false);
    expect(ch.sent).toHaveLength(1);

    ch.drain(50); // 51 left: still above low water, event not fired
    await tick();
    expect(sent).toBe(false);

    ch.drain(11); // 40 left: crosses low water
    await pending;
    expect(ch.sent).toHaveLength(2);
  });

  it("never lets the buffer grow past high water plus one message", async () => {
    const ch = new FakeChannel();
    const bp = new BackpressuredChannel(ch, opts);
    let peak = 0;
    const producer = (async () => {
      for (let i = 0; i < 50; i++) {
        await bp.send(new ArrayBuffer(30));
        peak = Math.max(peak, ch.bufferedAmount);
      }
    })();
    while (ch.sent.length < 50) {
      await tick();
      ch.drain(17);
    }
    await producer;
    expect(peak).toBeLessThanOrEqual(100 + 30);
  });

  it("rejects a waiting send when the channel closes", async () => {
    const ch = new FakeChannel();
    const bp = new BackpressuredChannel(ch, opts);
    await bp.send(new ArrayBuffer(200));
    const pending = bp.send(new ArrayBuffer(1));
    ch.close();
    await expect(pending).rejects.toBeInstanceOf(ChannelClosedError);
  });

  it("rejects sends on a closed channel", async () => {
    const ch = new FakeChannel();
    const bp = new BackpressuredChannel(ch, opts);
    ch.close();
    await expect(bp.send("x")).rejects.toBeInstanceOf(ChannelClosedError);
    expect(bp.isOpen).toBe(false);
  });

  it("dispose() removes listeners and rejects waiters", async () => {
    const ch = new FakeChannel();
    const bp = new BackpressuredChannel(ch, opts);
    await bp.send(new ArrayBuffer(200));
    const pending = bp.drained();
    bp.dispose();
    await expect(pending).rejects.toBeInstanceOf(ChannelClosedError);
    expect(ch.listenerCount("bufferedamountlow")).toBe(0);
    expect(ch.listenerCount("close")).toBe(0);
  });

  it("resolves concurrent drained() waiters together", async () => {
    const ch = new FakeChannel();
    const bp = new BackpressuredChannel(ch, opts);
    await bp.send(new ArrayBuffer(200));
    const results: number[] = [];
    const a = bp.drained().then(() => results.push(1));
    const b = bp.drained().then(() => results.push(2));
    ch.drain();
    await Promise.all([a, b]);
    expect(results.sort()).toEqual([1, 2]);
  });

  it("rejects lowWater above highWater", () => {
    expect(() => new BackpressuredChannel(new FakeChannel(), { highWater: 1, lowWater: 2 })).toThrow(RangeError);
  });

  it("turns a send that throws on a dying transport into ChannelClosedError", async () => {
    const ch = new FakeChannel();
    ch.send = () => {
      throw Object.assign(new Error("Error sending binary data through RTCDataChannel."), { name: "OperationError" });
    };
    const bp = new BackpressuredChannel(ch, opts);
    await expect(bp.send(new ArrayBuffer(1))).rejects.toBeInstanceOf(ChannelClosedError);
  });

  it("lets genuine programming errors through", async () => {
    const ch = new FakeChannel();
    ch.send = () => {
      throw new TypeError("message too big");
    };
    const bp = new BackpressuredChannel(ch, opts);
    await expect(bp.send(new ArrayBuffer(1))).rejects.toBeInstanceOf(TypeError);
  });
});

describe("trySend", () => {
  it("sends on an open channel and swallows failures", () => {
    const ch = new FakeChannel();
    expect(trySend(ch, "a")).toBe(true);
    ch.send = () => {
      throw new Error("boom");
    };
    expect(trySend(ch, "b")).toBe(false);
    ch.close();
    expect(trySend(ch, "c")).toBe(false);
    expect(trySend(null, "d")).toBe(false);
  });
});
