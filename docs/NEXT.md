# Where we left off (resume here)

_Last updated: 2026-12-07._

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
4. **Create the GitHub repo** (ask: public or private, and a license) and push. Optionally switch the commit email to GitHub's noreply address first, because commits currently carry a personal email.
5. **Set the repository variable** `SITE_URL=https://<domain>`. The next push to `main` then publishes `ghcr.io/<owner>/<repo>:latest`.
6. **Pick a host** (see `docs/deploy.md`): Google Cloud Run (likely $0) or Fly.io (about $2–3/month). Deploy, point the domain at it, then run `pnpm --filter @qrdrop/web smoke https://<domain>`.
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
