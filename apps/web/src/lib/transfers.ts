/**
 * Both directions of file transfer over one data channel, shared by the PC and
 * phone sessions: at most one outgoing and one incoming transfer at a time,
 * running concurrently. UI-facing state is kept as plain immutable views.
 */
import {
  CHUNK_HEADER_BYTES,
  DEFAULT_CHUNK_SIZE,
  ProtocolError,
  TransferReceiver,
  TransferRouter,
  TransferSender,
  type FileSource,
  type ManifestMessage,
  type ReceiverState,
  type SenderState,
  type SinkFactory,
} from "@qrsendr/protocol";
import { randomId } from "./peer.ts";

export interface OutgoingView {
  transferId: string;
  files: { id: number; name: string; size: number; type: string }[];
  totalBytes: number;
  state: SenderState;
  detail?: string;
  startedAt: number;
  finishedAt: number | null;
}

/** Where an accepted incoming transfer is saved. `keep`: staged on the device for the user to save (phone). */
export type SaveTarget =
  | { kind: "folder"; dir: FileSystemDirectoryHandle }
  /** `archive`: several files delivered as this one zip download. */
  | { kind: "download"; mode: "stream" | "blob"; archive?: string | null }
  | { kind: "keep" };

export interface IncomingView {
  manifest: ManifestMessage;
  state: ReceiverState;
  detail?: string;
  target: SaveTarget | null;
  /** Final saved names (folder mode), keyed by file id. */
  savedNames: Record<number, string>;
  savedIds: number[];
  startedAt: number | null;
  finishedAt: number | null;
}

export interface TransferViews {
  outgoing: OutgoingView | null;
  incoming: IncomingView | null;
  /** Files picked while a transfer was running; they go out together as the next transfer. */
  queued: { count: number; bytes: number };
}

export function fileSource(id: number, file: File): FileSource {
  return {
    id,
    name: file.name || `file-${id}`,
    size: file.size,
    type: file.type,
    lastModified: Number.isSafeInteger(file.lastModified) && file.lastModified > 0 ? file.lastModified : 0,
    // slice() is lazy: only this range is ever read into memory.
    read: async (start, end) => new Uint8Array(await file.slice(start, end).arrayBuffer()),
  };
}

const FINISHED = new Set(["complete", "failed", "rejected"]);

/**
 * Files per transfer. The file list (manifest) is one data-channel message, and some
 * browsers cap messages at 64 KiB; ~250 entries stay well under that. Bigger selections
 * go out as consecutive transfers.
 */
export const MAX_FILES_PER_TRANSFER = 250;

export interface TransferHubOptions {
  onChange(views: TransferViews): void;
  /** Largest message the remote accepts, if known (to size chunks). */
  maxMessageSize(): number | null;
  /** Our send failed though the channel claims to be open: the link is a zombie. */
  onZombieChannel?(): void;
  /** The other side offered files (an incoming transfer is now pending). */
  onOffer?(manifest: ManifestMessage): void;
  /** A finished incoming transfer (for history). */
  onIncomingComplete?(manifest: ManifestMessage, bytes: number): void;
}

export class TransferHub {
  private readonly router = new TransferRouter((manifest) => this.offer(manifest));
  private views: TransferViews = { outgoing: null, incoming: null, queued: { count: 0, bytes: 0 } };
  private lastFiles: File[] = [];
  private queue: File[] = [];
  private sinkFactory: SinkFactory | null = null;
  private channel: RTCDataChannel | null = null;
  private resumeTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly options: TransferHubOptions) {}

  get outgoing(): TransferSender | null {
    return this.router.outgoing;
  }

  get incoming(): TransferReceiver | null {
    return this.router.incoming;
  }

  // ---- channel -------------------------------------------------------------

  attach(channel: RTCDataChannel): void {
    this.channel = channel;
    channel.onmessage = (event: MessageEvent<string | ArrayBuffer>) => {
      try {
        this.router.handleMessage(event.data);
      } catch (err) {
        if (!(err instanceof ProtocolError)) throw err;
        console.warn("[qrsendr] protocol error from peer:", err.message);
      }
    };
    this.router.attach(channel);
    // Mid-transfer, the other side answers a new channel with `resume`. If it doesn't,
    // its page was reloaded and it no longer has this transfer: say so instead of waiting.
    this.clearResumeWait();
    const sender = this.outgoing;
    if (sender?.state === "interrupted") {
      this.resumeTimer = setTimeout(() => {
        this.resumeTimer = null;
        if (sender === this.outgoing && sender.state === "interrupted") {
          sender.cancel("The other device restarted. Send again.");
        }
      }, 5000);
    }
  }

  detach(): void {
    this.channel = null;
    this.router.detach();
  }

  // ---- outgoing ------------------------------------------------------------

  /**
   * Send `files` now, or, if a transfer is already running, queue them to go out
   * automatically as soon as it completes (so picking more never waits).
   */
  send(files: File[]): void {
    if (files.length === 0) return;
    if (this.outgoing && !this.outgoing.isFinished) {
      this.queue.push(...files);
      this.updateQueue();
      return;
    }
    this.start(files);
  }

  private start(all: File[]): void {
    // Very large selections: send the first part now, the rest right after it completes.
    const files = all.slice(0, MAX_FILES_PER_TRANSFER);
    if (all.length > files.length) {
      this.queue = [...all.slice(MAX_FILES_PER_TRANSFER), ...this.queue];
      this.updateQueue();
    }
    this.lastFiles = files;
    const sources = files.map((file, i) => fileSource(i, file));
    const max = this.options.maxMessageSize();
    const sender = new TransferSender({
      transferId: randomId(),
      files: sources,
      chunkSize: max ? Math.min(DEFAULT_CHUNK_SIZE, max - CHUNK_HEADER_BYTES) : DEFAULT_CHUNK_SIZE,
      onStateChange: (state, detail) => {
        if (sender !== this.outgoing) return;
        if (state === "interrupted" && this.channel?.readyState === "open") this.options.onZombieChannel?.();
        const out = this.views.outgoing;
        if (out) this.update({ outgoing: { ...out, state, detail, finishedAt: FINISHED.has(state) ? performance.now() : null } });
        // Done: the next batch (picked meanwhile) goes straight out. After a failure the
        // queue waits, so "Send again" or "Close" decides what happens to it.
        if (state === "complete" && this.queue.length > 0) setTimeout(() => this.startQueued(), 0);
      },
    });
    this.update({
      outgoing: {
        transferId: sender.transferId,
        files: sources.map(({ id, name, size, type }) => ({ id, name, size, type })),
        totalBytes: sender.totalBytes,
        state: sender.state,
        startedAt: performance.now(),
        finishedAt: null,
      },
    });
    this.router.setOutgoing(sender);
  }

  /** Stop the running transfer and drop anything queued behind it. */
  cancelOutgoing(reason?: string): void {
    this.queue = [];
    this.updateQueue();
    this.outgoing?.cancel(reason);
  }

  retryOutgoing(): void {
    if (this.lastFiles.length === 0 || (this.outgoing && !this.outgoing.isFinished)) return;
    this.router.setOutgoing(null);
    this.start(this.lastFiles);
  }

  /** Clear a finished transfer from the screen; queued files then go out (or are dropped after a failure). */
  dismissOutgoing(): void {
    const out = this.outgoing;
    if (out && !out.isFinished) return;
    this.router.setOutgoing(null);
    this.update({ outgoing: null });
    if (out?.state === "complete" && this.queue.length > 0) this.startQueued();
    else if (this.queue.length > 0) {
      this.queue = [];
      this.updateQueue();
    }
  }

  private startQueued(): void {
    if (this.queue.length === 0 || (this.outgoing && !this.outgoing.isFinished)) return;
    const files = this.queue;
    this.queue = [];
    this.updateQueue();
    this.router.setOutgoing(null);
    this.start(files);
  }

  private updateQueue(): void {
    this.update({ queued: { count: this.queue.length, bytes: this.queue.reduce((n, f) => n + f.size, 0) } });
  }

  outgoingProgress(): { done: number; total: number } | null {
    const s = this.outgoing;
    return s ? { done: s.sentBytes, total: s.totalBytes } : null;
  }

  // ---- incoming ------------------------------------------------------------

  accept(target: SaveTarget, sinkFactory: SinkFactory, savedNames: Record<number, string> = {}): void {
    const receiver = this.incoming;
    const view = this.views.incoming;
    if (!receiver || !view || receiver.state !== "pending") return;
    this.sinkFactory = sinkFactory;
    this.update({ incoming: { ...view, target, savedNames, startedAt: performance.now() } });
    receiver.accept();
  }

  decline(reason = "Declined"): void {
    this.incoming?.reject(reason);
  }

  cancelIncoming(reason = "Cancelled"): void {
    this.incoming?.reject(reason);
  }

  dismissIncoming(): void {
    if (this.incoming && !this.incoming.isFinished) return;
    this.router.setIncoming(null);
    this.update({ incoming: null });
  }

  incomingProgress(): { received: number; saved: number; total: number; perFile: Map<number, number> } | null {
    const r = this.incoming;
    if (!r) return null;
    const perFile = new Map(r.manifest.files.map((f) => [f.id, r.fileReceivedBytes(f.id)]));
    return { received: r.receivedBytes, saved: r.savedBytes, total: r.totalBytes, perFile };
  }

  /** Stop everything (page closing, or unpairing). */
  endAll(reason: string): void {
    this.clearResumeWait();
    if (this.outgoing && !this.outgoing.isFinished) this.outgoing.cancel(reason);
    if (this.incoming && !this.incoming.isFinished) this.incoming.reject(reason);
    this.queue = [];
    this.router.setOutgoing(null);
    this.router.setIncoming(null);
    this.update({ outgoing: null, incoming: null, queued: { count: 0, bytes: 0 } });
  }

  dispose(): void {
    this.clearResumeWait();
  }

  // ---------------------------------------------------------------------------

  private offer(manifest: ManifestMessage): void {
    this.sinkFactory = null;
    const receiver = new TransferReceiver(manifest, {
      createSink: (entry) => {
        if (!this.sinkFactory) throw new Error("no save location");
        return this.sinkFactory(entry);
      },
      onStateChange: (state, detail) => {
        if (receiver !== this.incoming) return;
        const view = this.views.incoming;
        if (view) this.update({ incoming: { ...view, state, detail, finishedAt: FINISHED.has(state) ? performance.now() : null } });
        if (state === "complete") this.options.onIncomingComplete?.(manifest, receiver.totalBytes);
      },
      onFileSaved: (entry) => {
        if (receiver !== this.incoming) return;
        const view = this.views.incoming;
        if (view) this.update({ incoming: { ...view, savedIds: [...view.savedIds, entry.id] } });
      },
    });
    this.update({
      incoming: { manifest, state: "pending", target: null, savedNames: {}, savedIds: [], startedAt: null, finishedAt: null },
    });
    this.router.setIncoming(receiver);
    this.options.onOffer?.(manifest);
  }

  private clearResumeWait(): void {
    if (this.resumeTimer !== null) clearTimeout(this.resumeTimer);
    this.resumeTimer = null;
  }

  private update(patch: Partial<TransferViews>): void {
    this.views = { ...this.views, ...patch };
    this.options.onChange(this.views);
  }
}
