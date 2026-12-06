# Deploying QRdrop

QRdrop is one small server, the signaling server plus the built web app, in one container. File bytes never pass through it, so it needs very little CPU, memory and bandwidth. A single instance comfortably handles thousands of simultaneous pairings.

## Requirements

- **HTTPS.** Required for the in-page QR scanner, folder saving, streamed downloads and the phone's wake lock. Terminate TLS at your platform's proxy or load balancer.
- **WebSockets** to `/ws`. Most platforms pass these through by default. Allow long-lived connections (an idle timeout of at least 60 s).
- **One instance**, or sticky routing. Rooms live in memory, so both devices of a pairing must reach the same instance.

## Release flow (GitHub)

1. Every push runs **CI** (`.github/workflows/ci.yml`):
   - `test`: type checks, unit tests, Rust fmt/clippy/tests, and the two-browser end-to-end suite in Chromium, WebKit and Firefox.
   - `container`: builds the production image, runs it configured like production, and pairs two browsers through it with `scripts/smoke.mjs`. This proves the Dockerfile itself.
2. On `main`, once both pass, `publish` pushes the image to `ghcr.io/<owner>/<repo>:latest` (and `:<commit sha>`). It only runs after you set the repository variable **`SITE_URL`** (Settings › Secrets and variables › Actions › Variables), e.g. `https://your.domain`, which is baked into canonical links and the sitemap.
3. Your host pulls that image (below). After each deploy, run `pnpm --filter @qrdrop/web smoke https://your.domain`.

Dependabot (`.github/dependabot.yml`) opens weekly grouped update PRs, and CI tests each one.

## Choosing a host

The server is tiny and file data never touches it, so the cost is the always-on process, not bandwidth. It needs WebSockets and **a single instance** (rooms are in memory).

| Host | Cost | Notes |
| --- | --- | --- |
| **Google Cloud Run** | Likely **$0** for a small site (monthly free tier) | Scales to zero when idle; cold start is well under a second for this ~6 MB image. Set `--max-instances=1`. WebSockets are capped at 60 min per connection; the app reconnects transparently. Needs a billing account on file. |
| **Fly.io** | About **$2–3/month** (smallest always-on machine) | Simplest setup, `fly.toml` below. No free tier for new accounts. |
| **Oracle Cloud Always Free VM** | **$0** | A full VM: you run the container plus Caddy for HTTPS yourself. Most setup and upkeep. |
| Render / Koyeb free tiers | $0 | Not recommended: free instances sleep, so the first visitor waits for a cold start. |

Prices and free tiers change. Check each provider's current pricing page before choosing.

### Google Cloud Run

```bash
gcloud run deploy qrdrop \
  --image ghcr.io/<owner>/<repo>:latest \
  --region us-central1 --allow-unauthenticated \
  --port 8080 --max-instances 1 --min-instances 0 \
  --cpu 1 --memory 256Mi --concurrency 1000 --timeout 3600 --session-affinity \
  --set-env-vars QRDROP_ALLOWED_ORIGINS=https://your.domain,QRDROP_TRUST_PROXY=1,QRDROP_HSTS=1
```

Then map your domain (Cloud Run › Manage custom domains, or a load balancer). Cloud Run provides HTTPS. If it can't pull from ghcr.io directly, mirror the image to Artifact Registry, or make the ghcr package public.

## Build locally

```bash
docker build --build-arg QRDROP_SITE_URL=https://your.domain -t qrdrop .
docker run -p 8080:8080 qrdrop    # http://localhost:8080
```

The image is about 6 MB: a 3.7 MB static binary and the 0.5 MB web app on `distroless/static`, running as non-root.

## Configure (environment)

| Variable | Production value | Why |
| --- | --- | --- |
| `QRDROP_ALLOWED_ORIGINS` | `https://your.domain` | Only your site may use the signaling server |
| `QRDROP_TRUST_PROXY` | `1` | Per-IP limits use the real client address from `X-Forwarded-For` |
| `QRDROP_HSTS` | `1` | Browsers stick to HTTPS |
| `QRDROP_ICE_SERVERS` | default, or your own STUN | Helps devices find a direct route |
| `QRDROP_MAX_CONNECTIONS_PER_IP` | `32` (default) | Abuse limit |
| `QRDROP_ROOMS_PER_IP_PER_MINUTE` | `30` (default) | Abuse limit |
| `QRDROP_ADDR` | `0.0.0.0:8080` (image default) | Listen address |

Set `QRDROP_TRUST_PROXY=1` only behind a proxy that overwrites `X-Forwarded-For`; otherwise clients could spoof their address.

## Example: Fly.io

```toml
# fly.toml
app = "qrdrop"
primary_region = "syd"

[build]

[env]
  QRDROP_ALLOWED_ORIGINS = "https://qrdrop.fly.dev"
  QRDROP_TRUST_PROXY = "1"
  QRDROP_HSTS = "1"

[http_service]
  internal_port = 8080
  force_https = true
  auto_stop_machines = "off"   # rooms are in memory; keep one machine running
  min_machines_running = 1
  [[http_service.checks]]
    path = "/healthz"
    interval = "15s"
    timeout = "2s"
```

`fly launch --no-deploy`, then `fly deploy`. Use a custom domain with `fly certs add`.

## Check the deploy

`pnpm --filter @qrdrop/web smoke https://your.domain` checks headers, HTTPS, search setup and the origin lock, then pairs two browsers through the live site and sends files both ways. Run it after every deploy.

## Privacy in operation

The privacy page promises the server never logs pairing codes or addresses, and the server doesn't. Keep it that way at the platform level too: don't enable request or access logging for `/ws` or `/r/*` paths, or keep it short-lived.

## What's served

- `/` and `/r/<code>`: the app. Pairing links get `X-Robots-Tag: noindex`.
- `/ws`: signaling. `/api/config`: ICE servers for the browser. `/healthz`: health check.
- Security headers on every response: strict CSP, `Permissions-Policy` (camera for our own pages only), `frame-ancestors 'none'`, `Referrer-Policy: no-referrer`, `nosniff`, optional HSTS.
- Caching: hashed `/assets/*` immutable for a year; everything else `no-cache`. Responses are gzip/brotli compressed.

## Not included (by design, ask first)

- **TURN relay.** Without one, networks that block device-to-device traffic (some guest, office or cellular networks) can't connect. The app says so clearly. A TURN server would relay encrypted file data through a server, so it's a product decision.
