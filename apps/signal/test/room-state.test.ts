import { describe, expect, it } from "vitest";
import { create, holds, isLive, join, leave, peerOf, reconnect, reopen, safeEqual, sweep, type RoomRecord } from "../src/room-state.ts";

const TTL = 600_000;
const now = 1_000_000;
const value = <T>(r: { ok: true; value: T } | { ok: false; error: string }): T => {
  if (!r.ok) throw new Error(`expected ok, got ${r.error}`);
  return r.value;
};
const error = (r: { ok: boolean; error?: string }) => (r.ok ? "ok" : r.error);

function paired(): { room: RoomRecord; hostToken: string; guestToken: string } {
  const { room, token: hostToken } = create("h", now, TTL);
  const guestToken = value(join(room, "g", now, TTL)).token;
  return { room, hostToken, guestToken };
}

describe("room rules", () => {
  it("create issues 128-bit tokens and seats the host", () => {
    const a = create("h1", now, TTL);
    const b = create("h2", now, TTL);
    expect(a.token).toMatch(/^[0-9a-f]{32}$/);
    expect(a.token).not.toBe(b.token);
    expect(a.room.host.conn).toBe("h1");
    expect(a.room.expiresAt).toBe(now + TTL);
  });

  it("join pairs once and returns the host", () => {
    const { room } = create("host", now, TTL);
    const joined = value(join(room, "guest", now, TTL));
    expect(joined.token).toMatch(/^[0-9a-f]{32}$/);
    expect(joined.host).toBe("host");
    expect(joined.replaced).toBeNull();
    expect(error(join(room, "intruder", now, TTL))).toBe("room-taken");
  });

  it("joining a missing or expired room fails", () => {
    expect(error(join(null, "g", now, TTL))).toBe("room-not-found");
    const { room } = create("h", now, TTL);
    expect(error(join(room, "g", now + TTL, TTL))).toBe("room-not-found");
  });

  it("an unjoined room expires and reports its host", () => {
    const { room } = create("host", now, TTL);
    expect(sweep(room, now + TTL - 1)).toBe("not-yet");
    expect(sweep(room, now + TTL)).toBe("expire-unjoined");
  });

  it("a paired room survives while connected and goes when abandoned", () => {
    const { room } = paired();
    const later = now + 2 * TTL;
    expect(sweep(room, later)).toBe("keep");
    expect(isLive(room, later)).toBe(true);
    leave(room, "guest", "g", later, TTL);
    leave(room, "host", "h", later, TTL);
    expect(sweep(room, later + TTL - 1)).toBe("not-yet"); // grace period after the last disconnect
    expect(sweep(room, later + TTL)).toBe("delete");
    expect(isLive(room, later + TTL)).toBe(false);
  });

  it("a guest reconnects with its token and replaces a stale connection", () => {
    const { room, guestToken } = paired();
    const r = value(reconnect(room, guestToken, "g2", now, TTL));
    expect(r).toEqual({ role: "guest", paired: true, peer: "h", replaced: "g" });
    expect(leave(room, "guest", "g", now, TTL)).toBeNull(); // the stale one leaving changes nothing
    expect(peerOf(room, "host")).toBe("g2");
    expect(holds(room, "guest", "g")).toBe(false);
  });

  it("the host reconnects with its token", () => {
    const { room, hostToken } = paired();
    expect(leave(room, "host", "h", now, TTL)).toEqual({ peer: "g" });
    const r = value(reconnect(room, hostToken, "h2", now, TTL));
    expect(r).toEqual({ role: "host", paired: true, peer: "g", replaced: null });
  });

  it("a wrong token is forbidden", () => {
    const { room } = paired();
    expect(error(reconnect(room, "0".repeat(32), "x", now, TTL))).toBe("forbidden");
    expect(error(reconnect(room, "", "x", now, TTL))).toBe("forbidden");
  });

  it("peers are only the pair", () => {
    const { room } = create("h", now, TTL);
    expect(peerOf(room, "host")).toBeNull();
    join(room, "g", now, TTL);
    expect(peerOf(room, "host")).toBe("g");
    expect(peerOf(room, "guest")).toBe("h");
    expect(holds(room, "host", "zz")).toBe(false);
  });

  it("a reopened room lets one new device take over", () => {
    const { room } = paired();
    expect(error(join(room, "new", now, TTL))).toBe("room-taken");
    value(reopen(room, "h", now, TTL));
    const joined = value(join(room, "new", now, TTL));
    expect(joined).toMatchObject({ host: "h", replaced: "g" });
    expect(error(join(room, "third", now, TTL))).toBe("room-taken");
    expect(peerOf(room, "host")).toBe("new");
  });

  it("the original device returning withdraws a reopen", () => {
    const { room, guestToken } = paired();
    value(reopen(room, "h", now, TTL));
    value(reconnect(room, guestToken, "g2", now, TTL));
    expect(error(join(room, "other", now, TTL))).toBe("room-taken");
  });

  it("only the host's current connection can reopen", () => {
    const { room } = paired();
    expect(error(reopen(room, "g", now, TTL))).toBe("forbidden");
    expect(error(reopen(null, "h", now, TTL))).toBe("room-not-found");
  });

  it("safeEqual compares exactly", () => {
    expect(safeEqual("abc", "abc")).toBe(true);
    expect(safeEqual("abc", "abd")).toBe(false);
    expect(safeEqual("abc", "ab")).toBe(false);
  });

  it("random operation sequences keep the invariants", () => {
    // Seeded so a failure is reproducible.
    let seed = 42;
    const rand = (n: number) => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) % n);
    for (let run = 0; run < 300; run++) {
      let t = now;
      const { room, token: hostToken } = create("c0", t, TTL);
      const tokens: { role: "host" | "guest"; token: string }[] = [{ role: "host", token: hostToken }];
      let next = 1;
      for (let step = 0; step < 40; step++) {
        t += rand(3) * 1000;
        const conn = `c${next++}`;
        switch (rand(5)) {
          case 0: {
            const r = join(room, conn, t, TTL);
            if (r.ok) tokens.push({ role: "guest", token: r.value.token });
            break;
          }
          case 1: {
            const pick = tokens[rand(tokens.length)]!;
            const r = reconnect(room, pick.token, conn, t, TTL);
            // A token still valid always maps back to the role it was issued for.
            if (r.ok) expect(r.value.role).toBe(pick.role);
            break;
          }
          case 2:
            if (room.host.conn) reopen(room, room.host.conn, t, TTL);
            break;
          case 3: {
            const role = rand(2) ? "host" : "guest";
            const holder = role === "host" ? room.host.conn : room.guest?.conn;
            if (holder) leave(room, role, holder, t, TTL);
            break;
          }
          default:
            break;
        }
        // Invariants.
        if (room.guest) {
          expect(room.guest.token).not.toBe(room.host.token);
          if (room.host.conn && room.guest.conn) {
            expect(peerOf(room, "host")).toBe(room.guest.conn);
            expect(peerOf(room, "guest")).toBe(room.host.conn);
          }
        } else {
          expect(room.reopened).toBe(false); // only a paired room can be reopened
        }
        if (room.host.conn && room.guest?.conn) expect(room.host.conn).not.toBe(room.guest.conn);
      }
    }
  });
});
