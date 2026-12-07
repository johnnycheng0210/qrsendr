/**
 * Per-tab memory that survives a reload (sessionStorage), so an accidental
 * refresh rejoins the same room instead of needing a new QR scan. Closing the
 * tab forgets it. Every access is guarded: storage can be unavailable.
 */
import type { RoomCredentials } from "./signaling.ts";

function read<T>(key: string): T | null {
  try {
    const raw = sessionStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

function write(key: string, value: unknown): void {
  try {
    if (value === null) sessionStorage.removeItem(key);
    else sessionStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* private mode or quota: just don't remember */
  }
}

const HOST_KEY = "qrsendr:host";
const guestKey = (roomId: string) => `qrsendr:guest:${roomId}`;

export const hostRoom = {
  load: () => read<RoomCredentials>(HOST_KEY),
  save: (credentials: RoomCredentials | null) => write(HOST_KEY, credentials),
};

export const guestRoom = {
  load: (roomId: string) => {
    const saved = read<RoomCredentials>(guestKey(roomId));
    return saved?.roomId === roomId ? saved : null;
  },
  save: (roomId: string, credentials: RoomCredentials | null) => write(guestKey(roomId), credentials),
};

/** iPhone/iPad (Safari's quirks: photo conversion, settings paths). */
export function isApple(ua = navigator.userAgent, touch = navigator.maxTouchPoints > 1): boolean {
  return /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && touch);
}

/** A human name for this device, shown on the other side ("Connected to iPhone", "Send to Mac"). */
export function deviceName(ua = navigator.userAgent, touch = navigator.maxTouchPoints > 1): string {
  if (/iPhone/.test(ua)) return "iPhone";
  if (/iPad/.test(ua) || (/Macintosh/.test(ua) && touch)) return "iPad"; // iPadOS reports as a Mac
  if (/Android/.test(ua)) return /Mobile/.test(ua) ? "Android phone" : "Android tablet";
  if (/Windows/.test(ua)) return "Windows PC";
  if (/Macintosh/.test(ua)) return "Mac";
  if (/CrOS/.test(ua)) return "Chromebook";
  return "computer";
}

/** A phone or tablet: it usually scans the code (rather than showing one). */
export function isHandheld(ua = navigator.userAgent, touch = navigator.maxTouchPoints > 1): boolean {
  return /iPhone|iPad|iPod|Android/.test(ua) || (/Macintosh/.test(ua) && touch);
}
