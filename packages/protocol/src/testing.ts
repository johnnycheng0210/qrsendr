/**
 * Test doubles for data channels and file sources/sinks. Not exported from the
 * package index; imported directly by tests.
 */
import type { DataChannelLike } from "./channel.ts";
import type { FileSink } from "./receiver.ts";
import type { FileSource } from "./sender.ts";

type Listener = () => void;

export class FakeChannel implements DataChannelLike {
  readyState = "open";
  bufferedAmount = 0;
  bufferedAmountLowThreshold = 0;
  readonly sent: (string | ArrayBuffer)[] = [];
  private listeners = new Map<string, Set<Listener>>();
  /** Called after each send, e.g. to deliver it to a peer. */
  onSend: ((data: string | ArrayBuffer) => void) | null = null;

  send(data: string | ArrayBuffer): void {
    if (this.readyState !== "open") throw new Error("InvalidStateError: channel not open");
    this.sent.push(data);
    this.bufferedAmount += typeof data === "string" ? data.length : data.byteLength;
    this.onSend?.(data);
  }

  /** Simulate the network taking `bytes` off the queue. */
  drain(bytes = this.bufferedAmount): void {
    const before = this.bufferedAmount;
    this.bufferedAmount = Math.max(0, this.bufferedAmount - bytes);
    if (before > this.bufferedAmountLowThreshold && this.bufferedAmount <= this.bufferedAmountLowThreshold) {
      this.emit("bufferedamountlow");
    }
  }

  close(): void {
    if (this.readyState === "closed") return;
    this.readyState = "closed";
    this.emit("close");
  }

  addEventListener(type: string, listener: Listener): void {
    let set = this.listeners.get(type);
    if (!set) this.listeners.set(type, (set = new Set()));
    set.add(listener);
  }

  removeEventListener(type: string, listener: Listener): void {
    this.listeners.get(type)?.delete(listener);
  }

  listenerCount(type: string): number {
    return this.listeners.get(type)?.size ?? 0;
  }

  private emit(type: string): void {
    for (const listener of [...(this.listeners.get(type) ?? [])]) listener();
  }
}

/**
 * Two connected fake channels. Each send is delivered to the other side on a
 * later macrotask, and only then leaves the sender's buffer — like a real link.
 */
export function channelPair(): {
  a: FakeChannel;
  b: FakeChannel;
  /** Deliver to `a`'s / `b`'s owner. */
  setReceivers(toA: (d: string | ArrayBuffer) => void, toB: (d: string | ArrayBuffer) => void): void;
  /** Cut the link: both ends close and undelivered messages are lost. */
  cut(): void;
} {
  const a = new FakeChannel();
  const b = new FakeChannel();
  let alive = true;
  let toA: (d: string | ArrayBuffer) => void = () => {};
  let toB: (d: string | ArrayBuffer) => void = () => {};
  const wire = (from: FakeChannel, deliver: () => (d: string | ArrayBuffer) => void) => {
    from.onSend = (data) => {
      setTimeout(() => {
        if (!alive) return;
        from.drain(typeof data === "string" ? data.length : data.byteLength);
        deliver()(data);
      }, 0);
    };
  };
  wire(a, () => toB);
  wire(b, () => toA);
  return {
    a,
    b,
    setReceivers(fa, fb) {
      toA = fa;
      toB = fb;
    },
    cut() {
      alive = false;
      a.close();
      b.close();
    },
  };
}

/** Deterministic pseudo-random bytes, so tests can verify content without storing it. */
export function patternBytes(size: number, seed = 1): Uint8Array {
  const out = new Uint8Array(size);
  let x = seed >>> 0 || 1;
  for (let i = 0; i < size; i++) {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    out[i] = x & 0xff;
  }
  return out;
}

export function memorySource(id: number, name: string, data: Uint8Array, readLog?: [number, number][]): FileSource {
  return {
    id,
    name,
    size: data.byteLength,
    type: "application/octet-stream",
    lastModified: 0,
    async read(start, end) {
      readLog?.push([start, end]);
      return data.slice(start, end);
    },
  };
}

export class MemorySink implements FileSink {
  readonly writes: Uint8Array[] = [];
  closed = false;
  aborted: string | null = null;
  async write(data: Uint8Array): Promise<void> {
    if (this.closed || this.aborted !== null) throw new Error("write after close");
    this.writes.push(data.slice());
  }
  async close(): Promise<void> {
    this.closed = true;
  }
  async abort(reason: string): Promise<void> {
    this.aborted = reason;
  }
  bytes(): Uint8Array {
    const total = this.writes.reduce((n, w) => n + w.byteLength, 0);
    const out = new Uint8Array(total);
    let offset = 0;
    for (const w of this.writes) {
      out.set(w, offset);
      offset += w.byteLength;
    }
    return out;
  }
}

export const tick = (ms = 0) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export async function until(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error("timed out waiting for condition");
    await tick(1);
  }
}
