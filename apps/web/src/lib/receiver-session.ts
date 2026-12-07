/**
 * The PC side: opens a room, shows its QR code, offers the WebRTC connection,
 * receives files from the phone and sends files to it.
 */
import { loadConfig } from "./config.ts";
import { PeerLink, watchPath, type PathInfo, type PeerState } from "./peer.ts";
import { downloadSinkFactory, type DownloadMode } from "./save/download.ts";
import { folderSinkFactory } from "./save/folder.ts";
import { deviceName, hostRoom } from "./persist.ts";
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
  /** Files queued to send to the phone after the current transfer. */
  queued: { count: number; bytes: number };
  /** While paired: the QR code is on screen again so a device can (re)pair by scanning. */
  rescan: boolean;
  /** Where incoming transfers are saved without asking, until the phone disconnects. */
  autoAccept: SaveTarget | null;
  /** Completed transfers this session, newest first. */
  history: { transferId: string; files: number; bytes: number }[];
}

/** How long the phone may be gone before the QR code is shown again. */
const PHONE_AWAY_QR_MS = 8000;

export class ReceiverSession extends Store<ReceiverSnapshot> {
  private signaling: SignalingClient | null = null;
  private peer: PeerLink | null = null;
  private disposed = false;
  private readonly hub = new TransferHub({
    onChange: ({ incoming, outgoing, queued }) => this.set({ transfer: incoming, outgoing, queued }),
    onOffer: () => {
      const target = this.getSnapshot().autoAccept;
      if (!target) return;
      void (async () => {
        // Folder access can lapse; asking again needs a click, so fall back to the normal prompt.
        if (target.kind === "folder" && (await target.dir.queryPermission?.({ mode: "readwrite" })) === "prompt") return;
        this.accept(target);
      })();
    },
    maxMessageSize: () => this.peer?.maxMessageSize ?? null,
    onZombieChannel: () => this.peer?.restart(),
    onIncomingComplete: (manifest, bytes) =>
      this.set({ history: [{ transferId: manifest.transferId, files: manifest.files.length, bytes }, ...this.getSnapshot().history] }),
  });
  private stopPathWatch: (() => void) | null = null;

  constructor() {
    super({ phase: "starting", signaling: "connecting", joinUrl: null, error: null, path: null, peerDevice: null, transfer: null, outgoing: null, queued: { count: 0, bytes: 0 }, rescan: false, autoAccept: null, history: [] });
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
    this.wasPaired = false;
    this.guestJoined = false;
    this.clearAwayTimer();
    this.signaling?.send({ kind: "bye" });
    this.hub.endAll("Disconnected on the other device");
    hostRoom.save(null);
    this.set({ phase: "starting", joinUrl: null, error: null, peerDevice: null, rescan: false, autoAccept: null });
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
          // The server forgot this room (e.g. it restarted) while the direct link is fine:
          // keep going, and if the link drops later, start over with a fresh code.
          if (phase === "connected") {
            this.roomLost = true;
            return;
          }
          if (code === "server-full") return this.set({ phase: "ended", error: message });
          // The room is gone (expired while the phone was away, server restarted…): a PC
          // can always start over, so put a fresh code up instead of a dead end.
          this.pairNewPhone();
        },
        onMessage: (msg) => {
          switch (msg.type) {
            case "created":
              this.set({ phase: "waiting", joinUrl: this.joinUrl(msg.roomId) });
              break;
            case "reconnected":
              // A reload (or a dropped socket) rejoined the room.
              this.set({ joinUrl: this.joinUrl(this.signaling?.room ?? "") });
              if (this.getSnapshot().phase === "starting") {
                if (!msg.paired) {
                  this.set({ phase: "waiting" }); // nobody scanned yet: same, still valid code
                } else {
                  // A phone was paired. Its code is used up, so wait for the phone to come back,
                  // and offer a re-opened code if it doesn't (the away timer).
                  this.wasPaired = true;
                  this.set({ phase: msg.peerPresent ? "connecting" : "reconnecting" });
                  this.armAwayTimer();
                }
              }
              if (msg.peerPresent && peer.state !== "connected") void peer.start();
              break;
            case "peer-joined":
              this.set({ rescan: false });
              this.guestJoined = true;
              this.armAwayTimer(); // if this connection attempt goes nowhere, offer the QR code
              if (msg.newDevice && this.wasPaired) {
                // A device scanned the re-shown QR code: it replaces the previous phone.
                this.hub.endAll("Another device connected");
                this.set({ phase: "connecting", peerDevice: null, autoAccept: null, path: null });
                void peer.start();
              } else if (peer.state !== "connected") {
                // The phone (re)appeared: negotiate a fresh connection unless ours still works.
                this.set({ phase: "connecting" });
                void peer.start();
              }
              break;
            case "reopened":
              this.set({ rescan: true });
              break;
            case "peer-left":
              break; // its signaling socket dropped; the direct link may well still be up
            case "signal":
              if (msg.data.kind === "hello" && typeof msg.data.device === "string") {
                this.set({ peerDevice: msg.data.device.slice(0, 40) });
                // Introduce ourselves back, so both sides name each other ("Send to Mac").
                // The scanning side never replies to a hello, so this can't loop.
                this.signaling?.send({ kind: "hello", device: deviceName() });
              } else if (msg.data.kind === "bye") {
                // The phone disconnected on purpose: be ready for the next one.
                this.pairNewPhone();
              } else {
                void peer.handleSignal(msg.data);
              }
              break;
            case "error":
              console.warn("[qrsendr] signaling:", msg.code, msg.message);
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

  /** Show the QR code again (while paired), so this or another phone can scan in. */
  showQr(): void {
    this.signaling?.reopen();
  }

  /** Take the re-shown QR code off the screen (the current pairing stays as it is). */
  hideQr(): void {
    this.set({ rescan: false });
  }

  /** Accept incoming transfers to `target` without asking, until the phone disconnects. */
  setAutoAccept(target: SaveTarget | null): void {
    this.set({ autoAccept: target });
  }

  /** Accept the pending incoming transfer, saving to `target`. */
  accept(target: SaveTarget): void {
    if (target.kind === "keep") return;
    const savedNames: Record<number, string> = {};
    if (target.kind === "folder") {
      const factory = folderSinkFactory(target.dir, (entry, name) => {
        savedNames[entry.id] = name;
      });
      this.hub.accept(target, factory, savedNames);
      return;
    }
    const files = this.getSnapshot().transfer?.manifest.files ?? [];
    const { factory, archive } = downloadSinkFactory(target.mode as DownloadMode, files);
    this.hub.accept({ ...target, archive }, factory, savedNames);
  }

  /** Your own decline/cancel needs no "Stopped" screen: straight back to Ready. */
  decline(): void {
    this.hub.decline("Declined on the other device");
    this.hub.dismissIncoming();
  }

  cancel(): void {
    this.hub.cancelIncoming("Cancelled on the other device");
    // Keep the card only if it has news: files that fully arrived and were saved.
    const t = this.getSnapshot().transfer;
    const keptInZip = t?.target?.kind === "download" && t.target.archive;
    if (!t || keptInZip || t.savedIds.length === 0) this.hub.dismissIncoming();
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
    this.hub.cancelOutgoing("Cancelled on the other device");
    this.hub.dismissOutgoing();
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

  /** Test hook: the network path breaks while the connection object survives (choppy Wi‑Fi). */
  simulateBlip(): void {
    this.peer?.simulateBlip();
  }

  /** Diagnostics: how often the link was rebuilt vs repaired in place. */
  linkStats(): { negotiations: number; iceRestarts: number } | null {
    return this.peer ? { ...this.peer.stats } : null;
  }

  /** Test hook: cut the direct connection as if Wi-Fi dropped. */
  simulateDrop(): void {
    this.peer?.simulateDrop();
    void this.peer?.start();
  }

  dispose(): void {
    this.disposed = true;
    this.clearAwayTimer();
    this.stopPathWatch?.();
    this.hub.endAll("The other device closed the page");
    this.hub.dispose();
    this.peer?.close();
    this.signaling?.close();
  }

  // ---------------------------------------------------------------------------

  /** Paired at least once with the current room (so a fresh join means a different device). */
  private wasPaired = false;
  /** A phone joined this room (it may never have connected). */
  private guestJoined = false;
  /** The server no longer has our room; re-pairing needs a new one. */
  private roomLost = false;
  private awayTimer: ReturnType<typeof setTimeout> | null = null;

  /**
   * The direct link is down (or a phone joined but hasn't connected yet). If it isn't up
   * soon, whatever signaling says, put the QR code up so the phone (or another) can scan
   * back in. Only a working link cancels this.
   */
  private armAwayTimer(): void {
    if (!(this.wasPaired || this.guestJoined) || this.awayTimer !== null || this.disposed) return;
    this.awayTimer = setTimeout(() => {
      this.awayTimer = null;
      if (this.peer?.state !== "connected" && !this.disposed) this.showQr();
    }, PHONE_AWAY_QR_MS);
  }

  private clearAwayTimer(): void {
    if (this.awayTimer !== null) clearTimeout(this.awayTimer);
    this.awayTimer = null;
  }

  private onPeerState(state: PeerState): void {
    const phase = this.getSnapshot().phase;
    if (state === "connected") {
      this.wasPaired = true;
      this.clearAwayTimer();
      this.set({ rescan: false });
    } else if (this.roomLost && state === "disconnected") {
      // Can't re-pair through a room the server forgot: show a brand-new code.
      this.roomLost = false;
      this.pairNewPhone();
      return;
    } else {
      this.armAwayTimer();
    }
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
