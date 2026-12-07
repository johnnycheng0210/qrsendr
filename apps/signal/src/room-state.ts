/**
 * The rules of one pairing room, as pure functions over a plain record: no I/O
 * and no clock of their own (callers pass `now`), so they're unit-tested
 * deterministically. The Durable Object in room.ts stores the record and does the I/O.
 *
 * A room pairs exactly one host (the PC, which shows the QR code) with one guest
 * (the phone). It is single use: once a guest joins, nobody else can, until the
 * host reopens it. Either side can come back after a dropped connection by
 * presenting its secret token, which is how a phone resumes after it locks.
 */

export type Role = "host" | "guest";
export type RoomError = "room-not-found" | "room-taken" | "forbidden";

export const ERROR_MESSAGES: Record<RoomError, string> = {
  "room-not-found": "This code has expired.",
  "room-taken": "This code was already used.",
  forbidden: "This pairing has ended.",
};

/** `conn`: id of the connection currently holding the seat, or null while it's away. */
export interface Seat {
  token: string;
  conn: string | null;
}

export interface RoomRecord {
  host: Seat;
  guest: Seat | null;
  /** The host showed its QR code again: the next join may take over the guest seat. */
  reopened: boolean;
  expiresAt: number;
}

export type Result<T> = { ok: true; value: T } | { ok: false; error: RoomError };
const ok = <T>(value: T): Result<T> => ({ ok: true, value });
const err = <T>(error: RoomError): Result<T> => ({ ok: false, error });

export function randomHex(bytes: number): string {
  const buf = crypto.getRandomValues(new Uint8Array(bytes));
  let out = "";
  for (const b of buf) out += b.toString(16).padStart(2, "0");
  return out;
}

/** Constant-time string comparison (token checks). */
export function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

const seat = (room: RoomRecord, role: Role): Seat | null => (role === "host" ? room.host : room.guest);
const other = (role: Role): Role => (role === "host" ? "guest" : "host");

function anyoneConnected(room: RoomRecord): boolean {
  return room.host.conn !== null || (room.guest?.conn ?? null) !== null;
}

/** Usable: not expired, or paired with someone still connected (a long transfer never expires). */
export function isLive(room: RoomRecord | null, now: number): room is RoomRecord {
  return !!room && (now < room.expiresAt || (room.guest !== null && anyoneConnected(room)));
}

/** The connection on the other side of `role`, if any. */
export function peerOf(room: RoomRecord, role: Role): string | null {
  return seat(room, other(role))?.conn ?? null;
}

/** Open a new room hosted by `conn`. */
export function create(conn: string, now: number, ttlMs: number): { room: RoomRecord; token: string } {
  const token = randomHex(16);
  return { room: { host: { token, conn }, guest: null, reopened: false, expiresAt: now + ttlMs }, token };
}

/** A guest joins: the first one, or a new one after the host reopened the room. */
export function join(
  room: RoomRecord | null,
  conn: string,
  now: number,
  ttlMs: number,
): Result<{ token: string; host: string | null; replaced: string | null }> {
  if (!isLive(room, now)) return err("room-not-found");
  if (room.guest && !room.reopened) return err("room-taken");
  const token = randomHex(16);
  const replaced = room.guest?.conn ?? null;
  room.guest = { token, conn };
  room.reopened = false;
  room.expiresAt = now + ttlMs;
  return ok({ token, host: room.host.conn, replaced });
}

/**
 * The host shows its QR code again so a device can (re)pair by scanning it. The next
 * join replaces the current guest, whose token stops working. Withdrawn if the
 * current guest reconnects first.
 */
export function reopen(room: RoomRecord | null, conn: string, now: number, ttlMs: number): Result<null> {
  if (!room) return err("room-not-found");
  if (room.host.conn !== conn) return err("forbidden");
  room.reopened = room.guest !== null;
  room.expiresAt = Math.max(room.expiresAt, now + ttlMs);
  return ok(null);
}

/** Either side returns with its token after its connection dropped. */
export function reconnect(
  room: RoomRecord | null,
  token: string,
  conn: string,
  now: number,
  ttlMs: number,
): Result<{ role: Role; paired: boolean; peer: string | null; replaced: string | null }> {
  if (!isLive(room, now)) return err("room-not-found");
  let role: Role;
  if (safeEqual(room.host.token, token)) role = "host";
  else if (room.guest && safeEqual(room.guest.token, token)) role = "guest";
  else return err("forbidden");
  if (role === "guest") room.reopened = false; // the original device is back: withdraw the invitation
  const s = seat(room, role)!;
  const replaced = s.conn;
  s.conn = conn;
  room.expiresAt = now + ttlMs;
  return ok({ role, paired: room.guest !== null, peer: peerOf(room, role), replaced: replaced === conn ? null : replaced });
}

/** Whether `conn` still holds `role` (false for a stale connection that was replaced). */
export function holds(room: RoomRecord | null, role: Role, conn: string): boolean {
  return !!room && seat(room, role)?.conn === conn;
}

/** `conn` disconnected. Returns the peer to tell, if this connection still held the seat. */
export function leave(room: RoomRecord | null, role: Role, conn: string, now: number, ttlMs: number): { peer: string | null } | null {
  if (!room || !holds(room, role, conn)) return null;
  seat(room, role)!.conn = null;
  // A paired room gets a full TTL from the last disconnect to re-pair.
  if (room.guest) room.expiresAt = Math.max(room.expiresAt, now + ttlMs);
  return { peer: peerOf(room, role) };
}

/**
 * What to do with a room whose expiry time has passed:
 * `expire-unjoined`: nobody ever joined; tell the waiting host its code expired, then delete.
 * `delete`: paired, but nobody is connected any more.
 * `keep`: paired and someone is still connected (check again later).
 */
export function sweep(room: RoomRecord, now: number): "not-yet" | "expire-unjoined" | "delete" | "keep" {
  if (now < room.expiresAt) return "not-yet";
  if (!room.guest) return "expire-unjoined";
  return anyoneConnected(room) ? "keep" : "delete";
}
