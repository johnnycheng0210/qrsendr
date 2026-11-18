import { trySend, type DataChannelLike } from "./channel.ts";
import { encodeControl, parseControl, type ManifestMessage } from "./messages.ts";
import type { TransferReceiver } from "./receiver.ts";
import type { TransferSender } from "./sender.ts";

/**
 * Lets one data channel carry a transfer in each direction at the same time.
 *
 * No new messages are needed: binary chunks always belong to the transfer the
 * other side is sending us (our incoming one), and every control message names
 * its `transferId`, which is random per transfer. `done` and `reject` flow both
 * ways, so they are routed by id: our outgoing transfer, or our incoming one.
 */
export class TransferRouter {
  private _outgoing: TransferSender | null = null;
  private _incoming: TransferReceiver | null = null;
  private channel: DataChannelLike | null = null;

  constructor(
    /** A new transfer is on offer. Create a receiver and pass it to `setIncoming()`, or ignore. */
    private readonly onManifest: (manifest: ManifestMessage) => void,
  ) {}

  get outgoing(): TransferSender | null {
    return this._outgoing;
  }

  get incoming(): TransferReceiver | null {
    return this._incoming;
  }

  /** Use a (new) open channel for both directions. */
  attach(channel: DataChannelLike): void {
    this.channel = channel;
    this._incoming?.attach(channel);
    this._outgoing?.attach(channel);
  }

  /** The channel went away; both directions pause until the next `attach()`. */
  detach(): void {
    this.channel = null;
    this._incoming?.detach();
    this._outgoing?.detach();
  }

  setOutgoing(sender: TransferSender | null): void {
    if (this._outgoing && this._outgoing !== sender && !this._outgoing.isFinished) this._outgoing.cancel();
    this._outgoing = sender;
    if (sender && this.channel?.readyState === "open") sender.attach(this.channel);
  }

  setIncoming(receiver: TransferReceiver | null): void {
    this._incoming = receiver;
    if (receiver && this.channel?.readyState === "open") receiver.attach(this.channel);
  }

  /** Feed every message from the data channel. Throws `ProtocolError` on malformed control messages. */
  handleMessage(data: string | ArrayBuffer): void {
    if (typeof data !== "string") {
      this._incoming?.handleChunk(data);
      return;
    }
    const message = parseControl(data);
    if (message.type === "manifest") {
      const current = this._incoming;
      if (current?.transferId === message.transferId) return; // re-announced after a reconnect
      if (current && !current.isFinished) {
        // One incoming transfer at a time; the other side can retry later.
        trySend(this.channel, encodeControl({ type: "reject", transferId: message.transferId, reason: "Busy with another transfer" }));
        return;
      }
      this.onManifest(message);
      return;
    }
    if (this._outgoing?.transferId === message.transferId) this._outgoing.handleControl(message);
    else if (this._incoming?.transferId === message.transferId) this._incoming.handleControl(message);
    else if (message.type === "resume" || message.type === "accept") {
      // The other side wants to continue a transfer we don't have (this page was reloaded,
      // or we're a different device now). Tell it, so it stops waiting.
      trySend(
        this.channel,
        encodeControl({ type: "reject", transferId: message.transferId, reason: "The other device no longer has this transfer" }),
      );
    }
  }
}
