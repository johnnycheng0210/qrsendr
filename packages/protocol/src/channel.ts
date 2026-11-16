import { BUFFER_HIGH_WATER, BUFFER_LOW_WATER } from "./constants.ts";
import { ChannelClosedError } from "./errors.ts";

/**
 * The slice of `RTCDataChannel` the protocol needs. Declared structurally so
 * this package stays free of DOM types and can be tested with a fake.
 */
export interface DataChannelLike {
  readonly readyState: string;
  readonly bufferedAmount: number;
  bufferedAmountLowThreshold: number;
  send(data: string | ArrayBuffer): void;
  addEventListener(type: "bufferedamountlow" | "close", listener: () => void): void;
  removeEventListener(type: "bufferedamountlow" | "close", listener: () => void): void;
}

export interface BackpressureOptions {
  highWater?: number;
  lowWater?: number;
}

/**
 * Wraps a data channel so `send()` only resolves once the channel has room.
 *
 * While `bufferedAmount` is at or below the high-water mark, `send()` is
 * synchronous apart from the returned (already resolved) promise. Above it,
 * `send()` waits for `bufferedamountlow`, which the browser fires when the
 * queue drains to the low-water mark. Closing the channel rejects any waiter
 * with `ChannelClosedError`.
 */
export class BackpressuredChannel {
  readonly highWater: number;
  readonly lowWater: number;
  private waiter: { resolve: () => void; reject: (err: Error) => void } | null = null;
  private closed = false;

  constructor(
    readonly channel: DataChannelLike,
    { highWater = BUFFER_HIGH_WATER, lowWater = BUFFER_LOW_WATER }: BackpressureOptions = {},
  ) {
    if (lowWater > highWater) throw new RangeError("lowWater must not exceed highWater");
    this.highWater = highWater;
    this.lowWater = lowWater;
    channel.bufferedAmountLowThreshold = lowWater;
    channel.addEventListener("bufferedamountlow", this.onLow);
    channel.addEventListener("close", this.onClose);
  }

  get isOpen(): boolean {
    return !this.closed && this.channel.readyState === "open";
  }

  /** Queue `data`, first waiting for the buffer to drain if it is over the high-water mark. */
  async send(data: string | ArrayBuffer): Promise<void> {
    if (this.channel.bufferedAmount > this.highWater) await this.drained();
    if (!this.isOpen) throw new ChannelClosedError();
    try {
      this.channel.send(data);
    } catch (err) {
      throw asChannelError(err, this.channel);
    }
  }

  /** Resolves once `bufferedAmount` is at or below the low-water mark. */
  drained(): Promise<void> {
    if (!this.isOpen) return Promise.reject(new ChannelClosedError());
    if (this.channel.bufferedAmount <= this.lowWater) return Promise.resolve();
    if (this.waiter) {
      // Only one pump sends at a time; chain onto the existing wait.
      const { resolve, reject } = this.waiter;
      return new Promise((res, rej) => {
        this.waiter = {
          resolve: () => (resolve(), res()),
          reject: (err) => (reject(err), rej(err)),
        };
      });
    }
    return new Promise((resolve, reject) => {
      this.waiter = { resolve, reject };
    });
  }

  /** Stop listening to the channel; pending waits are rejected. */
  dispose(): void {
    this.channel.removeEventListener("bufferedamountlow", this.onLow);
    this.channel.removeEventListener("close", this.onClose);
    this.onClose();
  }

  private readonly onLow = (): void => {
    const waiter = this.waiter;
    this.waiter = null;
    waiter?.resolve();
  };

  private readonly onClose = (): void => {
    this.closed = true;
    const waiter = this.waiter;
    this.waiter = null;
    waiter?.reject(new ChannelClosedError());
  };
}

/**
 * A send can throw when the transport died before the channel noticed (WebKit
 * throws an OperationError while still reporting "open"). Treat that as a
 * closed channel, so the transfer pauses and resumes instead of failing.
 */
export function asChannelError(err: unknown, channel: DataChannelLike): unknown {
  const name = (err as { name?: unknown } | null)?.name;
  if (channel.readyState !== "open" || name === "OperationError" || name === "InvalidStateError" || name === "NetworkError") {
    return new ChannelClosedError(err instanceof Error ? err.message : String(err));
  }
  return err;
}

/** Fire-and-forget send for small control messages; a dead channel is not an error here. */
export function trySend(channel: DataChannelLike | null | undefined, data: string): boolean {
  if (channel?.readyState !== "open") return false;
  try {
    channel.send(data);
    return true;
  } catch {
    return false;
  }
}
