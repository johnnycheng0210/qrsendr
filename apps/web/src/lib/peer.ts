/**
 * One WebRTC peer connection carrying one reliable, ordered data channel.
 *
 * The PC is the offerer: it creates the channel and sends the offer whenever
 * the phone (re)appears. The phone only answers. Every negotiation gets a fresh
 * RTCPeerConnection and a session id (`sid`), so late ICE candidates from an
 * older attempt are ignored instead of confusing the new one.
 */
import type { SignalData } from "./signaling.ts";

export type PeerRole = "offerer" | "answerer";
export type PeerState = "idle" | "connecting" | "connected" | "disconnected" | "blocked";

export interface PeerHandlers {
  sendSignal(data: SignalData): void;
  onChannelOpen(channel: RTCDataChannel): void;
  onChannelClose(): void;
  onStateChange(state: PeerState): void;
}

export interface PeerOptions {
  role: PeerRole;
  iceServers: RTCIceServer[];
  /** No direct connection within this long means the network blocks device-to-device traffic. */
  connectTimeoutMs?: number;
  /** How long a "disconnected" connection may recover on its own before we renegotiate. */
  disconnectGraceMs?: number;
}

type Signal =
  | { kind: "offer" | "answer"; sid: string; sdp: string }
  | { kind: "candidate"; sid: string; candidate: RTCIceCandidateInit | null }
  | { kind: "restart" };

const CHANNEL_LABEL = "pcdrop";

export class PeerLink {
  private pc: RTCPeerConnection | null = null;
  private channel: RTCDataChannel | null = null;
  private sid = "";
  private pendingCandidates: RTCIceCandidateInit[] = [];
  private connectTimer: ReturnType<typeof setTimeout> | null = null;
  private graceTimer: ReturnType<typeof setTimeout> | null = null;
  private _state: PeerState = "idle";
  private disposed = false;
  private readonly connectTimeoutMs: number;
  private readonly disconnectGraceMs: number;

  constructor(
    private readonly options: PeerOptions,
    private readonly handlers: PeerHandlers,
  ) {
    this.connectTimeoutMs = options.connectTimeoutMs ?? 15_000;
    this.disconnectGraceMs = options.disconnectGraceMs ?? 4_000;
  }

  get state(): PeerState {
    return this._state;
  }

  get openChannel(): RTCDataChannel | null {
    return this.channel?.readyState === "open" ? this.channel : null;
  }

  /** Largest message the remote end accepts, if the browser reports it. */
  get maxMessageSize(): number | null {
    const size = this.pc?.sctp?.maxMessageSize;
    return size && Number.isFinite(size) && size > 0 ? size : null;
  }

  /** Offerer: (re)negotiate from scratch. Answerer: ask the offerer to do so. */
  async start(): Promise<void> {
    if (this.disposed) return;
    if (this.options.role === "answerer") {
      this.handlers.sendSignal({ kind: "restart" });
      return;
    }
    const pc = this.reset();
    const channel = pc.createDataChannel(CHANNEL_LABEL, { ordered: true });
    this.bindChannel(channel);
    try {
      const offer = await pc.createOffer();
      if (pc !== this.pc) return;
      await pc.setLocalDescription(offer);
      if (pc !== this.pc) return;
      this.handlers.sendSignal({ kind: "offer", sid: this.sid, sdp: pc.localDescription!.sdp });
    } catch (err) {
      console.error("[pcdrop] creating offer failed", err);
      this.setState("disconnected");
    }
  }

  async handleSignal(data: SignalData): Promise<void> {
    if (this.disposed) return;
    const signal = data as Signal;
    try {
      switch (signal.kind) {
        case "restart":
          if (this.options.role === "offerer" && this._state !== "connected") await this.start();
          return;
        case "offer": {
          if (this.options.role !== "answerer") return;
          const pc = this.reset(signal.sid);
          await pc.setRemoteDescription({ type: "offer", sdp: signal.sdp });
          await this.flushCandidates(pc);
          const answer = await pc.createAnswer();
          if (pc !== this.pc) return;
          await pc.setLocalDescription(answer);
          if (pc !== this.pc) return;
          this.handlers.sendSignal({ kind: "answer", sid: this.sid, sdp: pc.localDescription!.sdp });
          return;
        }
        case "answer": {
          const pc = this.pc;
          if (this.options.role !== "offerer" || !pc || signal.sid !== this.sid) return;
          if (pc.signalingState !== "have-local-offer") return;
          await pc.setRemoteDescription({ type: "answer", sdp: signal.sdp });
          await this.flushCandidates(pc);
          return;
        }
        case "candidate": {
          const pc = this.pc;
          if (!pc || signal.sid !== this.sid || !signal.candidate) return;
          if (pc.remoteDescription) await pc.addIceCandidate(signal.candidate);
          else this.pendingCandidates.push(signal.candidate);
          return;
        }
        default:
          return;
      }
    } catch (err) {
      console.warn("[pcdrop] signal handling failed", err);
    }
  }

  /** Tear down the current connection (as if the network dropped). Test hook. */
  simulateDrop(): void {
    this.teardown();
    this.setState("disconnected");
  }

  close(): void {
    this.disposed = true;
    this.teardown();
    this.setState("idle");
  }

  private reset(sid = randomId()): RTCPeerConnection {
    this.teardown();
    this.sid = sid;
    const pc = new RTCPeerConnection({ iceServers: this.options.iceServers });
    this.pc = pc;
    this.setState("connecting");
    this.armConnectTimer();

    pc.onicecandidate = (event) => {
      if (pc !== this.pc) return;
      this.handlers.sendSignal({ kind: "candidate", sid: this.sid, candidate: event.candidate?.toJSON() ?? null });
    };
    pc.onconnectionstatechange = () => this.onConnectionState(pc);
    pc.oniceconnectionstatechange = () => this.onConnectionState(pc);
    pc.ondatachannel = (event) => {
      if (pc === this.pc && event.channel.label === CHANNEL_LABEL) this.bindChannel(event.channel);
    };
    return pc;
  }

  private bindChannel(channel: RTCDataChannel): void {
    channel.binaryType = "arraybuffer";
    this.channel = channel;
    channel.onopen = () => {
      if (channel !== this.channel) return;
      this.clearTimers();
      this.setState("connected");
      this.handlers.onChannelOpen(channel);
    };
    channel.onclose = () => {
      if (channel !== this.channel) return;
      this.channel = null;
      this.handlers.onChannelClose();
      if (this._state === "connected") this.setState("disconnected");
    };
    if (channel.readyState === "open") channel.onopen(new Event("open"));
  }

  private onConnectionState(pc: RTCPeerConnection): void {
    if (pc !== this.pc) return;
    // Safari doesn't implement connectionState everywhere; fall back to ICE state.
    const state = pc.connectionState ?? pc.iceConnectionState;
    const ice = pc.iceConnectionState;
    if (state === "failed" || ice === "failed") {
      this.restart();
    } else if (state === "disconnected" || ice === "disconnected") {
      if (this.graceTimer === null) {
        this.graceTimer = setTimeout(() => {
          this.graceTimer = null;
          if (pc === this.pc && (pc.iceConnectionState === "disconnected" || pc.iceConnectionState === "failed")) {
            this.restart();
          }
        }, this.disconnectGraceMs);
      }
    } else if (state === "connected" || ice === "connected" || ice === "completed") {
      if (this.graceTimer !== null) clearTimeout(this.graceTimer);
      this.graceTimer = null;
    }
  }

  /** Throw away the current connection and negotiate a new one. */
  restart(): void {
    this.teardown();
    this.setState("disconnected");
    // The offerer renegotiates; the answerer asks it to.
    void this.start();
  }

  private armConnectTimer(): void {
    if (this.connectTimer !== null) clearTimeout(this.connectTimer);
    this.connectTimer = setTimeout(() => {
      this.connectTimer = null;
      if (this.openChannel) return;
      const pc = this.pc;
      // Signaling completed (both sides exchanged descriptions) but no direct path was found.
      if (pc && pc.remoteDescription) this.setState("blocked");
    }, this.connectTimeoutMs);
  }

  private async flushCandidates(pc: RTCPeerConnection): Promise<void> {
    const candidates = this.pendingCandidates;
    this.pendingCandidates = [];
    for (const candidate of candidates) {
      try {
        await pc.addIceCandidate(candidate);
      } catch (err) {
        console.warn("[pcdrop] bad ICE candidate", err);
      }
    }
  }

  private teardown(): void {
    this.clearTimers();
    const channel = this.channel;
    const pc = this.pc;
    this.channel = null;
    this.pc = null;
    this.pendingCandidates = [];
    if (channel) {
      channel.onopen = channel.onclose = channel.onmessage = null;
      channel.close();
      this.handlers.onChannelClose();
    }
    if (pc) {
      pc.onicecandidate = pc.onconnectionstatechange = pc.oniceconnectionstatechange = pc.ondatachannel = null;
      pc.close();
    }
  }

  private clearTimers(): void {
    if (this.connectTimer !== null) clearTimeout(this.connectTimer);
    if (this.graceTimer !== null) clearTimeout(this.graceTimer);
    this.connectTimer = this.graceTimer = null;
  }

  private setState(state: PeerState): void {
    if (state === this._state) return;
    this._state = state;
    this.handlers.onStateChange(state);
  }
}

export function randomId(bytes = 8): string {
  const buf = crypto.getRandomValues(new Uint8Array(bytes));
  return Array.from(buf, (b) => b.toString(16).padStart(2, "0")).join("");
}
