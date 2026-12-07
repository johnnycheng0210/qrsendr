# Deploying QRsendr (Cloudflare)

QRsendr is one Cloudflare Worker (`apps/signal`):
- **Static files** (the web app, landing pages, sitemap) are served from Cloudflare's edge cache and never run any code.
- **`/ws`, `/api/config`, `/healthz`** run the Worker. Each pairing room is a **Durable Object** that holds the PC's and the phone's WebSockets.

File bytes never pass through Cloudflare: devices connect directly (WebRTC). The server only relays about a dozen small messages per pairing.

## Cost

Expected **$0** on Cloudflare's free plan at small-to-medium scale:
- Static file requests are free and unlimited.
- A pairing uses a handful of Worker and Durable Object requests.
- Idle connections **hibernate** (no duration charges while nothing is happening), and keepalive pings are answered at the edge without waking the room.
- Durable Objects (SQLite-backed) are included in the free plan.

Check the current limits on Cloudflare's Workers and Durable Objects pricing pages before launch; free tiers change. If you outgrow them, Workers Paid is $5/month.

## Performance

- **Pairing:** the PC's room is created in the Cloudflare location nearest the PC, and the phone (usually in the same place) is routed straight to it. The whole connection setup stays within one region.
- **Transfers:** unaffected by the server. They go device to device over the LAN.
- See "Benchmark" in [NEXT.md](NEXT.md) for the measured comparison with the previous Rust server.

## One-time setup

1. **Cloudflare account**, free plan. Optionally add your domain to Cloudflare (DNS), which makes step 4 one click.
2. **API token:** Cloudflare dashboard › My Profile › API Tokens › Create Token › "Edit Cloudflare Workers" template. Note your **Account ID** (dashboard sidebar).
3. **GitHub repository settings › Secrets and variables › Actions:**
   - Secrets: `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`.
   - Variable: `SITE_URL` = `https://your.domain`. It goes into canonical links and the sitemap, and becomes the only origin allowed to open `/ws`.
4. **Domain:** after the first deploy, Workers & Pages › qrsendr › Settings › Domains & Routes › Add Custom Domain. Cloudflare provisions HTTPS automatically.

## Release flow (GitHub Actions, `.github/workflows/ci.yml`)

1. Every push runs **`test`**:
   - type checks
   - unit tests: protocol, web, room rules
   - the Worker over real WebSockets in Cloudflare's local runtime
   - the two-browser end-to-end suite (Chromium, WebKit, Firefox) against the Worker
2. On `main`, once tests pass and `SITE_URL` is set, **`deploy`**:
   - builds the site with `QRSENDR_SITE_URL`
   - runs `wrangler deploy` with `ALLOWED_ORIGINS=$SITE_URL`
   - runs `scripts/smoke.mjs` against the live site: headers, HTTPS, SEO, the origin lock, and two browsers pairing and transferring both ways

## Deploying by hand

```bash
pnpm install
QRSENDR_SITE_URL=https://your.domain pnpm build
cd apps/signal
pnpm exec wrangler login          # once
pnpm exec wrangler deploy --var ALLOWED_ORIGINS:https://your.domain
cd ../.. && pnpm --filter @qrsendr/web smoke https://your.domain
```

## Configuration

Set in `apps/signal/wrangler.jsonc`, or per deploy with `--var NAME:value`:

| Variable | Production value | Why |
| --- | --- | --- |
| `ALLOWED_ORIGINS` | `https://your.domain` | Only your site may use the pairing server |
| `ROOM_TTL_MS` | `600000` (default) | QR code lifetime, and the grace period after a disconnect |
| `ICE_SERVERS` | default, or your own STUN | Helps devices find a direct route |
| `RATE_LIMITS` | `on` (default) | 30 new codes and 120 connections per address per minute (Cloudflare rate-limiting binding) |

## Privacy in operation

- `observability` is off in `wrangler.jsonc`: no request logs.
- A room's record (two random tokens and connection state) lives only in its Durable Object, and is deleted when the room expires.
- Keep Workers Logs and Logpush off, or short-lived, to match the privacy page.

## What's served

- `/`, `/r/<code>`, `/privacy`: the app (`/r/*` falls back to `index.html`, with `X-Robots-Tag: noindex`).
- `/ws`: pairing. `/ws` opens a new room; `/ws?room=<id>` joins or reconnects. `/api/config`: ICE servers for the browser. `/healthz`: health check.
- Headers on every static file (`apps/web/public/_headers`) and Worker response:
  - a strict CSP with `frame-ancestors 'none'`
  - `Permissions-Policy` (camera for our own pages only)
  - `Referrer-Policy: no-referrer`, `nosniff`, `X-Frame-Options: DENY`, `COOP`, HSTS
- Caching: hashed `/assets/*` immutable for a year, everything else revalidated. Cloudflare compresses responses automatically.

## Not included (by design, ask first)

- **TURN relay.** Without one, networks that block device-to-device traffic (some guest, office or mobile networks) can't connect. The app says so clearly and suggests the phone's hotspot. A relay would carry encrypted file data through a server and cost bandwidth.
