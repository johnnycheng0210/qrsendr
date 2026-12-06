# QRdrop

Send photos and files between a phone (iPhone or Android) and a PC by scanning one QR code. No cable, no account, nothing to install.

**Private by design:** files go directly from one device to the other over your network, encrypted in transit. They never pass through or get stored on the server, which only introduces the two devices. See [/privacy](apps/web/src/pages/PrivacyPage.tsx).

The PC opens the site and shows a QR code. The phone scans it and opens the page in its browser, and the two connect **directly over your Wi-Fi** (WebRTC). Files can go either way: phone → PC and PC → phone.

```text
 iPhone (Safari)                                    PC (Chrome / Edge)
 /r/<room>  ──── WebSocket: join, SDP/ICE ───►  Rust signaling server  ◄─── WebSocket: create room ──── /
      │                                                                                               ▲
      └──────────────── WebRTC data channel, direct over the LAN (DTLS-encrypted) ─────────────────────┘
```

## Try it

### On Windows (recommended for testing with a real iPhone)

1. Build the Windows package (from WSL or Linux, see [Building](#building)), or use `dist/qrdrop-windows/`.
2. Copy `qrdrop-windows` anywhere on the PC and double-click **`qrdrop.exe`**. When Windows Firewall asks, allow it on **private** networks (that's how the phone reaches it).
3. Open **http://localhost:8787** in Chrome or Edge.
4. Scan the QR code with the iPhone's Camera app and tap the link. Both devices must be on the same Wi-Fi.
5. Pick photos on the phone, then accept them on the PC.

The QR code automatically uses the PC's LAN address (for example `http://192.168.1.20:8787`). Set `QRDROP_PUBLIC_ORIGIN` if it picks the wrong one, for example when the PC has a VPN or several network adapters.

### Development (Linux / WSL / macOS)

```bash
pnpm install
pnpm dev:server          # Rust signaling server on :8787
pnpm dev                 # Vite on :5173, proxies /ws and /api to the server
```

Then open http://localhost:5173. Under WSL2, a phone on your Wi-Fi can't reach WSL's internal address. Use the Windows build instead, or enable [mirrored networking](https://learn.microsoft.com/windows/wsl/networking#mirrored-mode-networking).

Production-style single process (serves the built site plus the API):

```bash
pnpm --filter @qrdrop/web build
QRDROP_STATIC_DIR=apps/web/dist cargo run --release -p qrdrop-server
```

## Features (MVP)

- One-scan pairing with a QR code. Rooms use a random 128-bit ID, work once, and expire after 10 minutes. They live in memory only.
- Multiple photos and videos per transfer, sent byte for byte at original quality.
- Accept prompt on the PC before anything is written.
- Saving:
  - **Chrome / Edge:** a folder you choose (File System Access API), streamed to disk. Existing files are never overwritten (`photo (1).jpg`).
  - **Firefox and other browsers:** a streamed download through a service worker, so memory stays flat.
  - **Last resort:** a Blob download.
- Large files: 64 KiB chunks, backpressure (pause above 4 MiB buffered, resume at 1 MiB), and files read with `File.slice()`, so memory stays flat on both devices.
- Resume: if the phone locks or Wi-Fi drops, both sides reconnect by themselves. The PC reports how far it got and the phone continues from there.
- A clear error when the network blocks device-to-device traffic (guest Wi-Fi, client isolation).
- Encrypted in transit (WebRTC DTLS). No accounts, databases, analytics, or server-side file storage.

## Repository

```text
qrdrop/
  apps/web/            React + Vite app: receiver (/) and sender (/r/:roomId)
    src/lib/           signaling, WebRTC link, sessions, save backends
    public/sw.js       service worker for streamed downloads
    e2e/               Playwright suite (two real browsers per test)
  packages/protocol/   transfer protocol, pure TypeScript, no DOM APIs
  crates/signal/       Rust signaling server (axum WebSockets)
  docs/                protocol reference, deploy guide, launch test plan
  tools/               optional build helpers (zig linker shims, benchmark)
```

## Tests

```bash
pnpm test        # Vitest: protocol (framing, messages, backpressure, sender/receiver, resume) + web helpers
cargo test       # Rust: room registry, message parsing, live WebSocket server tests
pnpm test:e2e    # Playwright: Chromium PC with a Chromium or WebKit "iPhone" (builds the site and starts the server)
pnpm test:all    # all of the above, plus typecheck
pnpm --filter @qrdrop/web smoke https://your.domain   # after a deploy: headers, HTTPS, SEO, origin lock, real transfers both ways
node apps/web/scripts/tour.mjs …                      # screenshots of every screen for design review (see the file header)
```

The end-to-end suite uses two separate browsers per test: the PC (Chromium) and the phone (Chromium, or WebKit as the stand-in for iPhone Safari). It covers pairing, multi-file transfer verified by hash, folder and download saving, decline, cancel, resume after drops on either side, the blocked-network error, and a throughput and memory check (`QRDROP_PERF_MB=2048 pnpm test:e2e performance` runs the 2 GB milestone check).

First run: `pnpm --filter @qrdrop/web exec playwright install chromium webkit` (plus `sudo pnpm --filter @qrdrop/web exec playwright install-deps` on Linux).

## Configuration (server environment variables)

| Variable | Default | Purpose |
| --- | --- | --- |
| `QRDROP_ADDR` | `0.0.0.0:8787` | Listen address (`PORT` also works) |
| `QRDROP_STATIC_DIR` | `./web` next to the executable, if present | Built site to serve |
| `QRDROP_PUBLIC_ORIGIN` | the LAN IP when the PC uses `localhost` | Origin put in QR codes |
| `QRDROP_ICE_SERVERS` | `[{"urls":"stun:stun.l.google.com:19302"}]` | JSON `RTCIceServer[]` given to browsers |
| `QRDROP_ROOM_TTL_SECS` | `600` | How long an unjoined QR code stays valid |
| `RUST_LOG` | `info` | Log level |

## Building

```bash
pnpm install
pnpm build                     # web app + release server for this machine
```

**Windows package** (cross-compiled from Linux/WSL with zig, no MSVC needed):

```bash
tools/package-windows.sh       # → dist/qrdrop-windows/{qrdrop.exe, web/, README.txt}
```

**Building without a C toolchain.** If `cc` isn't installed, Rust can link through zig instead. Put this in an untracked `.cargo/config.toml`:

```toml
[target.x86_64-unknown-linux-gnu]
linker = "tools/zigcc"
[target.x86_64-pc-windows-gnu]
linker = "tools/zigcc-windows"
```

## Search (SEO)

- `/` carries readable content and structured data (WebApplication + FAQ) in `index.html`, so search engines see it without running JavaScript. The app removes it on every other page.
- Landing pages, one per search intent, are generated as static HTML at build time from `apps/web/seo/pages.ts`: `/airdrop-for-windows/`, `/iphone-to-pc/`, `/android-to-pc/`, `/pc-to-iphone/`. Edit that file to change copy or add pages.
- The build also writes `sitemap.xml` and `robots.txt`. Pairing links (`/r/…`) are `noindex` and disallowed.
- Set `QRDROP_SITE_URL=https://your.domain` when building for production. It's used in canonical links, the sitemap and social previews.

## Deploying

`docker build --build-arg QRDROP_SITE_URL=https://your.domain -t qrdrop .` builds a ~6 MB image (3.7 MB static binary + 0.5 MB web app on distroless, non-root). It needs HTTPS in front.

CI builds and tests that image on every push (two browsers pair through the running container), and on `main` publishes it to `ghcr.io` once the `SITE_URL` repository variable is set. [docs/deploy.md](docs/deploy.md) covers the release flow, choosing a host (with costs), configuration, and the security headers and abuse limits it ships with.

## Status

M1–M4 plus phone⇄PC both ways are implemented and tested in Chromium, WebKit (iPhone stand-in), Firefox and an Android-Chrome profile. The state machines and every edge case are written down in [docs/state-machines.md](docs/state-machines.md). M5 is ready to deploy ([docs/deploy.md](docs/deploy.md)) but not deployed: that needs a hosting account and domain. Before launch, work through [docs/launch-test-plan.md](docs/launch-test-plan.md).
