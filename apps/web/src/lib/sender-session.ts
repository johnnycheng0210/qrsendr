/**
 * The phone side: joins the room from the QR code, answers the PC's WebRTC
 * offer, sends files to the PC and receives files from it. Comes back by
 * itself after the phone locks or Wi-Fi blips, and continues transfers where
 * the other side says they left off.
 */
import { loadConfig } from "./config.ts";
import { PeerLink, watchPath, type PathInfo, type PeerState } from "./peer.ts";
import { deviceName, guestRoom } from "./persist.ts";
import { clearStaging, stagingSinkFactory } from "./save/stage.ts";
import { SignalingClient, signalingUrl, type SignalingStatus } from "./signaling.ts";
import { Store } from "./store.ts";
import { TransferHub, type IncomingView, type OutgoingView } from "./transfers.ts";

export { fileSource } from "./transfers.ts";

export type SenderPhase = "joining" | "connecting" | "connected" | "reconnecting" | "blocked" | "ended";

export interface SenderSnapshot {
  phase: SenderPhase;
  signaling: SignalingStatus;
  error: string | null;
  /** Route of the direct connection, while connected. */
  path: PathInfo | null;
  /** Outgoing transfer (phone → PC). */
  transfer: OutgoingView | null;
  /** Incoming transfer (PC → phone). */
  incoming: IncomingView | null;
  /** Files received from the PC and staged here, ready to save (share sheet / download). */
  received: File[];
  /** Files picked while sending; they go out as soon as the current transfer finishes. */
  queued: { count: number; bytes: number };
  /** The phone itself has no network (Wi‑Fi off, airplane mode). */
  offline: boolean;
  /** What the other device calls itself ("Windows PC", "Mac"), once it said hello. */
  peerDevice: string | null;
}

/** If the PC hasn't re-offered this long after we're back, ask it to. */
const RESTART_NUDGE_MS = 1500;
/** While the direct link is down, ask the PC to reconnect this often (cheap: one small message). */
const RETRY_EVERY_MS = 5000;

export class SenderSession extends Store<SenderSnapshot> {
  private signaling: SignalingClient | null = null;
  private peer: PeerLink | null = null;
  private nudgeTimer: ReturnType<typeof setTimeout> | null = null;
  private retryTimer: ReturnType<typeof setInterval> | null = null;
  /** The server no longer has our room (it restarted, or the PC re-paired): no way back in. */
  private roomLost = false;
  private disposed = false;
  private stopPathWatch: (() => void) | null = null;
  private readonly hub = new TransferHub({
    onChange: ({ outgoing, incoming, queued }) => this.set({ transfer: outgoing, incoming, queued }),
    maxMessageSize: () => this.peer?.maxMessageSize ?? null,
    onZombieChannel: () => this.peer?.restart(),
  });

  constructor(private readonly roomId: string) {
    super({ phase: "joining", signaling: "connecting", error: null, path: null, transfer: null, incoming: null, received: [], queued: { count: 0, bytes: 0 }, offline: !navigator.onLine, peerDevice: null });
  }

  async start(): Promise<void> {
    const config = await loadConfig();
    if (this.disposed) return;
    void clearStaging(); // files staged by an earlier visit were saved or abandoned
    this.peer = new PeerLink(
      { role: "answerer", iceServers: config.iceServers },
      {
        sendSignal: (data) => this.signaling?.send(data),
        onChannelOpen: (channel) => {
          this.clearNudge();
          this.hub.attach(channel);
        },
        onChannelClose: () => this.hub.detach(),
        onStateChange: (state) => this.onPeerState(state),
      },
    );
    this.signaling = new SignalingClient(
      signalingUrl(),
      { kind: "join", roomId: this.roomId },
      {
        onCredentials: (credentials) => guestRoom.save(this.roomId, credentials),
        onStatus: (signaling) => {
          this.set({ signaling });
          if (signaling === "reconnecting" && this.getSnapshot().phase === "connected" && !this.peer?.openChannel) {
            this.set({ phase: "reconnecting" });
          }
        },
        onFatal: (_code, message) => {
          // Already connected directly: the room isn't needed right now. But if the link
          // drops later we can't get back in through it, so remember.
          if (this.peer?.openChannel) {
            this.roomLost = true;
            return;
          }
          this.end(message);
        },
        onMessage: (msg) => {
          switch (msg.type) {
            case "joined":
              this.set({ phase: "connecting" });
              this.sayHello();
              this.keepRetrying(); // until the PC actually connects
              break;
            case "reconnected":
              // Back after a drop or a reload. The PC re-offers when it hears we're back; nudge it if not.
              if (this.getSnapshot().phase === "joining") this.set({ phase: "connecting" });
              this.sayHello();
              this.scheduleNudge();
              break;
            case "peer-joined":
              this.sayHello(); // the PC page was reloaded and lost our name
              break;
            case "signal":
              if (msg.data.kind === "hello") {
                if (typeof msg.data.device === "string") this.set({ peerDevice: msg.data.device.slice(0, 40) });
                break;
              }
              if (msg.data.kind === "bye") {
                this.end("Disconnected by the other device");
                break;
              }
              this.clearNudge();
              void this.peer?.handleSignal(msg.data);
              break;
            default:
              break;
          }
        },
      },
      guestRoom.load(this.roomId),
    );
    document.addEventListener("visibilitychange", this.onVisibility);
    window.addEventListener("pageshow", this.onVisibility);
    window.addEventListener("online", this.onVisibility);
    window.addEventListener("online", this.onNetwork);
    window.addEventListener("offline", this.onNetwork);
  }

  // ---- sending (phone → PC) --------------------------------------------------

  /** Send `files` to the PC (it will be asked to accept first). */
  send(files: File[]): void {
    this.hub.send(files);
  }

  /** Your own cancel/decline needs no "Stopped" screen: straight back to the picker. */
  cancel(): void {
    this.hub.cancelOutgoing("Cancelled on the other device");
    this.hub.dismissOutgoing();
  }

  /** Send the last batch again (after it failed or the connection broke). */
  retry(): void {
    this.hub.retryOutgoing();
  }

  dismiss(): void {
    this.hub.dismissOutgoing();
  }

  progress(): { sent: number; total: number } | null {
    const p = this.hub.outgoingProgress();
    return p && { sent: p.done, total: p.total };
  }

  // ---- receiving (PC → phone) ------------------------------------------------

  acceptIncoming(): void {
    const transferId = this.getSnapshot().incoming?.manifest.transferId;
    if (!transferId) return;
    // Files from an earlier batch that weren't saved yet stay available: add to them.
    this.hub.accept(
      { kind: "keep" },
      stagingSinkFactory(transferId, (_entry, file) => {
        this.set({ received: [...this.getSnapshot().received, file] });
      }),
    );
  }

  declineIncoming(): void {
    this.hub.decline("Declined on the other device");
    this.hub.dismissIncoming();
  }

  cancelIncoming(): void {
    this.hub.cancelIncoming("Cancelled on the other device");
    this.dismissIncoming();
  }

  dismissIncoming(): void {
    this.hub.dismissIncoming();
    this.set({ received: [] });
  }

  incomingProgress(): { done: number; total: number } | null {
    const p = this.hub.incomingProgress();
    return p && { done: p.received, total: p.total };
  }

  // ---- connection ------------------------------------------------------------

  /** Unpair from the PC on purpose. It goes back to showing a fresh QR code. */
  disconnect(): void {
    this.signaling?.send({ kind: "bye" });
    this.end("Disconnected");
  }

  /** Try to reach the PC again right now (instead of waiting for the next automatic attempt). */
  retryConnection(): void {
    this.set({ phase: "connecting" });
    this.signaling?.wake();
    void this.peer?.start(true);
  }

  /** Test hook: the network path breaks while the connection object survives (choppy Wi‑Fi). */
  simulateBlip(): void {
    this.peer?.simulateBlip();
  }

  /** Diagnostics: how often the link was rebuilt vs repaired in place. */
  linkStats(): { negotiations: number; iceRestarts: number } | null {
    return this.peer ? { ...this.peer.stats } : null;
  }

  /** Test hook: behave as if the phone locked (both connections die) and then woke up. */
  simulateDrop(): void {
    this.peer?.simulateDrop();
    this.signaling?.simulateDrop();
  }

  dispose(): void {
    this.disposed = true;
    this.stopPathWatch?.();
    this.clearNudge();
    this.stopRetrying();
    document.removeEventListener("visibilitychange", this.onVisibility);
    window.removeEventListener("pageshow", this.onVisibility);
    window.removeEventListener("online", this.onVisibility);
    window.removeEventListener("online", this.onNetwork);
    window.removeEventListener("offline", this.onNetwork);
    this.hub.endAll("The other device closed the page");
    this.hub.dispose();
    this.peer?.close();
    this.signaling?.close();
  }

  // ---------------------------------------------------------------------------

  private readonly onNetwork = (): void => {
    this.set({ offline: !navigator.onLine });
  };

  private readonly onVisibility = (): void => {
    if (document.visibilityState !== "visible") return;
    this.signaling?.wake();
    if (!this.peer?.openChannel && this.signaling?.isOpen) this.scheduleNudge();
  };

  private sayHello(): void {
    this.signaling?.send({ kind: "hello", device: deviceName() });
  }

  /** The pairing is over for good: stop everything and forget the room. */
  private end(message: string): void {
    // Keep finished transfers on screen (e.g. received files still waiting to be saved).
    const out = this.hub.outgoing;
    if (out && !out.isFinished) out.cancel(message);
    const inc = this.hub.incoming;
    if (inc && !inc.isFinished) inc.reject(message);
    guestRoom.save(this.roomId, null);
    this.clearNudge();
    this.stopRetrying();
    this.peer?.close();
    this.signaling?.close();
    this.set({ phase: "ended", error: message });
  }

  private scheduleNudge(): void {
    this.clearNudge();
    this.nudgeTimer = setTimeout(() => {
      this.nudgeTimer = null;
      if (!this.peer?.openChannel) void this.peer?.start(); // answerer: asks the PC to re-offer
    }, RESTART_NUDGE_MS);
  }

  private clearNudge(): void {
    if (this.nudgeTimer !== null) clearTimeout(this.nudgeTimer);
    this.nudgeTimer = null;
  }

  private onPeerState(state: PeerState): void {
    const phase = this.getSnapshot().phase;
    this.stopPathWatch?.();
    this.stopPathWatch = null;
    if (state === "connected") {
      this.stopRetrying();
      this.set({ phase: "connected", error: null });
      this.stopPathWatch = watchPath(() => this.peer, (path) => this.set({ path }));
      return;
    }
    this.set({ path: null });
    if (state === "blocked") this.set({ phase: "blocked" });
    else if (state === "disconnected" && this.roomLost) {
      this.end("Lost contact with the other device");
    } else if (state === "disconnected" && phase !== "ended" && phase !== "joining") {
      this.set({ phase: "reconnecting" });
      this.keepRetrying();
    }
  }

  /**
   * Until the link is back: wake the signaling socket (it also retries by itself) and
   * ask the PC for a fresh connection. Not needed while an in-place repair is running
   * (the channel is still open then).
   */
  private keepRetrying(): void {
    if (this.retryTimer !== null) return;
    this.retryTimer = setInterval(() => {
      if (this.disposed || this.getSnapshot().phase === "ended") return this.stopRetrying();
      this.signaling?.wake();
      if (!this.peer?.openChannel && this.signaling?.isOpen) void this.peer?.start();
    }, RETRY_EVERY_MS);
  }

  private stopRetrying(): void {
    if (this.retryTimer !== null) clearInterval(this.retryTimer);
    this.retryTimer = null;
  }
}
