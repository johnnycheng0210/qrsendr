/**
 * The PC side: opens a room, shows its QR code, offers the WebRTC connection,
 * and receives transfers.
 */
import { parseControl, ProtocolError, TransferReceiver, type ManifestMessage, type ReceiverState, type SinkFactory } from "@pc-drop/protocol";
import { loadConfig } from "./config.ts";
import { PeerLink, watchPath, type PathInfo, type PeerState } from "./peer.ts";
import { downloadSinkFactory, type DownloadMode } from "./save/download.ts";
import { folderSinkFactory } from "./save/folder.ts";
import { hostRoom } from "./persist.ts";
import { SignalingClient, signalingUrl, type RoomCredentials, type SignalingStatus } from "./signaling.ts";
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
  /** Route of the direct connection, while connected. */
  path: PathInfo | null;
  /** What the phone calls itself ("iPhone", "Android phone"), once it said hello. */
  peerDevice: string | null;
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
  private stopPathWatch: (() => void) | null = null;

  constructor() {
    super({ phase: "starting", signaling: "connecting", joinUrl: null, error: null, path: null, peerDevice: null, transfer: null, history: [] });
  }

  private origin = location.origin;
  private iceServers: RTCIceServer[] = [];

  async start(): Promise<void> {
    const config = await loadConfig();
    if (this.disposed) return;
    this.origin = config.publicOrigin ?? location.origin;
    this.iceServers = config.iceServers;
    // After a reload, rejoin the same room (and phone) instead of showing a new code.
    this.connect(hostRoom.load());
  }

  /**
   * Forget the current phone and show a fresh QR code, so another phone (or the
   * same one, again) can pair. The phone is told it was disconnected.
   */
  pairNewPhone(): void {
    this.signaling?.send({ kind: "bye" });
    this.endTransfer("Disconnected on the PC");
    hostRoom.save(null);
    this.set({ phase: "starting", joinUrl: null, error: null, peerDevice: null, transfer: null });
    this.connect(null);
  }

  private connect(saved: RoomCredentials | null): void {
    this.peer?.close();
    this.signaling?.close();
    const peer = new PeerLink(
      { role: "offerer", iceServers: this.iceServers },
      {
        sendSignal: (data) => this.signaling?.send(data),
        onChannelOpen: (channel) => this.onChannelOpen(channel),
        onChannelClose: () => this.receiver?.detach(),
        onStateChange: (state) => this.onPeerState(state),
      },
    );
    this.peer = peer;
    this.signaling = new SignalingClient(
      signalingUrl(),
      { kind: "create" },
      {
        onStatus: (signaling) => this.set({ signaling }),
        onCredentials: (credentials) => hostRoom.save(credentials),
        onFatal: (code, message) => {
          if (this.disposed) return;
          const phase = this.getSnapshot().phase;
          // Nobody scanned in time: quietly put a fresh code on screen.
          if (code === "expired" && phase === "waiting") return this.connect(null);
          // After pairing, losing the room only matters if the phone needs to re-pair.
          if (phase === "connected") return;
          this.set({ phase: "ended", error: message });
        },
        onMessage: (msg) => {
          switch (msg.type) {
            case "created":
              this.set({ phase: "waiting", joinUrl: this.joinUrl(msg.roomId) });
              break;
            case "reconnected":
              // A reload rejoined the room: same QR code, and re-pair if the phone is still there.
              this.set({ joinUrl: this.joinUrl(this.signaling?.room ?? "") });
              if (this.getSnapshot().phase === "starting") this.set({ phase: msg.peerPresent ? "connecting" : "waiting" });
              if (msg.peerPresent && peer.state !== "connected") void peer.start();
              break;
            case "peer-joined":
              // The phone (re)appeared: negotiate a fresh connection unless ours still works.
              if (peer.state !== "connected") {
                this.set({ phase: "connecting" });
                void peer.start();
              }
              break;
            case "peer-left":
              break; // its signaling socket dropped; the direct link may well still be up
            case "signal":
              if (msg.data.kind === "hello" && typeof msg.data.device === "string") {
                this.set({ peerDevice: msg.data.device.slice(0, 40) });
              } else if (msg.data.kind === "bye") {
                // The phone disconnected on purpose: be ready for the next one.
                this.pairNewPhone();
              } else {
                void peer.handleSignal(msg.data);
              }
              break;
            case "error":
              console.warn("[pcdrop] signaling:", msg.code, msg.message);
              break;
            default:
              break;
          }
        },
      },
      saved,
    );
  }

  private joinUrl(roomId: string): string {
    return `${this.origin}/r/${roomId}`;
  }

  private endTransfer(reason: string): void {
    if (this.receiver && !this.receiver.isFinished) this.receiver.reject(reason);
    this.receiver = null;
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
    this.stopPathWatch?.();
    this.endTransfer("The PC closed PC Drop");
    this.peer?.close();
    this.signaling?.close();
  }

  // ---------------------------------------------------------------------------

  /** Chosen when the user accepts (folder or downloads). */
  private sinkFactory: SinkFactory | null = null;

  private onPeerState(state: PeerState): void {
    const phase = this.getSnapshot().phase;
    this.stopPathWatch?.();
    this.stopPathWatch = null;
    if (state === "connected") {
      this.set({ phase: "connected", error: null });
      this.stopPathWatch = watchPath(() => this.peer, (path) => this.set({ path }));
      return;
    }
    this.set({ path: null });
    if (state === "blocked") this.set({ phase: "blocked" });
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
