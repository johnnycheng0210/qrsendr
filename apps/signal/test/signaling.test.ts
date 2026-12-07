/**
 * The Worker end to end: real WebSockets against `wrangler dev` (Cloudflare's local
 * runtime, workerd), covering the same ground as the original Rust server's tests.
 * Needs a built web app in ../web/dist (the assets directory).
 */
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const ORIGIN = "https://qrsendr.example";
const MAIN_PORT = 8821;
const SHORT_PORT = 8822;

/** One `wrangler dev` instance with the given vars. */
async function startWorker(port: number, vars: Record<string, string>): Promise<ChildProcess> {
  const args = ["exec", "wrangler", "dev", "--port", String(port), "--ip", "127.0.0.1", "--inspector-port", String(port + 100)];
  args.push("--persist-to", mkdtempSync(join(tmpdir(), "qrsendr-signal-")), "--show-interactive-dev-session=false", "--log-level", "error");
  for (const [k, v] of Object.entries(vars)) args.push("--var", `${k}:${v}`);
  const child = spawn("pnpm", args, { cwd: join(import.meta.dirname, ".."), env: { ...process.env, WRANGLER_SEND_METRICS: "false" }, stdio: "ignore" });
  for (let i = 0; i < 300; i++) {
    try {
      if ((await fetch(`http://127.0.0.1:${port}/healthz`)).ok) return child;
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  child.kill();
  throw new Error(`wrangler dev on :${port} didn't start`);
}

type Msg = Record<string, any>;

/** A WebSocket with an awaitable inbox. `{type: "__closed"}` marks the close. */
class Client {
  private inbox: Msg[] = [];
  private waiters: ((m: Msg) => void)[] = [];
  readonly ws: WebSocket;
  readonly opened: Promise<boolean>;

  constructor(port: number, query = "", origin = ORIGIN) {
    // Node's WebSocket (undici) accepts headers, so the Origin check can be exercised.
    this.ws = new WebSocket(`ws://127.0.0.1:${port}/ws${query}`, { headers: { origin } } as never);
    this.opened = new Promise((resolve) => {
      this.ws.addEventListener("open", () => resolve(true));
      this.ws.addEventListener("error", () => resolve(false));
    });
    this.ws.addEventListener("message", (e) => this.push(JSON.parse(String(e.data)) as Msg));
    this.ws.addEventListener("close", (e) => this.push({ type: "__closed", code: e.code, reason: e.reason }));
  }

  private push(m: Msg) {
    const w = this.waiters.shift();
    if (w) w(m);
    else this.inbox.push(m);
  }

  send(m: unknown) {
    this.ws.send(typeof m === "string" ? m : JSON.stringify(m));
  }

  recv(timeout = 3000): Promise<Msg> {
    const m = this.inbox.shift();
    if (m) return Promise.resolve(m);
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error("timed out waiting for a message")), timeout);
      this.waiters.push((x) => {
        clearTimeout(t);
        resolve(x);
      });
    });
  }

  close() {
    this.ws.close();
  }
}

async function connect(port: number, room?: string): Promise<Client> {
  const c = new Client(port, room ? `?room=${room}` : "");
  expect(await c.opened).toBe(true);
  return c;
}

async function pair(port = MAIN_PORT) {
  const host = await connect(port);
  host.send({ type: "create" });
  const created = await host.recv();
  expect(created.type).toBe("created");
  expect(created.roomId).toMatch(/^[0-9a-f]{32}$/);
  const room = created.roomId as string;
  const guest = await connect(port, room);
  guest.send({ type: "join", roomId: room });
  const joined = await guest.recv();
  expect(joined.type).toBe("joined");
  expect(await host.recv()).toEqual({ type: "peer-joined", newDevice: true });
  return { host, guest, room, hostToken: created.token as string, guestToken: joined.token as string, ttlMs: created.ttlMs };
}

let main: ChildProcess;
let short: ChildProcess;
beforeAll(async () => {
  [main, short] = await Promise.all([
    startWorker(MAIN_PORT, { ALLOWED_ORIGINS: ORIGIN }),
    startWorker(SHORT_PORT, { ALLOWED_ORIGINS: ORIGIN, ROOM_TTL_MS: "300", RATE_LIMITS: "off" }),
  ]);
}, 60_000);
afterAll(() => {
  main?.kill();
  short?.kill();
});

describe("pairing server (Worker + Durable Object)", () => {
  it("pairs and relays signals both ways", async () => {
    const { host, guest, ttlMs } = await pair();
    expect(ttlMs).toBe(600_000);
    const offer = { kind: "offer", sid: "s1", sdp: "v=0\r\n..." };
    host.send({ type: "signal", data: offer });
    expect(await guest.recv()).toEqual({ type: "signal", data: offer });
    const answer = { kind: "answer", sid: "s1", sdp: "v=0" };
    guest.send({ type: "signal", data: answer });
    expect(await host.recv()).toEqual({ type: "signal", data: answer });
  });

  it("rooms are single use", async () => {
    const { room } = await pair();
    const intruder = await connect(MAIN_PORT, room);
    intruder.send({ type: "join", roomId: room });
    expect((await intruder.recv()).code).toBe("room-taken");
  });

  it("unknown rooms and bad messages get errors", async () => {
    const ws = await connect(MAIN_PORT, "0".repeat(32));
    ws.send({ type: "join", roomId: "0".repeat(32) });
    expect((await ws.recv()).code).toBe("room-not-found");
    ws.send({ type: "what" });
    expect((await ws.recv()).code).toBe("bad-message");
    ws.send({ type: "signal", data: {} });
    expect((await ws.recv()).code).toBe("not-in-room");
    // A malformed room in the URL never reaches a Durable Object.
    const junk = await connect(MAIN_PORT, "not-a-room");
    junk.send({ type: "join", roomId: "not-a-room" });
    expect((await junk.recv()).code).toBe("room-not-found");
  });

  it("a join can't target a different room than its connection", async () => {
    const { room } = await pair();
    const other = await connect(MAIN_PORT, "f".repeat(32));
    other.send({ type: "join", roomId: room });
    expect((await other.recv()).code).toBe("room-not-found");
  });

  it("a guest disconnect notifies the host, and the guest can reconnect", async () => {
    const { host, guest, room, guestToken } = await pair();
    guest.close();
    expect((await host.recv()).type).toBe("peer-left");
    const back = await connect(MAIN_PORT, room);
    back.send({ type: "reconnect", roomId: room, token: guestToken });
    expect(await back.recv()).toEqual({ type: "reconnected", role: "guest", peerPresent: true, paired: true });
    expect((await host.recv()).type).toBe("peer-joined");
    back.send({ type: "signal", data: { kind: "restart" } });
    expect((await host.recv()).data.kind).toBe("restart");
  });

  it("a reconnect replaces a stale connection", async () => {
    const { host, guest: old, room, guestToken } = await pair();
    const fresh = await connect(MAIN_PORT, room);
    fresh.send({ type: "reconnect", roomId: room, token: guestToken });
    expect((await fresh.recv()).type).toBe("reconnected");
    expect((await old.recv()).type).toBe("__closed");
    expect((await host.recv()).type).toBe("peer-joined");
    host.send({ type: "signal", data: { n: 1 } });
    expect((await fresh.recv()).data.n).toBe(1);
  });

  it("the host can reconnect; a wrong token is refused", async () => {
    const { host, guest, room, hostToken } = await pair();
    host.close();
    expect((await guest.recv()).type).toBe("peer-left");
    const thief = await connect(MAIN_PORT, room);
    thief.send({ type: "reconnect", roomId: room, token: "f".repeat(32) });
    expect((await thief.recv()).code).toBe("forbidden");
    const back = await connect(MAIN_PORT, room);
    back.send({ type: "reconnect", roomId: room, token: hostToken });
    expect(await back.recv()).toEqual({ type: "reconnected", role: "host", peerPresent: true, paired: true });
    expect((await guest.recv()).type).toBe("peer-joined");
  });

  it("an unjoined room expires and its host is told", async () => {
    const host = await connect(SHORT_PORT);
    host.send({ type: "create" });
    const room = (await host.recv()).roomId as string;
    expect((await host.recv(5000)).type).toBe("expired");
    expect((await host.recv()).type).toBe("__closed");
    const guest = await connect(SHORT_PORT, room);
    guest.send({ type: "join", roomId: room });
    expect((await guest.recv()).code).toBe("room-not-found");
  });

  it("a paired room outlives its TTL while connected", async () => {
    const { host, guest } = await pair(SHORT_PORT);
    await new Promise((r) => setTimeout(r, 900)); // 3× the TTL
    host.send({ type: "signal", data: { still: "here" } });
    expect((await guest.recv()).data.still).toBe("here");
  });

  it("a connection holds only one room", async () => {
    const host = await connect(MAIN_PORT);
    host.send({ type: "create" });
    await host.recv();
    host.send({ type: "create" });
    expect((await host.recv()).code).toBe("already-in-room");
  });

  it("only a connection opened to create a room may create one", async () => {
    const ws = await connect(MAIN_PORT, "e".repeat(32));
    ws.send({ type: "create" });
    expect((await ws.recv()).code).toBe("bad-message");
  });

  it("a reopened room lets a rescanning phone take over", async () => {
    const { host, guest: oldPhone, room, guestToken } = await pair();
    host.send({ type: "reopen" });
    expect(await host.recv()).toEqual({ type: "reopened" });
    const phone = await connect(MAIN_PORT, room);
    phone.send({ type: "join", roomId: room });
    expect((await phone.recv()).type).toBe("joined");
    expect(await host.recv()).toEqual({ type: "peer-joined", newDevice: true });
    expect((await oldPhone.recv()).type).toBe("__closed");
    const again = await connect(MAIN_PORT, room);
    again.send({ type: "reconnect", roomId: room, token: guestToken });
    expect((await again.recv()).code).toBe("forbidden");
    host.send({ type: "signal", data: { n: 7 } });
    expect((await phone.recv()).data.n).toBe(7);
  });

  it("only the host may reopen", async () => {
    const { guest } = await pair();
    guest.send({ type: "reopen" });
    expect((await guest.recv()).code).toBe("not-host");
  });

  it("keepalive pings are answered", async () => {
    const { host } = await pair();
    host.send('{"type":"ping"}');
    expect(await host.recv()).toEqual({ type: "pong" });
  });

  it("oversized messages close the connection", async () => {
    const ws = await connect(MAIN_PORT);
    ws.send({ type: "signal", data: "x".repeat(200 * 1024) });
    expect((await ws.recv()).type).toBe("__closed");
  });

  it("floods are rate limited", async () => {
    const ws = await connect(MAIN_PORT);
    for (let i = 0; i < 300; i++) ws.send('{"type":"nope"}');
    let m: Msg;
    do m = await ws.recv(); while (m.type !== "__closed");
    expect(m.reason).toBe("rate limited");
  });

  it("refuses WebSockets from other origins", async () => {
    const bad = new Client(MAIN_PORT, "", "https://evil.example");
    expect(await bad.opened).toBe(false);
  });

  it("serves config, health and security headers", async () => {
    const res = await fetch(`http://127.0.0.1:${MAIN_PORT}/api/config`);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("referrer-policy")).toBe("no-referrer");
    expect(await res.json()).toEqual({ iceServers: [{ urls: "stun:stun.l.google.com:19302" }], publicOrigin: null, roomTtlMs: 600_000 });
    expect(await (await fetch(`http://127.0.0.1:${MAIN_PORT}/healthz`)).text()).toBe("ok");
    const page = await fetch(`http://127.0.0.1:${MAIN_PORT}/`);
    expect(page.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    expect(page.headers.get("permissions-policy")).toContain("camera=(self)");
    expect(page.headers.get("strict-transport-security")).toBe("max-age=31536000");
    expect(page.headers.get("x-robots-tag")).toBeNull();
    const pairingPage = await fetch(`http://127.0.0.1:${MAIN_PORT}/r/${"0".repeat(32)}`);
    expect(pairingPage.status).toBe(200); // the app (SPA fallback)
    expect(pairingPage.headers.get("x-robots-tag")).toContain("noindex");
  });

  // Last: it uses up this address's code allowance for the minute.
  it("limits how many codes one address opens per minute", async () => {
    let limited = false;
    for (let i = 0; i < 40 && !limited; i++) {
      const ws = await connect(MAIN_PORT);
      ws.send({ type: "create" });
      const m = await ws.recv();
      limited = m.code === "rate-limited";
      ws.close();
    }
    expect(limited).toBe(true);
  });
});
