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

/**
 * How the direct connection is routed. Websites can't read the Wi-Fi name, but the
 * candidate pair WebRTC selected says whether traffic stays on the local network.
 */
export interface PathInfo {
  /** `lan`: same local network. `internet`: via public addresses (different networks). `relay`: via a TURN server. */
  kind: "lan" | "internet" | "relay" | "unknown";
  rttMs: number | null;
}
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
  /** How long a "disconnected" connection may recover on its own before we repair it. */
  disconnectGraceMs?: number;
  /** How long an ICE restart may take before we rebuild the connection from scratch. */
  iceRestartTimeoutMs?: number;
}

type Signal =
  | { kind: "offer"; sid: string; sdp: string; iceRestart?: boolean }
  | { kind: "answer"; sid: string; sdp: string }
  /** Answerer → offerer: the network path broke; please ICE-restart the existing connection. */
  | { kind: "ice-restart" }
  /**
   * Answerer → offerer: please (re)connect. Soft requests (automatic retries) are ignored
   * while the offerer is already trying or has concluded the network is blocked; `force`
   * (the user asked) always starts over.
   */
  | { kind: "restart"; force?: boolean }
  | { kind: "candidate"; sid: string; candidate: RTCIceCandidateInit | null };

const CHANNEL_LABEL = "qrsendr";

export class PeerLink {
  private pc: RTCPeerConnection | null = null;
  private channel: RTCDataChannel | null = null;
  private sid = "";
  private pendingCandidates: RTCIceCandidateInit[] = [];
  private connectTimer: ReturnType<typeof setTimeout> | null = null;
  private graceTimer: ReturnType<typeof setTimeout> | null = null;
  private iceRestartTimer: ReturnType<typeof setTimeout> | null = null;
  private _state: PeerState = "idle";
  /** Counters for diagnostics and tests. */
  readonly stats = { negotiations: 0, iceRestarts: 0 };
  private disposed = false;
  private readonly connectTimeoutMs: number;
  private readonly disconnectGraceMs: number;
  private readonly iceRestartTimeoutMs: number;

  constructor(
    private readonly options: PeerOptions,
    private readonly handlers: PeerHandlers,
  ) {
    this.connectTimeoutMs = options.connectTimeoutMs ?? 15_000;
    this.disconnectGraceMs = options.disconnectGraceMs ?? 4_000;
    this.iceRestartTimeoutMs = options.iceRestartTimeoutMs ?? 8_000;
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

  /** Inspect the selected ICE candidate pair. `null` while not connected. */
  async getPath(): Promise<PathInfo | null> {
    const pc = this.pc;
    if (!pc || !this.openChannel) return null;
    const stats = await pc.getStats();
    let pair: (RTCIceCandidatePairStats & { localCandidateId?: string; remoteCandidateId?: string }) | undefined;
    stats.forEach((report) => {
      if (report.type === "transport" && report.selectedCandidatePairId) pair = stats.get(report.selectedCandidatePairId);
    });
    // Safari doesn't expose selectedCandidatePairId; fall back to the nominated, working pair.
    stats.forEach((report) => {
      if (!pair && report.type === "candidate-pair" && report.nominated && report.state === "succeeded") pair = report;
    });
    if (!pair) return { kind: "unknown", rttMs: null };
    const local = stats.get(pair.localCandidateId ?? "") as { candidateType?: string; address?: string } | undefined;
    const remote = stats.get(pair.remoteCandidateId ?? "") as { candidateType?: string; address?: string } | undefined;
    const rttMs = typeof pair.currentRoundTripTime === "number" ? Math.round(pair.currentRoundTripTime * 1000) : null;
    return { kind: classifyPath(local?.candidateType, remote?.candidateType, remote?.address), rttMs };
  }

  /**
   * Offerer: (re)negotiate from scratch. Answerer: ask the offerer to do so; `force` when
   * the user asked, so it interrupts an attempt in progress.
   */
  async start(force = false): Promise<void> {
    if (this.disposed) return;
    if (this.options.role === "answerer") {
      this.handlers.sendSignal(force ? { kind: "restart", force: true } : { kind: "restart" });
      return;
    }
    const pc = this.reset();
    this.stats.negotiations++;
    const channel = pc.createDataChannel(CHANNEL_LABEL, { ordered: true });
    this.bindChannel(channel);
    try {
      const offer = await pc.createOffer();
      if (pc !== this.pc) return;
      await pc.setLocalDescription(offer);
      if (pc !== this.pc) return;
      this.handlers.sendSignal({ kind: "offer", sid: this.sid, sdp: pc.localDescription!.sdp });
    } catch (err) {
      console.error("[qrsendr] creating offer failed", err);
      this.setState("disconnected");
    }
  }

  async handleSignal(data: SignalData): Promise<void> {
    if (this.disposed) return;
    const signal = data as Signal;
    try {
      switch (signal.kind) {
        case "restart": {
          if (this.options.role !== "offerer") return;
          if (this._state === "connected" && this.openChannel) return; // fine as it is
          const busy = this._state === "connecting" || this._state === "blocked";
          if (busy && !signal.force) return; // let the current attempt (or verdict) stand
          await this.start();
          return;
        }
        case "ice-restart": {
          if (this.options.role !== "offerer") return;
          const pc = this.pc;
          if (!pc || !this.openChannel) await this.start();
          else if (this.iceRestartTimer === null) this.recover();
          else await this.sendIceRestartOffer(pc);
          return;
        }
        case "offer": {
          if (this.options.role !== "answerer") return;
          const existing = this.pc;
          if (existing && signal.sid === this.sid && existing.signalingState === "stable") {
            // Renegotiation of the connection we already have (an ICE restart): keep it,
            // and with it the data channel and everything in flight.
            await existing.setRemoteDescription({ type: "offer", sdp: signal.sdp });
            const answer = await existing.createAnswer();
            if (existing !== this.pc) return;
            await existing.setLocalDescription(answer);
            this.handlers.sendSignal({ kind: "answer", sid: this.sid, sdp: existing.localDescription!.sdp });
            return;
          }
          if (signal.iceRestart) {
            // We no longer have that connection (e.g. this page reloaded): rebuild instead.
            this.handlers.sendSignal({ kind: "restart" });
            return;
          }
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
      console.warn("[qrsendr] signal handling failed", err);
    }
  }

  /** Behave as if the network path broke while the connection stayed up. Test hook. */
  simulateBlip(): void {
    this.recover();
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
      this.recover();
    } else if (state === "disconnected" || ice === "disconnected") {
      // Short blips (a choppy Wi‑Fi moment) usually heal by themselves; give them a moment.
      if (this.graceTimer === null) {
        this.graceTimer = setTimeout(() => {
          this.graceTimer = null;
          if (pc === this.pc && (pc.iceConnectionState === "disconnected" || pc.iceConnectionState === "failed")) {
            this.recover();
          }
        }, this.disconnectGraceMs);
      }
    } else if (ice === "connected" || ice === "completed") {
      if (this.graceTimer !== null) clearTimeout(this.graceTimer);
      if (this.iceRestartTimer !== null) clearTimeout(this.iceRestartTimer);
      this.graceTimer = this.iceRestartTimer = null;
      if (this.openChannel && this._state !== "connected") this.setState("connected"); // repaired in place
    }
  }

  /**
   * The network path is broken. First try to repair it in place with an ICE restart:
   * the connection, its data channel and every byte in flight survive, so transfers
   * just pause and continue. Only if that fails do we rebuild from scratch (and the
   * transfer protocol resumes from the last chunk received).
   */
  private recover(): void {
    const pc = this.pc;
    if (!pc || !this.openChannel) return this.restart();
    if (this.iceRestartTimer !== null) return; // already repairing
    this.setState("disconnected");
    this.stats.iceRestarts++;
    this.iceRestartTimer = setTimeout(() => {
      this.iceRestartTimer = null;
      if (pc === this.pc && pc.iceConnectionState !== "connected" && pc.iceConnectionState !== "completed") this.restart();
    }, this.iceRestartTimeoutMs);
    if (this.options.role === "offerer") void this.sendIceRestartOffer(pc);
    else this.handlers.sendSignal({ kind: "ice-restart" });
  }

  private async sendIceRestartOffer(pc: RTCPeerConnection): Promise<void> {
    try {
      if (pc.signalingState !== "stable") return; // an offer is already out
      pc.restartIce();
      const offer = await pc.createOffer({ iceRestart: true });
      if (pc !== this.pc) return;
      await pc.setLocalDescription(offer);
      if (pc !== this.pc) return;
      this.handlers.sendSignal({ kind: "offer", sid: this.sid, sdp: pc.localDescription!.sdp, iceRestart: true });
    } catch (err) {
      console.warn("[qrsendr] ICE restart failed; rebuilding the connection", err);
      if (pc === this.pc) this.restart();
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
      // Our offer was never answered (lost while the other side's socket was down): try again.
      else if (pc && this.options.role === "offerer") void this.start();
    }, this.connectTimeoutMs);
  }

  private async flushCandidates(pc: RTCPeerConnection): Promise<void> {
    const candidates = this.pendingCandidates;
    this.pendingCandidates = [];
    for (const candidate of candidates) {
      try {
        await pc.addIceCandidate(candidate);
      } catch (err) {
        console.warn("[qrsendr] bad ICE candidate", err);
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
    if (this.iceRestartTimer !== null) clearTimeout(this.iceRestartTimer);
    this.connectTimer = this.graceTimer = this.iceRestartTimer = null;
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

const PRIVATE_IPV4 = /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|127\.)/;

/** Classify a selected candidate pair. Exported for tests. */
export function classifyPath(localType?: string, remoteType?: string, remoteAddress?: string): PathInfo["kind"] {
  if (localType === "relay" || remoteType === "relay") return "relay";
  if (localType === "srflx" || remoteType === "srflx") return "internet";
  // Host/peer-reflexive on both ends means the packets never left the local network.
  // (Remote host addresses are often hidden behind mDNS names, hence the type check.)
  if (localType === "host" && (remoteType === "host" || remoteType === "prflx")) return "lan";
  if (remoteAddress && (PRIVATE_IPV4.test(remoteAddress) || remoteAddress.endsWith(".local") || remoteAddress.startsWith("fe80:"))) return "lan";
  return localType || remoteType ? "internet" : "unknown";
}

/** Poll `link.getPath()` while connected; calls `onPath` when it changes. Returns a stop function. */
export function watchPath(link: () => PeerLink | null, onPath: (path: PathInfo | null) => void, everyMs = 2000): () => void {
  let last = "";
  let stopped = false;
  const tick = async () => {
    const path = (await link()?.getPath().catch(() => null)) ?? null;
    const key = JSON.stringify(path);
    if (!stopped && key !== last) {
      last = key;
      onPath(path);
    }
  };
  void tick();
  const timer = setInterval(() => void tick(), everyMs);
  return () => {
    stopped = true;
    clearInterval(timer);
  };
}
