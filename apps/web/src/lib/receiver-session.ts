/**
 * The PC side: opens a room, shows its QR code, offers the WebRTC connection,
 * receives files from the phone and sends files to it.
 */
import { loadConfig } from "./config.ts";
import { PeerLink, watchPath, type PathInfo, type PeerState } from "./peer.ts";
import { downloadSinkFactory, type DownloadMode } from "./save/download.ts";
import { folderSinkFactory } from "./save/folder.ts";
import { hostRoom } from "./persist.ts";
import { SignalingClient, signalingUrl, type RoomCredentials, type SignalingStatus } from "./signaling.ts";
import { Store } from "./store.ts";
import { TransferHub, type IncomingView, type OutgoingView, type SaveTarget } from "./transfers.ts";

export type { SaveTarget };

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


export interface ReceiverSnapshot {
  phase: ReceiverPhase;
  signaling: SignalingStatus;
  joinUrl: string | null;
  error: string | null;
  /** Route of the direct connection, while connected. */
  path: PathInfo | null;
  /** What the phone calls itself ("iPhone", "Android phone"), once it said hello. */
  peerDevice: string | null;
  /** Incoming transfer (phone → PC): awaiting a decision, in progress, or finished. */
  transfer: IncomingView | null;
  /** Outgoing transfer (PC → phone). */
  outgoing: OutgoingView | null;
  /** Completed transfers this session, newest first. */
  history: { transferId: string; files: number; bytes: number }[];
}

export class ReceiverSession extends Store<ReceiverSnapshot> {
  private signaling: SignalingClient | null = null;
  private peer: PeerLink | null = null;
  private disposed = false;
  private readonly hub = new TransferHub({
    onChange: ({ incoming, outgoing }) => this.set({ transfer: incoming, outgoing }),
    maxMessageSize: () => this.peer?.maxMessageSize ?? null,
    onZombieChannel: () => this.peer?.restart(),
    onIncomingComplete: (manifest, bytes) =>
      this.set({ history: [{ transferId: manifest.transferId, files: manifest.files.length, bytes }, ...this.getSnapshot().history] }),
  });
  private stopPathWatch: (() => void) | null = null;

  constructor() {
    super({ phase: "starting", signaling: "connecting", joinUrl: null, error: null, path: null, peerDevice: null, transfer: null, outgoing: null, history: [] });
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
    this.hub.endAll("Disconnected on the PC");
    hostRoom.save(null);
    this.set({ phase: "starting", joinUrl: null, error: null, peerDevice: null });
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
        onChannelClose: () => this.hub.detach(),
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

  /** Accept the pending incoming transfer, saving to `target`. */
  accept(target: SaveTarget): void {
    if (target.kind === "keep") return;
    const savedNames: Record<number, string> = {};
    const factory =
      target.kind === "folder"
        ? folderSinkFactory(target.dir, (entry, name) => {
            savedNames[entry.id] = name;
          })
        : downloadSinkFactory(target.mode as DownloadMode);
    this.hub.accept(target, factory, savedNames);
  }

  decline(): void {
    this.hub.decline("Declined on the PC");
  }

  cancel(): void {
    this.hub.cancelIncoming("Cancelled on the PC");
  }

  /** Clear a finished incoming transfer from the screen. */
  dismiss(): void {
    this.hub.dismissIncoming();
  }

  /** Send files to the phone. */
  sendFiles(files: File[]): void {
    this.hub.send(files);
  }

  cancelSend(): void {
    this.hub.cancelOutgoing("Cancelled on the PC");
  }

  retrySend(): void {
    this.hub.retryOutgoing();
  }

  dismissSend(): void {
    this.hub.dismissOutgoing();
  }

  sendProgress(): { done: number; total: number } | null {
    return this.hub.outgoingProgress();
  }

  retryConnection(): void {
    this.set({ phase: "connecting" });
    void this.peer?.start();
  }

  /** Live counters for the incoming transfer, polled by the UI (they change too often to push). */
  progress(): { received: number; saved: number; total: number; perFile: Map<number, number> } | null {
    return this.hub.incomingProgress();
  }

  /** Test hook: cut the direct connection as if Wi-Fi dropped. */
  simulateDrop(): void {
    this.peer?.simulateDrop();
    void this.peer?.start();
  }

  dispose(): void {
    this.disposed = true;
    this.stopPathWatch?.();
    this.hub.endAll("The PC closed PC Drop");
    this.hub.dispose();
    this.peer?.close();
    this.signaling?.close();
  }

  // ---------------------------------------------------------------------------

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
    this.hub.attach(channel);
  }
}
