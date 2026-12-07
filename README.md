# QRsendr

Send photos and files between your phone and computer by scanning a QR code. No app, no account, nothing uploaded.

## How it works

1. Open the site on one device. It shows a QR code.
2. Scan it with the other device.
3. Send files either way. They go **directly between the devices** over your Wi‑Fi (WebRTC, encrypted), at full quality.

The server only introduces the two devices. It never sees or stores your files.

## Stack

- `apps/web`: React + Vite app
- `apps/signal`: Cloudflare Worker that serves the site and pairs devices (one Durable Object per pairing)
- `packages/protocol`: file transfer protocol (chunking, backpressure, resume)

## Develop

```bash
pnpm install
pnpm build && pnpm dev:server   # site + pairing server on http://localhost:8787
pnpm test:all                   # type checks, unit tests, Worker tests, end-to-end browser tests
```

Deploying: [docs/deploy.md](docs/deploy.md). Protocol: [docs/protocol.md](docs/protocol.md).
