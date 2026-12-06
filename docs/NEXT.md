# Where we left off (resume here)

_Last updated: 2026-12-07. Decisions so far: GitHub noreply email only; host on Cloudflare Pages._

## Done

- **App:** pairing by QR, phone ⇄ PC transfers, reconnect and resume, a full UX pass (every state has a clean exit), dark mode, accessibility, desktop scaling with the card centred and no scrolling, SEO pages and a short FAQ.
- **Tests:** 82 protocol, 72 web, 41 Rust, and 153 two-browser end-to-end tests, all passing at the last full run.
- **Deploy prep (last commit):**
  - CI has three jobs: `test`, `container` (builds the Docker image, runs it, pairs two browsers through it), and `publish` (pushes the image to ghcr.io on `main`, once the repository variable `SITE_URL` is set).
  - Dependabot.
  - The smoke script has a `--local` mode for the container.
  - The Vite SEO plugin now honours `--outDir`.
  - `docs/deploy.md` covers the release flow and host options with costs.
- **Not yet verified:** the full browser suite was stopped partway through after the deploy-prep changes. These changes don't touch app code (CI, Docker, docs, the smoke script, and the Vite `outDir` fix), and the unit, Rust and local container-style smoke checks pass. Re-run `pnpm test:e2e` first thing.

## Next steps, in order

1. **Re-run the full suite:** `source ~/.local/pwdeps/env.sh && pnpm test:all`.
2. **Decide the name.** QRdrop is taken (an open-source project with the same idea, plus qrdrop.com/.app/.net).
   - Front-runner: **QRshuttle**. qrshuttle.com and qrshuttle.app looked free on 2026-12-07, and no competing product was found.
   - Other options with a free .com: QRswapit, QRbeamit, QRhandover, QRcourier, QRporter.
   - Register the domain, and check the trademark register.
3. **Rename everything** to the new name, as was done for "PC Drop → QRdrop":
   - UI text, `index.html` and the SEO pages (`apps/web/seo/pages.ts`)
   - the manifest
   - packages (`@qrdrop/*`) and the crate (`qrdrop-server`)
   - env vars (`QRDROP_*`) and storage keys
   - the Docker image name and docs
4. **Create the GitHub repo** (ask: public or private, and a license) and push.
   - **Decided: no personal email in public history.** Before the first push:
     - Set `git config user.email` to the GitHub noreply address (`<id>+<username>@users.noreply.github.com`; look it up with `gh api user --jq '"\(.id)+\(.login)@users.noreply.github.com"'`).
     - Rewrite existing commits to that address, e.g. `git filter-repo --email-callback`, or a `git rebase --root` with `--reset-author` while that address is configured.
     - Tick "Keep my email addresses private" and "Block command line pushes that expose my email" in GitHub's email settings.
5. **Set the repository variable** `SITE_URL=https://<domain>`. The next push to `main` then publishes `ghcr.io/<owner>/<repo>:latest`.
6. **Host: decided on Cloudflare (Pages).** Work this out first:
   - **The constraint:** Pages serves static files only. The web app, SEO pages, sitemap and robots fit Pages as they are. But the signaling server (Rust, WebSockets, in-memory rooms) can't run on Pages.
   - **Option A (likely best):** port signaling to a **Cloudflare Worker + Durable Object**, one Durable Object per room, using the WebSocket Hibernation API. Everything then lives on Cloudflare on one origin, probably within the free tier.
     - It's a TypeScript re-implementation of `crates/signal`: rooms, single-use join, tokens/reconnect, TTL, rate limits and the origin check. The browser protocol stays unchanged, so the existing e2e tests can run against it.
     - Security headers move to a Pages `_headers` file, plus Worker responses.
   - **Option B:** keep the Rust server elsewhere (e.g. Cloud Run) and point the Pages front end at it cross-origin. That needs a configurable signaling URL, CSP `connect-src`, and `QRDROP_ALLOWED_ORIGINS`.
   - Then:
     - Update CI: replace or keep the container job, and add a `wrangler deploy` step using a `CLOUDFLARE_API_TOKEN` secret.
     - Point the domain (ideally on Cloudflare DNS).
     - Run `pnpm --filter @qrdrop/web smoke https://<domain>`.
7. **Real-device checks** from `docs/launch-test-plan.md`, then Search Console and the sitemap.

## Handy commands

```bash
# Local test link (temporary): server + Cloudflare quick tunnel
cd ~/pc-drop/apps/web && QRDROP_SITE_URL=<tunnel url> pnpm build
cd ~/pc-drop && QRDROP_ADDR=127.0.0.1:8787 QRDROP_STATIC_DIR=apps/web/dist QRDROP_HSTS=1 QRDROP_TRUST_PROXY=1 QRDROP_ALLOWED_ORIGINS=<tunnel url> ./target/release/qrdrop-server
~/.local/opt/cloudflared tunnel --no-autoupdate --url http://127.0.0.1:8787

# Screenshots of every screen (design review): see the header of apps/web/scripts/tour.mjs
```

Notes for this machine:
- Playwright needs `source ~/.local/pwdeps/env.sh`.
- Docker is installed, but this user isn't in the `docker` group, so CI builds the container instead.
- `e2e` runs rebuild `apps/web/dist` without a site URL. Rebuild with `QRDROP_SITE_URL` afterwards if a tunnel is serving it.
