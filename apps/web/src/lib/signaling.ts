/**
 * WebSocket client for the signaling server. Reconnects on its own after a
 * drop (with the room token, so it gets its old seat back) until it's told the
 * room is gone or `close()` is called.
 */

export type ServerMessage =
  | { type: "created"; roomId: string; token: string; ttlMs: number }
  | { type: "joined"; roomId: string; token: string }
  | { type: "reconnected"; role: "host" | "guest"; peerPresent: boolean }
  | { type: "peer-joined" }
  | { type: "peer-left" }
  | { type: "signal"; data: SignalData }
  | { type: "expired" }
  | { type: "error"; code: string; message: string };

/** Opaque to the server; see peer.ts. */
export type SignalData = Record<string, unknown>;

export type SignalingStatus = "connecting" | "open" | "reconnecting" | "closed";

export type SignalingIntent = { kind: "create" } | { kind: "join"; roomId: string };

/** Errors after which reconnecting is pointless. */
const FATAL_CODES = new Set(["room-not-found", "room-taken", "forbidden", "server-full"]);
const BACKOFF_MS = [250, 500, 1000, 2000, 4000];

export interface SignalingHandlers {
  onMessage(message: ServerMessage): void;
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
  private closed = false;
  private _status: SignalingStatus = "connecting";

  constructor(
    private readonly url: string,
    private readonly intent: SignalingIntent,
    private readonly handlers: SignalingHandlers,
  ) {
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
    this.ws?.close(1000);
    this.ws = null;
    this.setStatus("closed");
  }

  private connect(): void {
    const ws = new WebSocket(this.url);
    this.ws = ws;
    this.setStatus(this.roomId ? "reconnecting" : "connecting");
    ws.onopen = () => {
      this.attempt = 0;
      this.setStatus("open");
      if (this.roomId && this.token) {
        ws.send(JSON.stringify({ type: "reconnect", roomId: this.roomId, token: this.token }));
      } else if (this.intent.kind === "create") {
        ws.send(JSON.stringify({ type: "create" }));
      } else {
        ws.send(JSON.stringify({ type: "join", roomId: this.intent.roomId }));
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
      this.scheduleRetry();
    };
  }

  private scheduleRetry(): void {
    this.setStatus("reconnecting");
    const delay = BACKOFF_MS[Math.min(this.attempt++, BACKOFF_MS.length - 1)]!;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      if (!this.closed) this.connect();
    }, delay);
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
