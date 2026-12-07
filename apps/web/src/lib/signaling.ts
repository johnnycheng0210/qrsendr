/**
 * WebSocket client for the signaling server. Reconnects on its own after a
 * drop (with the room token, so it gets its old seat back) until it's told the
 * room is gone or `close()` is called.
 */

export type ServerMessage =
  | { type: "created"; roomId: string; token: string; ttlMs: number }
  | { type: "joined"; roomId: string; token: string }
  /** `paired`: a phone joined this room before, so its QR code is used up until reopened. */
  | { type: "reconnected"; role: "host" | "guest"; peerPresent: boolean; paired: boolean }
  /** `newDevice`: a fresh join (possibly a different device), not a reconnect. */
  | { type: "peer-joined"; newDevice: boolean }
  | { type: "reopened" }
  | { type: "peer-left" }
  | { type: "signal"; data: SignalData }
  | { type: "expired" }
  | { type: "pong" }
  | { type: "error"; code: string; message: string };

/** Opaque to the server; see peer.ts. */
export type SignalData = Record<string, unknown>;

export type SignalingStatus = "connecting" | "open" | "reconnecting" | "closed";

export type SignalingIntent = { kind: "create" } | { kind: "join"; roomId: string };

/** Errors after which reconnecting is pointless. */
const FATAL_CODES = new Set(["room-not-found", "room-taken", "forbidden", "server-full"]);
const BACKOFF_MS = [250, 500, 1000, 2000, 4000];
/**
 * Keepalive: proxies close WebSockets that carry no traffic for a while (Cloudflare's
 * is about 100 s). The server answers at the edge without waking the room.
 */
const KEEPALIVE_MS = 25_000;
const PING = '{"type":"ping"}';

export interface RoomCredentials {
  roomId: string;
  token: string;
}

export interface SignalingHandlers {
  onMessage(message: ServerMessage): void;
  /** Credentials changed (new room joined/created), or `null` when they stopped working. */
  onCredentials?(credentials: RoomCredentials | null): void;
  onStatus?(status: SignalingStatus): void;
  /** The room is unusable (expired, unknown, taken). No more reconnects. */
  onFatal(code: string, message: string): void;
}

export class SignalingClient {
  private ws: WebSocket | null = null;
  private roomId: string | null = null;
  private token: string | null = null;
  private attempt = 0;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private keepalive: ReturnType<typeof setInterval> | null = null;
  private closed = false;
  private _status: SignalingStatus = "connecting";
  /** True while trying credentials saved by an earlier page load; they may be stale. */
  private tryingSaved = false;

  constructor(
    private readonly url: string,
    private readonly intent: SignalingIntent,
    private readonly handlers: SignalingHandlers,
    /** Credentials from an earlier load of this page (e.g. it was reloaded): rejoin that room. */
    saved?: RoomCredentials | null,
  ) {
    if (saved) {
      this.roomId = saved.roomId;
      this.token = saved.token;
      this.tryingSaved = true;
    }
    this.connect();
  }

  get status(): SignalingStatus {
    return this._status;
  }

  get isOpen(): boolean {
    return this.ws?.readyState === WebSocket.OPEN;
  }

  get room(): string | null {
    return this.roomId;
  }

  send(data: SignalData): boolean {
    if (!this.isOpen) return false;
    this.ws!.send(JSON.stringify({ type: "signal", data }));
    return true;
  }

  /** PC only: let the next device that scans the QR code (re)pair, replacing the current one. */
  reopen(): boolean {
    if (!this.isOpen) return false;
    this.ws!.send(JSON.stringify({ type: "reopen" }));
    return true;
  }

  /** Reconnect immediately if the socket is down (e.g. the phone just woke up). */
  wake(): void {
    if (this.closed || this.ws?.readyState === WebSocket.OPEN || this.ws?.readyState === WebSocket.CONNECTING) return;
    this.clearRetry();
    this.attempt = 0;
    this.connect();
  }

  /** Drop the socket as if the network failed; it reconnects by itself. Test hook. */
  simulateDrop(): void {
    this.ws?.close();
  }

  close(): void {
    this.closed = true;
    this.clearRetry();
    this.stopKeepalive();
    this.ws?.close(1000);
    this.ws = null;
    this.setStatus("closed");
  }

  /**
   * The server routes each connection to its room by the URL, so the room goes in it:
   * `?room=<id>` to reconnect or join; none to open a new room.
   */
  private urlFor(): string {
    const room = this.roomId ?? (this.intent.kind === "join" ? this.intent.roomId : null);
    return room ? `${this.url}?room=${encodeURIComponent(room)}` : this.url;
  }

  private connect(): void {
    const ws = new WebSocket(this.urlFor());
    this.ws = ws;
    this.setStatus(this.roomId ? "reconnecting" : "connecting");
    ws.onopen = () => {
      this.attempt = 0;
      this.setStatus("open");
      this.stopKeepalive();
      this.keepalive = setInterval(() => ws.readyState === WebSocket.OPEN && ws.send(PING), KEEPALIVE_MS);
      if (this.roomId && this.token) {
        ws.send(JSON.stringify({ type: "reconnect", roomId: this.roomId, token: this.token }));
      } else {
        this.sendIntent(ws);
      }
    };
    ws.onmessage = (event) => {
      let message: ServerMessage;
      try {
        message = JSON.parse(String(event.data)) as ServerMessage;
      } catch {
        return;
      }
      if (message.type === "created" || message.type === "joined") {
        this.roomId = message.roomId;
        this.token = message.token;
        this.handlers.onCredentials?.({ roomId: message.roomId, token: message.token });
      }
      if (message.type === "pong") return;
      if (message.type === "reconnected") this.tryingSaved = false;
      if (message.type === "error" && FATAL_CODES.has(message.code) && this.tryingSaved) {
        // The saved room is gone (expired, or the server restarted): start over as if fresh,
        // on a new connection (this one belongs to the old room).
        this.tryingSaved = false;
        this.roomId = this.token = null;
        this.handlers.onCredentials?.(null);
        this.ws = null;
        ws.onclose = null;
        ws.close(1000);
        this.connect();
        return;
      }
      if (message.type === "error" && FATAL_CODES.has(message.code)) {
        this.fatal(message.code, message.message);
        return;
      }
      if (message.type === "expired") {
        this.fatal("expired", "This QR code expired.");
        return;
      }
      this.handlers.onMessage(message);
    };
    ws.onclose = () => {
      if (this.ws !== ws || this.closed) return;
      this.ws = null;
      this.stopKeepalive();
      this.scheduleRetry();
    };
  }

  private sendIntent(ws: WebSocket): void {
    ws.send(JSON.stringify(this.intent.kind === "create" ? { type: "create" } : { type: "join", roomId: this.intent.roomId }));
  }

  private scheduleRetry(): void {
    this.setStatus("reconnecting");
    const delay = BACKOFF_MS[Math.min(this.attempt++, BACKOFF_MS.length - 1)]!;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      if (!this.closed) this.connect();
    }, delay);
  }

  private stopKeepalive(): void {
    if (this.keepalive !== null) clearInterval(this.keepalive);
    this.keepalive = null;
  }

  private clearRetry(): void {
    if (this.retryTimer !== null) clearTimeout(this.retryTimer);
    this.retryTimer = null;
  }

  private fatal(code: string, message: string): void {
    this.close();
    this.handlers.onFatal(code, message);
  }

  private setStatus(status: SignalingStatus): void {
    if (status === this._status) return;
    this._status = status;
    this.handlers.onStatus?.(status);
  }
}

export function signalingUrl(): string {
  const scheme = location.protocol === "https:" ? "wss:" : "ws:";
  return `${scheme}//${location.host}/ws`;
}
