import { trySend, type DataChannelLike } from "./channel.ts";
import { DEFAULT_WRITE_BATCH_SIZE } from "./constants.ts";
import { ProtocolError } from "./errors.ts";
import { chunkCount, chunkLength, decodeChunk } from "./framing.ts";
import { encodeControl, type ControlMessage, type FileEntry, type ManifestMessage, type ResumeMessage } from "./messages.ts";

/** Where one received file's bytes go (in the browser: a folder file, a stream, or a Blob). */
export interface FileSink {
  /** Append bytes. Calls are strictly sequential: the next write waits for this one. */
  write(data: Uint8Array): Promise<void>;
  /** All bytes written; commit the file. */
  close(): Promise<void>;
  /** Discard whatever was written. Must not throw. */
  abort(reason: string): Promise<void>;
}

export type SinkFactory = (file: FileEntry) => Promise<FileSink>;

export type ReceiverState = "pending" | "receiving" | "complete" | "rejected" | "failed";

export type FileStatus = "waiting" | "receiving" | "saved";

export interface ReceiverOptions {
  createSink: SinkFactory;
  writeBatchSize?: number;
  onStateChange?: (state: ReceiverState, detail?: string) => void;
  onFileSaved?: (file: FileEntry) => void;
}

interface FileState {
  entry: FileEntry;
  totalChunks: number;
  /** First chunk index not yet received. */
  nextChunk: number;
  receivedBytes: number;
  /** `fileDone` arrived and checked out; no more chunks expected. */
  finished: boolean;
  saved: boolean;
  sink: FileSink | null;
  parts: Uint8Array[];
  partsBytes: number;
}

const TERMINAL: ReadonlySet<ReceiverState> = new Set(["complete", "rejected", "failed"]);

/**
 * Receives one transfer: validates chunks against the manifest, coalesces them
 * into larger writes, and hands them to per-file sinks in order.
 *
 * Writes go through a single promise chain, so sinks see strictly sequential
 * calls. Received-chunk positions are tracked synchronously, which is what a
 * `resume` reports after a reconnect: chunks already received are queued for
 * writing locally and never need to cross the network again.
 */
export class TransferReceiver {
  readonly manifest: ManifestMessage;
  readonly totalBytes: number;
  private readonly files = new Map<number, FileState>();
  private readonly createSink: SinkFactory;
  private readonly writeBatchSize: number;
  private readonly onStateChange: ReceiverOptions["onStateChange"];
  private readonly onFileSaved: ReceiverOptions["onFileSaved"];
  private channel: DataChannelLike | null = null;
  private chain: Promise<void> = Promise.resolve();
  private _state: ReceiverState = "pending";
  private _detail: string | undefined;
  private _receivedBytes = 0;
  private _savedBytes = 0;
  private doneRequested = false;

  constructor(manifest: ManifestMessage, options: ReceiverOptions) {
    this.manifest = manifest;
    this.createSink = options.createSink;
    this.writeBatchSize = options.writeBatchSize ?? DEFAULT_WRITE_BATCH_SIZE;
    this.onStateChange = options.onStateChange;
    this.onFileSaved = options.onFileSaved;
    let total = 0;
    for (const entry of manifest.files) {
      total += entry.size;
      this.files.set(entry.id, {
        entry,
        totalChunks: chunkCount(entry.size, manifest.chunkSize),
        nextChunk: 0,
        receivedBytes: 0,
        finished: false,
        saved: false,
        sink: null,
        parts: [],
        partsBytes: 0,
      });
    }
    this.totalBytes = total;
  }

  get transferId(): string {
    return this.manifest.transferId;
  }

  get state(): ReceiverState {
    return this._state;
  }

  get detail(): string | undefined {
    return this._detail;
  }

  get isFinished(): boolean {
    return TERMINAL.has(this._state);
  }

  /** Bytes that arrived over the network (some may still be queued for writing). */
  get receivedBytes(): number {
    return this._receivedBytes;
  }

  /** Bytes written to their sinks. */
  get savedBytes(): number {
    return this._savedBytes;
  }

  fileStatus(id: number): FileStatus {
    const file = this.files.get(id);
    if (file?.saved) return "saved";
    return file && file.receivedBytes > 0 ? "receiving" : "waiting";
  }

  fileReceivedBytes(id: number): number {
    return this.files.get(id)?.receivedBytes ?? 0;
  }

  /** The `resume` message describing what has been received so far. */
  resumeMessage(): ResumeMessage {
    return {
      type: "resume",
      transferId: this.transferId,
      files: [...this.files.values()].map((f) => ({ id: f.entry.id, nextChunk: f.nextChunk })),
    };
  }

  /**
   * Use `channel` for replies from now on (after a reconnect too). If the transfer is
   * underway this tells the sender where to resume; if it already ended it repeats the
   * outcome, in case the sender missed it when the old channel dropped.
   */
  attach(channel: DataChannelLike): void {
    this.channel = channel;
    switch (this._state) {
      case "receiving":
        this.send(this.resumeMessage());
        break;
      case "complete":
        this.send({ type: "done", transferId: this.transferId });
        break;
      case "rejected":
      case "failed":
        this.send({ type: "reject", transferId: this.transferId, reason: this._detail ?? "rejected" });
        break;
      default:
        break;
    }
  }

  detach(): void {
    this.channel = null;
  }

  accept(): void {
    if (this._state !== "pending") return;
    this.setState("receiving");
    this.send({ type: "accept", transferId: this.transferId });
  }

  reject(reason = "Declined"): void {
    if (this.isFinished) return;
    this.send({ type: "reject", transferId: this.transferId, reason });
    this.abortAll(reason);
    this.setState("rejected", reason);
  }

  /** Feed one binary chunk. Throws `ProtocolError` (and fails the transfer) on bad input. */
  handleChunk(buffer: ArrayBuffer): void {
    if (this._state !== "receiving") {
      if (this.isFinished) return; // stragglers after an abort
      return this.fail(new ProtocolError("chunk before accept"));
    }
    const { fileId, chunkIndex, payload } = decodeChunk(buffer);
    const file = this.files.get(fileId);
    if (!file) return this.fail(new ProtocolError(`chunk for unknown file ${fileId}`));
    if (file.finished || chunkIndex < file.nextChunk) return; // duplicate after a resume
    if (chunkIndex > file.nextChunk) {
      return this.fail(new ProtocolError(`missing chunk ${file.nextChunk} of ${file.entry.name}`));
    }
    const expected = chunkLength(file.entry.size, this.manifest.chunkSize, chunkIndex);
    if (payload.byteLength !== expected || chunkIndex >= file.totalChunks) {
      return this.fail(new ProtocolError(`bad chunk ${chunkIndex} of ${file.entry.name}`));
    }
    file.nextChunk++;
    file.receivedBytes += payload.byteLength;
    this._receivedBytes += payload.byteLength;
    file.parts.push(payload);
    file.partsBytes += payload.byteLength;
    if (file.partsBytes >= this.writeBatchSize) this.flush(file);
  }

  /** Feed a control message from the sender. */
  handleControl(message: ControlMessage): void {
    if (!("transferId" in message) || message.transferId !== this.transferId) return;
    switch (message.type) {
      case "fileDone":
        return this.onFileDone(message.id, message.size);
      case "done":
        if (this._state === "complete") this.send({ type: "done", transferId: this.transferId });
        else if (this._state === "receiving" && !this.doneRequested) this.onDone();
        return;
      case "reject":
        if (this._state === "complete") {
          // A cancel that crossed our "all saved" in flight: everything did arrive, say so again.
          this.send({ type: "done", transferId: this.transferId });
        } else if (!this.isFinished) {
          const reason = message.reason ?? "Cancelled by sender";
          this.abortAll(reason);
          this.setState("rejected", reason);
        }
        return;
      default:
        return;
    }
  }

  private onFileDone(id: number, size: number): void {
    if (this._state !== "receiving") return;
    const file = this.files.get(id);
    if (!file) return this.fail(new ProtocolError(`fileDone for unknown file ${id}`));
    if (file.finished) return; // repeated after a resume
    if (file.nextChunk !== file.totalChunks || file.receivedBytes !== file.entry.size || size !== file.entry.size) {
      return this.fail(
        new ProtocolError(`${file.entry.name}: received ${file.receivedBytes} of ${file.entry.size} bytes`),
      );
    }
    file.finished = true;
    this.flush(file);
    this.enqueue(async () => {
      const sink = await this.sinkFor(file);
      await sink.close();
      file.saved = true;
      this.onFileSaved?.(file.entry);
    });
  }

  private onDone(): void {
    this.doneRequested = true;
    this.enqueue(async () => {
      const missing = [...this.files.values()].find((f) => !f.saved);
      if (missing) throw new ProtocolError(`sender finished before ${missing.entry.name} arrived`);
      this.setState("complete");
      this.send({ type: "done", transferId: this.transferId });
    });
  }

  private flush(file: FileState): void {
    if (file.partsBytes === 0) return;
    const parts = file.parts;
    const length = file.partsBytes;
    file.parts = [];
    file.partsBytes = 0;
    this.enqueue(async () => {
      const sink = await this.sinkFor(file);
      await sink.write(concat(parts, length));
      this._savedBytes += length;
    });
  }

  private async sinkFor(file: FileState): Promise<FileSink> {
    if (file.sink) return file.sink;
    const sink = await this.createSink(file.entry);
    if (this.isFinished) {
      // Aborted while the sink was being created; abortAll() couldn't see it.
      await sink.abort(this._detail ?? "aborted");
      throw new ProtocolError("transfer ended");
    }
    file.sink = sink;
    return sink;
  }

  private enqueue(task: () => Promise<void>): void {
    this.chain = this.chain.then(async () => {
      if (this.isFinished) return;
      try {
        await task();
      } catch (err) {
        this.fail(err);
      }
    });
  }

  private fail(err: unknown): void {
    if (this.isFinished) return;
    const reason = err instanceof Error ? err.message : String(err);
    this.send({ type: "reject", transferId: this.transferId, reason: `Receiver error: ${reason}` });
    this.abortAll(reason);
    this.setState("failed", reason);
  }

  private abortAll(reason: string): void {
    for (const file of this.files.values()) {
      file.parts = [];
      file.partsBytes = 0;
      if (file.sink && !file.saved) void file.sink.abort(reason);
    }
  }

  private send(message: ControlMessage): void {
    trySend(this.channel, encodeControl(message));
  }

  private setState(state: ReceiverState, detail?: string): void {
    this._state = state;
    this._detail = detail;
    this.onStateChange?.(state, detail);
  }
}

function concat(parts: Uint8Array[], length: number): Uint8Array {
  if (parts.length === 1) return parts[0]!;
  const out = new Uint8Array(length);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.byteLength;
  }
  return out;
}
