/**
 * The PC side: opens a room, shows its QR code, offers the WebRTC connection,
 * and receives transfers.
 */
import { parseControl, ProtocolError, TransferReceiver, type ManifestMessage, type ReceiverState, type SinkFactory } from "@pc-drop/protocol";
import { loadConfig } from "./config.ts";
import { PeerLink, type PeerState } from "./peer.ts";
import { downloadSinkFactory, type DownloadMode } from "./save/download.ts";
import { folderSinkFactory } from "./save/folder.ts";
import { SignalingClient, signalingUrl, type SignalingStatus } from "./signaling.ts";
import { Store } from "./store.ts";

export type ReceiverPhase =
  /** Getting a room from the server. */
  | "starting"
  /** QR code on screen, waiting for the phone. */
  | "waiting"
  /** The phone joined; setting up the direct connection. */
  | "connecting"
  | "connected"
  /** The phone dropped off; it may come back (e.g. it was locked). */
  | "reconnecting"
  /** ICE found no direct path between the devices. */
  | "blocked"
  /** QR code expired, or the server refused the room. */
  | "ended";

export type SaveTarget = { kind: "folder"; dir: FileSystemDirectoryHandle } | { kind: "download"; mode: DownloadMode };

export interface ReceiverSnapshot {
  phase: ReceiverPhase;
  signaling: SignalingStatus;
  joinUrl: string | null;
  error: string | null;
  /** The transfer on screen: awaiting a decision, in progress, or finished. */
  transfer: {
    manifest: ManifestMessage;
    state: ReceiverState;
    detail?: string;
    target: SaveTarget | null;
    /** Final saved names (folder mode), keyed by file id. */
    savedNames: Record<number, string>;
    savedIds: number[];
    startedAt: number | null;
    finishedAt: number | null;
  } | null;
  /** Completed transfers this session, newest first. */
  history: { transferId: string; files: number; bytes: number }[];
}

export class ReceiverSession extends Store<ReceiverSnapshot> {
  private signaling: SignalingClient | null = null;
  private peer: PeerLink | null = null;
  private receiver: TransferReceiver | null = null;
  private disposed = false;

  constructor() {
    super({ phase: "starting", signaling: "connecting", joinUrl: null, error: null, transfer: null, history: [] });
  }

  async start(): Promise<void> {
    const config = await loadConfig();
    if (this.disposed) return;
    this.peer = new PeerLink(
      { role: "offerer", iceServers: config.iceServers },
      {
        sendSignal: (data) => this.signaling?.send(data),
        onChannelOpen: (channel) => this.onChannelOpen(channel),
        onChannelClose: () => this.receiver?.detach(),
        onStateChange: (state) => this.onPeerState(state),
      },
    );
    this.openRoom(config.publicOrigin ?? location.origin);
  }

  private openRoom(origin: string): void {
    this.signaling?.close();
    this.signaling = new SignalingClient(signalingUrl(), { kind: "create" }, {
      onStatus: (signaling) => this.set({ signaling }),
      onFatal: (code, message) => {
        if (this.disposed) return;
        const phase = this.getSnapshot().phase;
        // Nobody scanned in time: quietly put a fresh code on screen.
        if (code === "expired" && phase === "waiting") return this.openRoom(origin);
        // After pairing, losing the room only matters if the phone needs to re-pair.
        if (phase === "connected") return;
        this.set({ phase: "ended", error: message });
      },
      onMessage: (msg) => {
        switch (msg.type) {
          case "created":
            this.set({ phase: "waiting", joinUrl: `${origin}/r/${msg.roomId}` });
            break;
          case "reconnected":
            if (msg.peerPresent && this.peer?.state !== "connected") void this.peer?.start();
            break;
          case "peer-joined":
            // The phone (re)appeared: negotiate a fresh connection unless ours still works.
            if (this.peer?.state !== "connected") {
              this.set({ phase: "connecting" });
              void this.peer?.start();
            }
            break;
          case "peer-left":
            break; // its signaling socket dropped; the direct link may well still be up
          case "signal":
            void this.peer?.handleSignal(msg.data);
            break;
          case "error":
            console.warn("[pcdrop] signaling:", msg.code, msg.message);
            break;
          default:
            break;
        }
      },
    });
  }

  /** Accept the pending transfer, saving to `target`. */
  accept(target: SaveTarget): void {
    const receiver = this.receiver;
    const transfer = this.getSnapshot().transfer;
    if (!receiver || !transfer || receiver.state !== "pending") return;
    const savedNames: Record<number, string> = {};
    this.sinkFactory =
      target.kind === "folder"
        ? folderSinkFactory(target.dir, (entry, name) => {
            savedNames[entry.id] = name;
          })
        : downloadSinkFactory(target.mode);
    this.patchTransfer({ target, savedNames, startedAt: performance.now() });
    receiver.accept();
  }

  decline(): void {
    this.receiver?.reject("Declined on the PC");
  }

  cancel(): void {
    this.receiver?.reject("Cancelled on the PC");
  }

  /** Clear a finished transfer from the screen. */
  dismiss(): void {
    if (this.receiver && !this.receiver.isFinished) return;
    this.receiver = null;
    this.set({ transfer: null });
  }

  retryConnection(): void {
    this.set({ phase: "connecting" });
    void this.peer?.start();
  }

  /** Live counters, polled by the UI (they change too often to push). */
  progress(): { received: number; saved: number; total: number; perFile: Map<number, number> } | null {
    const r = this.receiver;
    if (!r) return null;
    const perFile = new Map(r.manifest.files.map((f) => [f.id, r.fileReceivedBytes(f.id)]));
    return { received: r.receivedBytes, saved: r.savedBytes, total: r.totalBytes, perFile };
  }

  /** Test hook: cut the direct connection as if Wi-Fi dropped. */
  simulateDrop(): void {
    this.peer?.simulateDrop();
    void this.peer?.start();
  }

  dispose(): void {
    this.disposed = true;
    this.receiver?.reject("The PC closed PC Drop");
    this.peer?.close();
    this.signaling?.close();
  }

  // ---------------------------------------------------------------------------

  /** Chosen when the user accepts (folder or downloads). */
  private sinkFactory: SinkFactory | null = null;

  private onPeerState(state: PeerState): void {
    const phase = this.getSnapshot().phase;
    if (state === "connected") this.set({ phase: "connected", error: null });
    else if (state === "blocked") this.set({ phase: "blocked" });
    else if (state === "disconnected" && (phase === "connected" || phase === "connecting")) this.set({ phase: "reconnecting" });
  }

  private onChannelOpen(channel: RTCDataChannel): void {
    channel.onmessage = (event: MessageEvent<string | ArrayBuffer>) => this.onChannelMessage(channel, event.data);
    this.receiver?.attach(channel);
  }

  private onChannelMessage(channel: RTCDataChannel, data: string | ArrayBuffer): void {
    try {
      if (typeof data !== "string") {
        this.receiver?.handleChunk(data);
        return;
      }
      const message = parseControl(data);
      if (message.type === "manifest") {
        this.onManifest(channel, message);
      } else {
        this.receiver?.handleControl(message);
      }
    } catch (err) {
      if (!(err instanceof ProtocolError)) throw err;
      console.warn("[pcdrop] protocol error from phone:", err.message);
    }
  }

  private onManifest(channel: RTCDataChannel, manifest: ManifestMessage): void {
    const current = this.receiver;
    if (current?.transferId === manifest.transferId) return; // re-announced after a reconnect
    if (current && !current.isFinished) {
      // One transfer at a time; tell the phone to wait.
      channel.send(JSON.stringify({ type: "reject", transferId: manifest.transferId, reason: "The PC is busy with another transfer" }));
      return;
    }
    this.sinkFactory = null;
    const receiver = new TransferReceiver(manifest, {
      createSink: (entry) => {
        if (!this.sinkFactory) throw new Error("no save location");
        return this.sinkFactory(entry);
      },
      onStateChange: (state, detail) => {
        if (receiver !== this.receiver) return;
        const finished = state === "complete" || state === "failed" || state === "rejected";
        this.patchTransfer({ state, detail, finishedAt: finished ? performance.now() : null });
        if (state === "complete") {
          this.set({
            history: [{ transferId: manifest.transferId, files: manifest.files.length, bytes: receiver.totalBytes }, ...this.getSnapshot().history],
          });
        }
      },
      onFileSaved: (entry) => {
        if (receiver !== this.receiver) return;
        const t = this.getSnapshot().transfer;
        if (t) this.patchTransfer({ savedIds: [...t.savedIds, entry.id] });
      },
    });
    this.receiver = receiver;
    receiver.attach(channel);
    this.set({
      transfer: { manifest, state: "pending", target: null, savedNames: {}, savedIds: [], startedAt: null, finishedAt: null },
    });
  }

  private patchTransfer(patch: Partial<NonNullable<ReceiverSnapshot["transfer"]>>): void {
    const transfer = this.getSnapshot().transfer;
    if (transfer) this.set({ transfer: { ...transfer, ...patch } });
  }
}
