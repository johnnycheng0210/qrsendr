/**
 * The phone side: joins the room from the QR code, answers the PC's WebRTC
 * offer, and sends files. Comes back by itself after the phone locks or Wi-Fi
 * blips, and continues the transfer where the PC says it left off.
 */
import {
  CHUNK_HEADER_BYTES,
  DEFAULT_CHUNK_SIZE,
  parseControl,
  ProtocolError,
  TransferSender,
  type FileSource,
  type SenderState,
} from "@pc-drop/protocol";
import { loadConfig } from "./config.ts";
import { PeerLink, watchPath, type PathInfo, randomId, type PeerState } from "./peer.ts";
import { deviceName, guestRoom } from "./persist.ts";
import { SignalingClient, signalingUrl, type SignalingStatus } from "./signaling.ts";
import { Store } from "./store.ts";

export type SenderPhase = "joining" | "connecting" | "connected" | "reconnecting" | "blocked" | "ended";

export interface SenderSnapshot {
  phase: SenderPhase;
  signaling: SignalingStatus;
  error: string | null;
  /** Route of the direct connection, while connected. */
  path: PathInfo | null;
  transfer: {
    transferId: string;
    files: { id: number; name: string; size: number; type: string }[];
    totalBytes: number;
    state: SenderState;
    detail?: string;
    startedAt: number;
    finishedAt: number | null;
  } | null;
}

/** If the PC hasn't re-offered this long after we're back, ask it to. */
const RESTART_NUDGE_MS = 1500;
/** After reconnecting mid-transfer, how long to wait for the PC to say where to resume. */
const RESUME_WAIT_MS = 5000;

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

export class SenderSession extends Store<SenderSnapshot> {
  private signaling: SignalingClient | null = null;
  private peer: PeerLink | null = null;
  private sender: TransferSender | null = null;
  private nudgeTimer: ReturnType<typeof setTimeout> | null = null;
  private resumeTimer: ReturnType<typeof setTimeout> | null = null;
  private disposed = false;
  private stopPathWatch: (() => void) | null = null;

  constructor(private readonly roomId: string) {
    super({ phase: "joining", signaling: "connecting", error: null, path: null, transfer: null });
  }

  async start(): Promise<void> {
    const config = await loadConfig();
    if (this.disposed) return;
    this.peer = new PeerLink(
      { role: "answerer", iceServers: config.iceServers },
      {
        sendSignal: (data) => this.signaling?.send(data),
        onChannelOpen: (channel) => this.onChannelOpen(channel),
        onChannelClose: () => this.sender?.detach(),
        onStateChange: (state) => this.onPeerState(state),
      },
    );
    this.signaling = new SignalingClient(signalingUrl(), { kind: "join", roomId: this.roomId }, {
      onCredentials: (credentials) => guestRoom.save(this.roomId, credentials),
      onStatus: (signaling) => {
        this.set({ signaling });
        if (signaling === "reconnecting" && this.getSnapshot().phase === "connected" && !this.peer?.openChannel) {
          this.set({ phase: "reconnecting" });
        }
      },
      onFatal: (_code, message) => {
        if (this.peer?.openChannel) return; // already connected directly; the room isn't needed
        this.set({ phase: "ended", error: message });
      },
      onMessage: (msg) => {
        switch (msg.type) {
          case "joined":
            this.set({ phase: "connecting" });
            this.sayHello();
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
            if (msg.data.kind === "bye") {
              this.end("Disconnected by the PC. To send more, scan the QR code on your PC again.");
              break;
            }
            this.clearNudge();
            void this.peer?.handleSignal(msg.data);
            break;
          default:
            break;
        }
      },
    }, guestRoom.load(this.roomId));
    document.addEventListener("visibilitychange", this.onVisibility);
    window.addEventListener("pageshow", this.onVisibility);
    window.addEventListener("online", this.onVisibility);
  }

  /** The files of the last transfer, so a failed one can be sent again. */
  private lastFiles: File[] = [];

  /** Send `files` to the PC (it will be asked to accept first). */
  send(files: File[]): void {
    if (files.length === 0 || (this.sender && !this.sender.isFinished)) return;
    this.lastFiles = files;
    const sources = files.map((file, i) => fileSource(i, file));
    const sender = new TransferSender({
      transferId: randomId(),
      files: sources,
      chunkSize: this.chunkSize(),
      onStateChange: (state, detail) => {
        if (sender !== this.sender) return;
        // A send failed but the channel still claims to be open: it's a zombie. Reconnect.
        if (state === "interrupted" && this.peer?.openChannel) this.peer.restart();
        const t = this.getSnapshot().transfer;
        const finished = state === "complete" || state === "failed" || state === "rejected";
        if (t) this.set({ transfer: { ...t, state, detail, finishedAt: finished ? performance.now() : null } });
      },
    });
    this.sender = sender;
    this.set({
      transfer: {
        transferId: sender.transferId,
        files: sources.map(({ id, name, size, type }) => ({ id, name, size, type })),
        totalBytes: sender.totalBytes,
        state: sender.state,
        startedAt: performance.now(),
        finishedAt: null,
      },
    });
    const channel = this.peer?.openChannel;
    if (channel) sender.attach(channel);
  }

  cancel(): void {
    this.sender?.cancel();
  }

  /** Send the last batch again (after it failed or the connection broke). */
  retry(): void {
    if (this.lastFiles.length === 0 || (this.sender && !this.sender.isFinished)) return;
    this.sender = null;
    this.send(this.lastFiles);
  }

  /** Unpair from the PC on purpose. It goes back to showing a fresh QR code. */
  disconnect(): void {
    this.signaling?.send({ kind: "bye" });
    this.end("Disconnected. To send more, scan the QR code on your PC again.");
  }

  dismiss(): void {
    if (this.sender && !this.sender.isFinished) return;
    this.sender = null;
    this.set({ transfer: null });
  }

  retryConnection(): void {
    this.set({ phase: "connecting" });
    void this.peer?.start();
  }

  progress(): { sent: number; total: number } | null {
    const s = this.sender;
    return s ? { sent: s.sentBytes, total: s.totalBytes } : null;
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
    this.clearResumeWait();
    document.removeEventListener("visibilitychange", this.onVisibility);
    window.removeEventListener("pageshow", this.onVisibility);
    window.removeEventListener("online", this.onVisibility);
    this.sender?.cancel("The phone closed PC Drop");
    this.peer?.close();
    this.signaling?.close();
  }

  // ---------------------------------------------------------------------------

  /** Payload size per chunk: 64 KiB unless the PC's browser accepts less per message. */
  private chunkSize(): number {
    const max = this.peer?.maxMessageSize;
    return max ? Math.min(DEFAULT_CHUNK_SIZE, max - CHUNK_HEADER_BYTES) : DEFAULT_CHUNK_SIZE;
  }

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
    this.sender?.cancel(message);
    guestRoom.save(this.roomId, null);
    this.clearNudge();
    this.clearResumeWait();
    this.peer?.close();
    this.signaling?.close();
    this.set({ phase: "ended", error: message });
  }

  private clearResumeWait(): void {
    if (this.resumeTimer !== null) clearTimeout(this.resumeTimer);
    this.resumeTimer = null;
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
      this.set({ phase: "connected", error: null });
      this.stopPathWatch = watchPath(() => this.peer, (path) => this.set({ path }));
      return;
    }
    this.set({ path: null });
    if (state === "blocked") this.set({ phase: "blocked" });
    else if (state === "disconnected" && phase !== "ended" && phase !== "joining") this.set({ phase: "reconnecting" });
  }

  private onChannelOpen(channel: RTCDataChannel): void {
    this.clearNudge();
    channel.onmessage = (event: MessageEvent<string | ArrayBuffer>) => {
      if (typeof event.data !== "string") return;
      try {
        this.sender?.handleControl(parseControl(event.data));
      } catch (err) {
        if (!(err instanceof ProtocolError)) throw err;
        console.warn("[pcdrop] protocol error from PC:", err.message);
      }
    };
    const sender = this.sender;
    sender?.attach(channel);
    // Mid-transfer, the PC answers a new channel with `resume`. If it doesn't, the PC page
    // was reloaded and no longer has this transfer: say so instead of waiting forever.
    this.clearResumeWait();
    if (sender?.state === "interrupted") {
      this.resumeTimer = setTimeout(() => {
        this.resumeTimer = null;
        if (sender === this.sender && sender.state === "interrupted") {
          sender.cancel("The PC was restarted, so this transfer stopped. Please send the files again.");
        }
      }, RESUME_WAIT_MS);
    }
  }
}
