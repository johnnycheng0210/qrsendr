# QRsendr

Send photos and files between a phone (iPhone or Android) and a PC by scanning one QR code. No cable, no account, nothing to install.

**Private by design:** files go directly from one device to the other over your network, encrypted in transit. They never pass through or get stored on a server. The server only introduces the two devices. See [/privacy](apps/web/src/pages/PrivacyPage.tsx).

The PC opens the site and shows a QR code. The phone scans it, opens the page in its browser, and the two connect **directly over your Wi‑Fi** (WebRTC). Files can go either way: phone → PC and PC → phone.

```text
 Phone (Safari / Chrome)                                         PC (Chrome / Edge / Firefox)
 /r/<room> ── WebSocket /ws?room=<id> ──►  Cloudflare Worker  ◄── WebSocket /ws (new room) ── /
                                           └─ Durable Object "Room <id>" (both sockets)
      │                                                                                   ▲
      └─────────── WebRTC data channel, direct over the LAN (DTLS-encrypted) ─────────────┘
```

Everything runs on **Cloudflare**: one Worker serves the static site from the edge and routes each pairing to its own Durable Object, which holds the two WebSockets. Idle pairings hibernate, so they cost nothing.

## Develop

```bash
pnpm install
pnpm build          # the web app (apps/web/dist), which the Worker serves
pnpm dev:server     # the Worker in Cloudflare's local runtime on :8787 (wrangler dev)
pnpm dev            # Vite on :5173 with hot reload; proxies /ws and /api to :8787
```

Open http://localhost:5173. `pnpm dev:server` alone also serves the built site on http://localhost:8787.

To try it with a real phone before deploying, expose the local Worker over HTTPS with a tunnel (e.g. `cloudflared tunnel --url http://127.0.0.1:8787`) and build with that URL as `QRSENDR_SITE_URL`.

## Features

- One-scan pairing with a QR code. Rooms use a random 128-bit ID, work once, and expire after 10 minutes.
- Phone → PC and PC → phone, multiple photos, videos and files per transfer, byte for byte at original quality.
- Accept prompt on the receiving device before anything is written. Optional "always accept".
- Saving on the PC:
  - **Downloads**: several files arrive as one zip, with no "allow multiple downloads" prompt.
  - **A chosen folder** (Chrome / Edge, File System Access API): streamed to disk and remembered.
  - Existing files are never overwritten (`photo (1).jpg`).
- Saving on the phone: the share sheet (Save to Photos or Files).
- Large files: 64 KiB chunks with backpressure, read with `File.slice()`, so memory stays flat on both devices.
- Resume: if the phone locks or Wi‑Fi drops, both sides reconnect by themselves and continue where they stopped.
- A clear message, with a hotspot fallback, when a network blocks device-to-device traffic (guest Wi‑Fi).
- Encrypted in transit (WebRTC DTLS). No accounts, databases, analytics, or server-side file storage.

## Repository

```text
apps/web/            React + Vite app: PC (/) and phone (/r/:roomId) screens
  src/lib/           signaling client, WebRTC link, sessions, save backends
  seo/               landing pages, sitemap, robots (generated at build time)
  public/_headers    security and caching headers for the static files
  e2e/               Playwright suite (two real browsers per test)
  scripts/           smoke test (after a deploy) and the design-review screenshot tour
apps/signal/         Cloudflare Worker + Durable Object: pairing server, serves apps/web/dist
packages/protocol/   transfer protocol, pure TypeScript, no DOM APIs
docs/                protocol, deploy guide, state machines, launch test plan
```

## Tests

```bash
pnpm test        # builds the site, then Vitest: protocol, web helpers, room rules,
                 # and the Worker end to end over real WebSockets (wrangler dev)
pnpm test:e2e    # Playwright: two real browsers per test against the Worker (wrangler dev)
pnpm test:all    # typecheck + all of the above
pnpm --filter @qrsendr/web smoke https://your.domain   # after a deploy: headers, HTTPS, SEO, origin lock, real transfers both ways
node apps/web/scripts/tour.mjs …                      # screenshots of every screen for design review (see the file header)
```

The end-to-end suite pairs a Chromium "PC" with a Chromium, WebKit (iPhone stand-in) or Android-profile "phone", plus Firefox as the PC. It covers:
- pairing, including a real QR scan through a simulated camera
- transfers both ways, verified by hash
- every save path; decline and cancel
- resume after drops on either side
- the blocked-network screen; accessibility (WCAG AA); SEO
- a throughput and memory check

First run: `pnpm --filter @qrsendr/web exec playwright install chromium webkit firefox` (plus `install-deps` on Linux).

## Configuration

Worker variables, in `apps/signal/wrangler.jsonc` (override with `--var` or in the Cloudflare dashboard):

| Variable | Default | Purpose |
| --- | --- | --- |
| `ALLOWED_ORIGINS` | empty (any) | Comma-separated origins allowed to open `/ws`. Set to your site in production |
| `ROOM_TTL_MS` | `600000` | How long an unscanned QR code stays valid, and the grace period after a disconnect |
| `ICE_SERVERS` | one public STUN server | JSON `RTCIceServer[]` given to browsers |
| `RATE_LIMITS` | `on` | Per-address limits on new codes (30/min) and connections (120/min). `off` only for tests |

Build-time: `QRSENDR_SITE_URL=https://your.domain` sets canonical links, the sitemap and social previews.

## Search (SEO)

- `/` carries structured data (WebApplication + FAQ) and a short FAQ that's readable without JavaScript.
- Landing pages, one per search intent, are generated as static HTML from `apps/web/seo/pages.ts`: `/airdrop-for-windows/`, `/iphone-to-pc/`, `/android-to-pc/`, `/pc-to-iphone/`.
- The build writes `sitemap.xml` and `robots.txt`. Pairing links (`/r/…`) are `noindex` and disallowed.

## Deploying

See [docs/deploy.md](docs/deploy.md): Cloudflare setup, the GitHub Actions release flow (test, then `wrangler deploy`, then a smoke test against the live site), the domain, and costs (expected $0 on the free plan at this scale).

## Status

Implemented and tested in Chromium, WebKit (iPhone stand-in), Firefox and an Android-Chrome profile. The state machines and every edge case are in [docs/state-machines.md](docs/state-machines.md). Before launch, work through [docs/launch-test-plan.md](docs/launch-test-plan.md). Open items are in [docs/NEXT.md](docs/NEXT.md).
