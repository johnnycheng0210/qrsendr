/**
 * Worker entry. Static files (the web app, SEO pages) never reach this code: the
 * assets config serves them from the edge. Only /ws, /api/* and /healthz do.
 *
 * /ws routing: a connection belongs to exactly one room, so the room id travels in
 * the URL and Cloudflare sends the socket straight to that room's Durable Object.
 *   /ws?room=<id>  join or reconnect: routed to the room named <id>
 *   /ws            open a new room: the Worker picks a fresh random id
 */
import { PING } from "./room.ts";
import { randomHex } from "./room-state.ts";

export { Room } from "./room.ts";

const ROOM_ID = /^[0-9a-f]{32}$/;
const DEFAULT_ICE = [{ urls: "stun:stun.l.google.com:19302" }];

/** Same policy as the static files (public/_headers). */
const SECURITY_HEADERS: Record<string, string> = {
  "content-security-policy":
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self' ws: wss:; worker-src 'self'; frame-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "x-frame-options": "DENY",
  "cross-origin-opener-policy": "same-origin",
  "cache-control": "no-store",
};

function respond(body: string, status: number, type = "text/plain; charset=utf-8"): Response {
  return new Response(body, { status, headers: { ...SECURITY_HEADERS, "content-type": type } });
}

const enabled = (flag: string | undefined) => String(flag ?? "on") !== "off";

function allowedOrigin(request: Request, env: Env): boolean {
  const allowed = String(env.ALLOWED_ORIGINS ?? "")
    .split(",")
    .map((o) => o.trim().replace(/\/$/, ""))
    .filter(Boolean);
  return allowed.length === 0 || allowed.includes(request.headers.get("origin") ?? "");
}

/**
 * A socket that answers with one error and closes, for links that can't be a room
 * (so no Durable Object is created for junk).
 */
function rejectSocket(code: string, message: string): Response {
  const { 0: client, 1: server } = new WebSocketPair();
  server.accept();
  server.addEventListener("message", (event) => {
    if (event.data === PING) return;
    server.send(JSON.stringify({ type: "error", code, message }));
  });
  return new Response(null, { status: 101, webSocket: client });
}

async function pairing(request: Request, env: Env, url: URL): Promise<Response> {
  if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") return respond("Expected a WebSocket", 426);
  if (!allowedOrigin(request, env)) return respond("origin not allowed", 403);
  const ip = request.headers.get("cf-connecting-ip") ?? "local";
  const limits = enabled(env.RATE_LIMITS);
  if (limits && !(await env.CONNECT_LIMITER.limit({ key: ip })).success) return respond("too many connections", 429);

  let roomId = url.searchParams.get("room");
  const headers = new Headers(request.headers);
  if (roomId !== null) {
    if (!ROOM_ID.test(roomId)) return rejectSocket("room-not-found", "This code has expired.");
    headers.set("x-intent", "room");
  } else {
    roomId = randomHex(16); // 128 random bits: unguessable, and names a brand-new object
    headers.set("x-intent", "create");
    if (limits && !(await env.CREATE_LIMITER.limit({ key: ip })).success) headers.set("x-create-limited", "1");
  }
  headers.set("x-room-id", roomId);
  const room = env.ROOMS.get(env.ROOMS.idFromName(roomId));
  return room.fetch(new Request(request.url, { headers }));
}

function clientConfig(env: Env): Response {
  let iceServers: unknown = DEFAULT_ICE;
  if (env.ICE_SERVERS) {
    try {
      const parsed: unknown = JSON.parse(String(env.ICE_SERVERS));
      if (Array.isArray(parsed)) iceServers = parsed;
    } catch {
      // keep the default
    }
  }
  const body = { iceServers, publicOrigin: null, roomTtlMs: Number(env.ROOM_TTL_MS) || 600_000 };
  return respond(JSON.stringify(body), 200, "application/json");
}

export default {
  async fetch(request, env): Promise<Response> {
    const url = new URL(request.url);
    switch (url.pathname) {
      case "/ws":
        return pairing(request, env, url);
      case "/api/config":
        return clientConfig(env);
      case "/healthz":
        return respond("ok", 200);
      default:
        return env.ASSETS.fetch(request);
    }
  },
} satisfies ExportedHandler<Env>;
