import { BackpressuredChannel, trySend, type BackpressureOptions, type DataChannelLike } from "./channel.ts";
import { DEFAULT_CHUNK_SIZE, DEFAULT_READ_BLOCK_SIZE } from "./constants.ts";
import { ChannelClosedError } from "./errors.ts";
import { chunkCount, encodeChunk } from "./framing.ts";
import { encodeControl, type ControlMessage, type FileEntry, type ManifestMessage } from "./messages.ts";

/** A file the sender can read in ranges (in the browser: a `File` via `slice()`). */
export interface FileSource extends FileEntry {
  /** Read bytes `[start, end)`. Must never be asked for more than one read block at a time. */
  read(start: number, end: number): Promise<Uint8Array>;
}

export type SenderState =
  /** Manifest sent (or will be, once a channel is attached); waiting for the receiver. */
  | "awaiting-accept"
  | "sending"
  /** The channel dropped mid-transfer; waiting for a new channel and the receiver's `resume`. */
  | "interrupted"
  /** Everything sent; waiting for the receiver to confirm it saved it all. */
  | "finishing"
  | "complete"
  | "rejected"
  | "failed";

export interface SenderOptions {
  transferId: string;
  files: FileSource[];
  chunkSize?: number;
  readBlockSize?: number;
  backpressure?: BackpressureOptions;
  onStateChange?: (state: SenderState, detail?: string) => void;
}

const TERMINAL: ReadonlySet<SenderState> = new Set(["complete", "rejected", "failed"]);

/**
 * Streams a set of files over a data channel, chunk by chunk, with backpressure.
 *
 * The sender holds no per-file buffers beyond one read block plus the read-ahead
 * of the next one, so memory stays flat regardless of file size. It survives
 * channel replacement: `attach()` a new channel after a reconnect and it waits
 * for the receiver's `resume` to continue exactly where the receiver left off.
 */
export class TransferSender {
  readonly transferId: string;
  readonly files: readonly FileSource[];
  readonly chunkSize: number;
  readonly readBlockSize: number;
  readonly totalBytes: number;

  private _state: SenderState = "awaiting-accept";
  private _detail: string | undefined;
  private channel: BackpressuredChannel | null = null;
  /** Bumped whenever the running pump must stop (new channel, resume, terminal state). */
  private generation = 0;
  /** Payload bytes handed to the channel, counted from the receiver's last resume point. */
  private queuedBytes = 0;
  private readonly backpressure: BackpressureOptions | undefined;
  private readonly onStateChange: SenderOptions["onStateChange"];

  constructor(options: SenderOptions) {
    this.transferId = options.transferId;
    this.files = options.files;
    this.chunkSize = options.chunkSize ?? DEFAULT_CHUNK_SIZE;
    const block = options.readBlockSize ?? DEFAULT_READ_BLOCK_SIZE;
    // Reads must be whole chunks so a block never splits one.
    this.readBlockSize = Math.max(1, Math.floor(block / this.chunkSize)) * this.chunkSize;
    this.totalBytes = options.files.reduce((sum, f) => sum + f.size, 0);
    this.backpressure = options.backpressure;
    this.onStateChange = options.onStateChange;
    if (new Set(options.files.map((f) => f.id)).size !== options.files.length) {
      throw new RangeError("file ids must be unique");
    }
  }

  get state(): SenderState {
    return this._state;
  }

  /** Error text for `failed`, or the receiver's reason for `rejected`. */
  get detail(): string | undefined {
    return this._detail;
  }

  get isFinished(): boolean {
    return TERMINAL.has(this._state);
  }

  /**
   * Payload bytes that have left this device, estimated as bytes queued minus
   * what the data channel still buffers. Exact at the end of a transfer.
   */
  get sentBytes(): number {
    if (this._state === "complete") return this.totalBytes;
    const buffered = this.channel?.isOpen ? this.channel.channel.bufferedAmount : 0;
    return Math.max(0, Math.min(this.totalBytes, this.queuedBytes - buffered));
  }

  manifest(): ManifestMessage {
    return {
      type: "manifest",
      transferId: this.transferId,
      chunkSize: this.chunkSize,
      files: this.files.map(({ id, name, size, type, lastModified }) => ({ id, name, size, type, lastModified })),
    };
  }

  /**
   * Use `channel` from now on (it must already be open). On the first channel this
   * sends the manifest; after a reconnect it waits for the receiver's `resume`.
   */
  attach(channel: DataChannelLike): void {
    this.detach();
    if (this._state === "complete") return;
    this.channel = new BackpressuredChannel(channel, this.backpressure);
    if (this.isFinished) {
      // Cancelled or failed while the link was down: the receiver may never have heard.
      // Say it again (harmless if it did), so it doesn't wait for chunks that won't come.
      this.sendControl({ type: "reject", transferId: this.transferId, reason: this._detail ?? "Cancelled" });
      return;
    }
    if (this._state === "awaiting-accept") {
      // Re-announcing after a reconnect is harmless: receivers ignore a manifest they already have.
      this.sendControl(this.manifest());
    }
  }

  /** The channel went away. Stops sending; a later `attach()` + `resume` continues. */
  detach(): void {
    this.generation++;
    this.channel?.dispose();
    this.channel = null;
    if (this._state === "sending" || this._state === "finishing") this.setState("interrupted");
  }

  /** Abort locally and tell the receiver (best effort). */
  cancel(reason = "Cancelled by sender"): void {
    if (this.isFinished) return;
    this.sendControl({ type: "reject", transferId: this.transferId, reason });
    this.finish("rejected", reason);
  }

  /** Feed a control message from the receiver. Messages for other transfers are ignored. */
  handleControl(message: ControlMessage): void {
    if (!("transferId" in message) || message.transferId !== this.transferId) return;
    if (this.isFinished) {
      // The receiver confirms it saved everything, even though we gave up (our cancel crossed
      // its confirmation): the files did arrive, so that is the true outcome.
      if (message.type === "done" && this._state !== "complete") return this.finish("complete");
      // The receiver still thinks this transfer is on (it missed our reject): repeat it.
      if ((message.type === "resume" || message.type === "accept") && this._state !== "complete") {
        this.sendControl({ type: "reject", transferId: this.transferId, reason: this._detail ?? "Cancelled" });
      }
      return;
    }
    switch (message.type) {
      case "accept":
        if (this._state === "awaiting-accept") this.start(new Map());
        break;
      case "resume":
        this.start(new Map(message.files.map((p) => [p.id, p.nextChunk])));
        break;
      case "reject":
        this.finish("rejected", message.reason);
        break;
      case "done":
        this.finish("complete");
        break;
      default:
        break;
    }
  }

  private start(positions: Map<number, number>): void {
    const channel = this.channel;
    if (!channel) return; // a resume will arrive on the next channel
    const generation = ++this.generation;
    this.queuedBytes = 0;
    for (const file of this.files) {
      const next = positions.get(file.id) ?? 0;
      this.queuedBytes += Math.min(file.size, next * this.chunkSize);
    }
    this.setState("sending");
    this.pump(channel, generation, positions).catch((err: unknown) => {
      if (generation !== this.generation) return;
      if (err instanceof ChannelClosedError) {
        // The link died under us; wait for a new channel and the receiver's resume.
        this.detach();
        return;
      }
      const message = err instanceof Error ? err.message : String(err);
      this.sendControl({ type: "reject", transferId: this.transferId, reason: `Sender error: ${message}` });
      this.finish("failed", message);
    });
  }

  private async pump(channel: BackpressuredChannel, generation: number, positions: Map<number, number>): Promise<void> {
    const live = () => generation === this.generation;
    for (const file of this.files) {
      const total = chunkCount(file.size, this.chunkSize);
      const first = Math.min(positions.get(file.id) ?? 0, total);
      let pending = first < total ? this.readBlock(file, first) : null;
      while (pending) {
        const block = await pending;
        if (!live()) return;
        const nextIndex = block.firstChunk + Math.ceil(block.data.byteLength / this.chunkSize);
        // Read ahead: fetch the next block from disk while this one goes out.
        pending = nextIndex < total ? this.readBlock(file, nextIndex) : null;
        for (let offset = 0, index = block.firstChunk; offset < block.data.byteLength; offset += this.chunkSize, index++) {
          const payload = block.data.subarray(offset, offset + this.chunkSize);
          await channel.send(encodeChunk(file.id, index, payload));
          if (!live()) return;
          this.queuedBytes += payload.byteLength;
        }
      }
      await channel.send(encodeControl({ type: "fileDone", transferId: this.transferId, id: file.id, size: file.size }));
      if (!live()) return;
    }
    await channel.send(encodeControl({ type: "done", transferId: this.transferId }));
    if (live()) this.setState("finishing");
  }

  private readBlock(file: FileSource, firstChunk: number): Promise<{ firstChunk: number; data: Uint8Array }> {
    const start = firstChunk * this.chunkSize;
    const end = Math.min(file.size, start + this.readBlockSize);
    const promise = file.read(start, end).then((data) => {
      if (data.byteLength !== end - start) {
        throw new Error(`${file.name}: read ${data.byteLength} bytes, expected ${end - start} (file changed?)`);
      }
      return { firstChunk, data };
    });
    // A read-ahead may be abandoned when the pump stops; don't let it surface as unhandled.
    promise.catch(() => {});
    return promise;
  }

  private sendControl(message: ControlMessage): void {
    if (this.channel?.isOpen) trySend(this.channel.channel, encodeControl(message));
  }

  private finish(state: "complete" | "rejected" | "failed", detail?: string): void {
    this.generation++;
    this.setState(state, detail);
  }

  private setState(state: SenderState, detail?: string): void {
    if (this._state === state && this._detail === detail) return;
    this._state = state;
    this._detail = detail;
    this.onStateChange?.(state, detail);
  }
}
