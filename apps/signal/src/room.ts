/**
 * One pairing room = one Durable Object, holding the PC's and the phone's WebSockets.
 *
 * Uses the WebSocket Hibernation API: between messages the object can be evicted
 * from memory while both sockets stay connected, so an idle pairing costs nothing.
 * Everything needed after a wake-up lives in storage (the room record) or on the
 * socket itself (its attachment). Keepalive pings are answered by Cloudflare without
 * waking the object at all.
 *
 * Wire format: JSON text frames, identical to the original Rust server (see
 * docs/protocol.md). The server never looks inside `signal` payloads.
 */
import { DurableObject } from "cloudflare:workers";
import * as rules from "./room-state.ts";
import type { Role, RoomError, RoomRecord } from "./room-state.ts";

/** Max text frame accepted. SDP offers are a few KB; this leaves headroom. */
const MAX_MESSAGE_BYTES = 64 * 1024;
/** Token bucket per connection: sustained messages/second and burst. */
const RATE_PER_SEC = 20;
const RATE_BURST = 100;
/** App-level keepalive, answered at the edge without waking the object. */
export const PING = '{"type":"ping"}';
export const PONG = '{"type":"pong"}';

/** Stored on each socket; survives hibernation. */
interface Attachment {
  conn: string;
  /** The room this socket was routed to (its Durable Object's name). */
  roomId: string;
  role: Role | null;
  /** Routed here to open a new room (no room in the URL). */
  mayCreate: boolean;
  /** This address already opened too many codes this minute. */
  createLimited: boolean;
  tokens: number;
  last: number;
}

type ClientMessage =
  | { type: "create" }
  | { type: "join"; roomId: string }
  | { type: "reconnect"; roomId: string; token: string }
  | { type: "reopen" }
  | { type: "signal"; data: unknown };

function parse(text: string): ClientMessage | null {
  let m: unknown;
  try {
    m = JSON.parse(text);
  } catch {
    return null;
  }
  if (!m || typeof m !== "object" || Array.isArray(m)) return null;
  const o = m as Record<string, unknown>;
  switch (o.type) {
    case "create":
    case "reopen":
      return { type: o.type };
    case "join":
      return typeof o.roomId === "string" ? { type: "join", roomId: o.roomId } : null;
    case "reconnect":
      return typeof o.roomId === "string" && typeof o.token === "string" ? { type: "reconnect", roomId: o.roomId, token: o.token } : null;
    case "signal":
      return "data" in o ? { type: "signal", data: o.data } : null;
    default:
      return null;
  }
}

export class Room extends DurableObject<Env> {
  private room: RoomRecord | null = null;
  private readonly ttlMs: number;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.ttlMs = Number(env.ROOM_TTL_MS) || 600_000;
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair(PING, PONG));
    // Runs on first use and after every wake from hibernation.
    void ctx.blockConcurrencyWhile(async () => {
      this.room = (await ctx.storage.get<RoomRecord>("room")) ?? null;
    });
  }

  /** The Worker forwards a WebSocket upgrade here (see index.ts). */
  override async fetch(request: Request): Promise<Response> {
    const roomId = request.headers.get("x-room-id") ?? "";
    const { 0: client, 1: server } = new WebSocketPair();
    const conn = rules.randomHex(8);
    this.ctx.acceptWebSocket(server, [conn]);
    const attachment: Attachment = {
      conn,
      roomId,
      role: null,
      mayCreate: request.headers.get("x-intent") === "create",
      createLimited: request.headers.get("x-create-limited") === "1",
      tokens: RATE_BURST,
      last: Date.now(),
    };
    server.serializeAttachment(attachment);
    return new Response(null, { status: 101, webSocket: client });
  }

  override async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    const a = ws.deserializeAttachment() as Attachment;
    if (typeof message !== "string") return this.error(ws, "bad-message", "Binary frames are not supported.");
    if (message.length > MAX_MESSAGE_BYTES) return ws.close(1009, "message too big");
    // Token bucket (the attachment carries it across hibernation).
    const now = Date.now();
    a.tokens = Math.min(RATE_BURST, a.tokens + ((now - a.last) / 1000) * RATE_PER_SEC);
    a.last = now;
    if (a.tokens < 1) return ws.close(4000, "rate limited");
    a.tokens -= 1;
    ws.serializeAttachment(a);

    const msg = parse(message);
    if (!msg) return this.error(ws, "bad-message", "Unrecognised message.");
    switch (msg.type) {
      case "signal":
        return this.relay(ws, a, msg.data);
      case "reopen":
        return this.onReopen(ws, a, now);
      default:
        if (a.role) return this.error(ws, "already-in-room", "This connection is already in a room.");
        if (msg.type === "create") return this.onCreate(ws, a, now);
        if (msg.type === "join") return this.onJoin(ws, a, msg.roomId, now);
        return this.onReconnect(ws, a, msg.roomId, msg.token, now);
    }
  }

  override async webSocketClose(ws: WebSocket, code: number): Promise<void> {
    await this.leave(ws);
    try {
      ws.close(code === 1005 || code === 1006 ? 1000 : code, "bye");
    } catch {
      // already closed
    }
  }

  override async webSocketError(ws: WebSocket): Promise<void> {
    await this.leave(ws);
  }

  /** Expiry: tell a host whose code was never scanned, and forget abandoned rooms. */
  override async alarm(): Promise<void> {
    const room = this.room;
    if (!room) return;
    const verdict = rules.sweep(room, Date.now());
    if (verdict === "not-yet") return void (await this.ctx.storage.setAlarm(room.expiresAt));
    if (verdict === "keep") return void (await this.ctx.storage.setAlarm(Date.now() + this.ttlMs));
    if (verdict === "expire-unjoined") {
      const host = this.socket(room.host.conn);
      if (host) {
        this.send(host, { type: "expired" });
        host.close(4000, "room expired");
      }
    }
    this.room = null;
    await this.ctx.storage.deleteAll();
  }

  // ---- messages ---------------------------------------------------------------

  private async onCreate(ws: WebSocket, a: Attachment, now: number): Promise<void> {
    // Only a socket the Worker routed here to open this (fresh) room may create it.
    if (!a.mayCreate || this.room) return this.error(ws, "bad-message", "Unrecognised message.");
    if (a.createLimited) return this.error(ws, "rate-limited", "Too many codes from this network. Try again in a minute.");
    const { room, token } = rules.create(a.conn, now, this.ttlMs);
    this.room = room;
    a.role = "host";
    ws.serializeAttachment(a);
    await this.save();
    this.send(ws, { type: "created", roomId: a.roomId, token, ttlMs: this.ttlMs });
  }

  private async onJoin(ws: WebSocket, a: Attachment, roomId: string, now: number): Promise<void> {
    if (roomId !== a.roomId) return this.roomError(ws, "room-not-found");
    const r = rules.join(this.room, a.conn, now, this.ttlMs);
    if (!r.ok) return this.roomError(ws, r.error);
    a.role = "guest";
    ws.serializeAttachment(a);
    await this.save();
    this.socket(r.value.replaced)?.close(4000, "another device joined");
    this.send(ws, { type: "joined", roomId, token: r.value.token });
    const host = this.socket(r.value.host);
    if (host) this.send(host, { type: "peer-joined", newDevice: true });
  }

  private async onReconnect(ws: WebSocket, a: Attachment, roomId: string, token: string, now: number): Promise<void> {
    if (roomId !== a.roomId) return this.roomError(ws, "room-not-found");
    const r = rules.reconnect(this.room, token, a.conn, now, this.ttlMs);
    if (!r.ok) return this.roomError(ws, r.error);
    a.role = r.value.role;
    ws.serializeAttachment(a);
    await this.save();
    this.socket(r.value.replaced)?.close(4000, "replaced by a newer connection");
    this.send(ws, { type: "reconnected", role: r.value.role, peerPresent: r.value.peer !== null, paired: r.value.paired });
    const peer = this.socket(r.value.peer);
    if (peer) this.send(peer, { type: "peer-joined", newDevice: false });
  }

  private async onReopen(ws: WebSocket, a: Attachment, now: number): Promise<void> {
    if (a.role !== "host") return this.error(ws, "not-host", "Only the PC can show its code again.");
    const r = rules.reopen(this.room, a.conn, now, this.ttlMs);
    if (!r.ok) return this.roomError(ws, r.error);
    await this.save();
    this.send(ws, { type: "reopened" });
  }

  /** Relay a signal to the other device. Not persisted: the hot path stays in memory. */
  private relay(ws: WebSocket, a: Attachment, data: unknown): void {
    if (!a.role) return this.error(ws, "not-in-room", "Join a room first.");
    const peer = this.room && rules.holds(this.room, a.role, a.conn) ? this.socket(rules.peerOf(this.room, a.role)) : null;
    if (!peer) return this.error(ws, "peer-absent", "The other device is not connected.");
    this.send(peer, { type: "signal", data });
  }

  private async leave(ws: WebSocket): Promise<void> {
    const a = ws.deserializeAttachment() as Attachment | null;
    if (!a?.role) return;
    const left = rules.leave(this.room, a.role, a.conn, Date.now(), this.ttlMs);
    a.role = null;
    ws.serializeAttachment(a);
    if (!left) return; // a replaced, stale connection
    await this.save();
    const peer = this.socket(left.peer);
    if (peer) this.send(peer, { type: "peer-left" });
  }

  // ---- helpers ----------------------------------------------------------------

  private async save(): Promise<void> {
    if (!this.room) return;
    await this.ctx.storage.put("room", this.room);
    await this.ctx.storage.setAlarm(this.room.expiresAt);
  }

  private socket(conn: string | null): WebSocket | null {
    if (!conn) return null;
    return this.ctx.getWebSockets(conn)[0] ?? null;
  }

  private send(ws: WebSocket, message: object): void {
    try {
      ws.send(JSON.stringify(message));
    } catch {
      // The socket is closing; its close handler cleans up.
    }
  }

  private error(ws: WebSocket, code: string, message: string): void {
    this.send(ws, { type: "error", code, message });
  }

  private roomError(ws: WebSocket, code: RoomError): void {
    this.error(ws, code, rules.ERROR_MESSAGES[code]);
  }
}
