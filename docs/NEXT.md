# Where we left off (resume here)

_Last updated: 2026-12-07. Decisions so far: GitHub noreply email only; everything on Cloudflare (Worker + Durable Objects, static assets from the edge)._

## Done

- **App:** pairing by QR, phone ⇄ PC transfers, reconnect and resume, a full UX pass (every state has a clean exit), dark mode, accessibility, desktop scaling with the card centred and no scrolling, SEO pages and a short FAQ.
- **Server: moved to Cloudflare** (`apps/signal`). One Worker serves the static site from the edge, and each pairing room is a Durable Object holding both WebSockets, hibernating while idle.
  - Replaces the old Rust server, Docker image and Windows `.exe`, which were removed; they're still in git history.
  - The browser protocol's messages are unchanged. Two small client changes:
    - The room id travels in the `/ws` URL, so Cloudflare can route to it.
    - A 25-second keepalive ping, answered at the edge.
- **CI:** `test` runs type checks, unit tests, the Worker over real WebSockets in Cloudflare's local runtime, and the two-browser end-to-end suite against the Worker. `deploy` runs on `main`: `wrangler deploy`, then a smoke test against the live site.

## Live

- **https://qrsendr.johnnycheng0210.workers.dev**: deployed 2026-12-09 by hand (`wrangler deploy`). Live smoke test: 15 passed, 1 skipped (workers.dev can't force HTTPS).
- Cloudflare account id: `efe69bba6b081bfa06a66dbe89f0f935`. Wrangler on this machine is logged in via OAuth.

## Next steps, in order

1. **Name: decided, QRsendr** (renamed from QRdrop on 2026-12-07).
   - All of qrsendr.com, .app, .io and .co looked free that day, and no competing product was found.
   - **Register qrsendr.com and qrsendr.app** (Cloudflare Registrar sells at cost), and do a quick trademark search.
   - Once the domain exists, regenerate `apps/web/public/og.png` if the tagline changes (see "Social image" below).
2. (done) Rename everything.
3. (done) Device-neutral wording: a device's name appears only in the status pill; everything else says "the other device".
4. **Create the GitHub repo** (ask: public or private, and a license) and push.
   - **Decided: no personal email in public history.** Before the first push:
     - Set `git config user.email` to the GitHub noreply address (`<id>+<username>@users.noreply.github.com`; look it up with `gh api user --jq '"\(.id)+\(.login)@users.noreply.github.com"'`).
     - Rewrite existing commits to that address, e.g. `git filter-repo --email-callback`, or a `git rebase --root` with `--reset-author` while that address is configured.
     - Tick "Keep my email addresses private" and "Block command line pushes that expose my email" in GitHub's email settings.
5. **Cloudflare + GitHub setup** (docs/deploy.md, "One-time setup"):
   - In Cloudflare: create the account, then an API token and note the account id.
   - In GitHub: add the secrets `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`, and the variable `SITE_URL`.
   - After that, every push to `main` deploys.
6. **Custom domain:** add it to the Worker in the Cloudflare dashboard, then run `pnpm --filter @qrsendr/web smoke https://<domain>`.
7. **Real-device checks** from `docs/launch-test-plan.md`, then Search Console and the sitemap.

## Handy commands

```bash
pnpm build && pnpm dev:server          # the Worker + site locally on :8787 (Cloudflare's local runtime)
pnpm test                              # unit + Worker integration tests (builds the site first)
pnpm test:e2e                          # two-browser suite against the Worker
# Temporary public HTTPS link for phone testing:
QRSENDR_SITE_URL=<tunnel url> pnpm build
pnpm -C apps/signal exec wrangler dev --port 8787 --var "ALLOWED_ORIGINS:https://<tunnel host>,http://<tunnel host>"
#   (wrangler dev's local proxy rewrites the browser's Origin from https:// to http:// for the tunnel
#    host, so allow both locally. Real Cloudflare doesn't rewrite; production lists only https.)
~/.local/opt/cloudflared tunnel --no-autoupdate --url http://127.0.0.1:8787
```

Notes for this machine:
- Playwright needs `source ~/.local/pwdeps/env.sh`.
- `pnpm test` and the e2e runs rebuild `apps/web/dist` without a site URL. Rebuild with `QRSENDR_SITE_URL` afterwards if a tunnel is serving it.

## Benchmark: Rust server vs Worker (2026-12-07, same machine, local)

The script is `bench.mjs`; it's described here, not committed. It runs 40 pairings, each followed by 25 signal round trips (PC → server → phone → server → PC).

| | Rust server (old) | Worker on workerd (new) |
| --- | --- | --- |
| Full pairing: 2 connections + create + join + peer-joined | median 45 ms, p95 46 ms | **median 10.5 ms**, p95 13–17 ms |
| One signal round trip | median 0.27 ms | median 1.0 ms |

What this means:
- **Pairing is faster on the Worker.** The Rust number includes a ~40 ms TCP delayed-ACK stall in its WebSocket stack.
- **Each relayed message costs about 0.7 ms more locally**, from the local runtime's extra hop. A real pairing relays about 10–20 messages, so that's at most ~10 ms, against network round trips of 20–50 ms. Users won't notice.
- **In production the Worker is likely faster overall:** each room runs in the Cloudflare location nearest the PC, instead of one fixed server region.
- **File transfer speed doesn't depend on the server** (device to device). The end-to-end throughput test passes unchanged.
