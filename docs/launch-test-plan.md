# Launch test plan

Work through this in order. Each phase is cheaper than the next, so stop and fix problems before moving on. Phases 1–3 can be done **before buying a domain**. Use the live tunnel link or a free `*.fly.dev` address for those.

Write results into the **Result** column: ✅ pass, ❌ fail (with a note), or – (not tested).

## What automation already covers (don't re-test by hand)

`pnpm test:all` runs about 360 tests on every change:

- **Transfer protocol:** framing, resume, cancel and reject in every order, plus 300 randomised "chaos" runs.
- **Server:** rooms, single-use codes, expiry, reconnect tokens, per-IP limits, origin checks and security headers.
- **Two real browsers per test** (Chromium/WebKit/Firefox/Android profile):
  - pairing via link and via a simulated camera QR scan
  - both directions, big files, 250+ files, queued batches
  - reloads, closed tabs, network drops, choppy links, blocked networks
  - expired codes, a second phone scanning, every Cancel and Disconnect
  - WCAG AA accessibility (light and dark), SEO tags, sitemap and robots

**Automation can't cover:** real phones, real camera apps, real Wi‑Fi and mobile networks, the iOS/Android share sheets and Photos apps, screen readers, and the hosting platform. That is what this plan is for.

---

## Phase 1: Before you buy the domain (30 min)

| # | Check | Expect | Result |
| --- | --- | --- | --- |
| 1.1 | Search the name: app stores, Google, the trademark database for your country (e.g. USPTO TESS, IP Australia) and domain availability for "qrdrop" | No conflicting product in the same space. If there is one, rename now: one line in the code, painful after launch | |
| 1.2 | `pnpm test:all` on your machine | All green | |
| 1.3 | `docker build --build-arg QRDROP_SITE_URL=https://example.com -t qrdrop .` then `docker run -p 8080:8080 qrdrop` | Builds. http://localhost:8080 shows QRdrop. `curl localhost:8080/healthz` returns `ok` | |

## Phase 2: Real devices (the most important phase, ~2 hours)

Use HTTPS: the tunnel link, or a staging deploy. Ideally test on two phones: a recent iPhone and an Android, preferably a Samsung (Samsung Internet browser is common). Note OS and browser versions.

### 2a. Device and browser matrix

Run checks 2b.1–2b.6 for each pair. If time is short, do the **bold** pairs.

| Phone | PC | Result |
| --- | --- | --- |
| **iPhone, Safari** | **Windows, Chrome** | |
| **iPhone, Safari** | **Windows, Edge** | |
| iPhone, Chrome (it uses Safari's engine underneath, but its share sheet and scanner flow differ) | Windows, Chrome | |
| **Android, Chrome** | **Windows, Chrome** | |
| Android, Samsung Internet | Windows, Edge | |
| iPhone, Safari | Windows, Firefox (no folder saving; Downloads only) | |
| iPhone, Safari | Mac, Safari or Chrome | |

### 2b. Core flows

| # | Do | Expect | Result |
| --- | --- | --- | --- |
| 2b.1 | Open the site on the PC. Scan the QR code with the **phone's Camera app** and tap the link | Both show connected within ~3 s. The PC pill names your phone ("iPhone"/"Android") | |
| 2b.2 | Same, but open the site on the phone first and tap **Scan QR code** (in-page scanner). Try the 2× zoom from ~1 m away | The camera prompt appears once, the code reads quickly, and it connects | |
| 2b.3 | **Photos & videos** → pick 5 photos | The PC lists them. **Downloads** saves one zip; open it and the photos are intact and named `Photo_YYYY-MM-DD…` | |
| 2b.4 | Pick a 1–2 min 4K video | Progress moves smoothly with a sensible "About X left". The video plays on the PC | |
| 2b.5 | **Files** → a HEIC photo from the Files app | Arrives as `.HEIC`, same size as on the phone (proves original quality) | |
| 2b.6 | On the PC: **Choose folder**, tick always-accept, then send two more batches | Files land in the folder with no prompts. A repeated name saves as `name (1).ext` | |
| 2b.7 | PC → phone: drop 3 photos and a PDF onto the PC page | The phone asks, then **Save to Photos or Files** opens the share sheet. Photos go into Photos; the PDF goes to Files | |
| 2b.8 | Send 300 photos in one go | Completes. The PC receives them in batches of up to 250 automatically | |
| 2b.9 | Send a second batch while the first is still sending | Queues behind it and starts automatically | |
| 2b.10 | iPhone: note whether photos arrived as `.HEIC` or `.JPG` (Settings › Camera › Formats affects this) | Record it. JPG is expected with the default "High Efficiency" setting plus the Photos picker; this is iOS behaviour, not a bug | |

### 2c. Real-world interruptions

| # | Do | Expect | Result |
| --- | --- | --- | --- |
| 2c.1 | Lock the phone mid-transfer for 10 s, then unlock | "Reconnecting…", then it continues from where it stopped (no restart from 0%) | |
| 2c.2 | Lock the phone for 2+ minutes mid-transfer | Resumes after unlocking. If iOS killed the page, the PC shows the QR code; re-scanning resumes or clearly asks to send again | |
| 2c.3 | Turn the phone's Wi‑Fi off for 10 s mid-transfer, then on | "You're offline" straight away, then it resumes on its own | |
| 2c.4 | Walk to the edge of Wi‑Fi range mid-transfer | Slows, maybe pauses, then resumes. Never stuck without a message | |
| 2c.5 | Switch to another app on the phone for 30 s mid-transfer | Resumes when you come back | |
| 2c.6 | Put the PC to sleep for 1 min mid-transfer | Phone: "Can't reach your PC". After waking, either it resumes or both sides offer a clear way to start over | |
| 2c.7 | Reload the PC page mid-transfer | The phone says to send again and offers it; nothing hangs | |
| 2c.8 | Close the phone tab mid-transfer | The PC shows the QR code after ~8 s; re-scanning reconnects | |
| 2c.9 | Incoming call on the phone during a transfer | Resumes after the call | |
| 2c.10 | Phone in Low Power Mode / battery saver | Still works; may be slower | |

### 2d. Networks

| # | Do | Expect | Result |
| --- | --- | --- | --- |
| 2d.1 | Both devices on home Wi‑Fi | Pill: "Same network" | |
| 2d.2 | Guest / café / hotel Wi‑Fi | Either connects, or "Network is blocking the connection" within ~15 s, with the hotspot tip | |
| 2d.3 | Follow the hotspot tip: phone hotspot on, PC joins it, Try again | Connects, pill "Same network". **Check the phone's mobile-data counter before and after a 200 MB transfer**: it should barely move. If it grows by ~200 MB, tell me and the tip's wording changes | |
| 2d.4 | Phone on mobile data, PC on home Wi‑Fi | Connects with "Different networks", or the blocked screen. Both are acceptable; note which | |
| 2d.5 | PC on a VPN (if you use one) | Connects, or shows the blocked screen. Never hangs | |
| 2d.6 | Phone with iCloud Private Relay / a VPN on | Same as 2d.5 | |
| 2d.7 | Office/work network (if available) | Note the result | |

### 2e. Exits and mistakes

| # | Do | Expect | Result |
| --- | --- | --- | --- |
| 2e.1 | **Disconnect** on the phone, then on the PC (separately) | Both sides end cleanly. The PC shows a fresh code | |
| 2e.2 | Decline on the PC | Phone: declined | |
| 2e.3 | Cancel on the phone mid-transfer | The PC says it stopped. No partial file is left in the chosen folder | |
| 2e.4 | Cancel on the PC mid-transfer | The phone says it stopped | |
| 2e.5 | A second phone scans the same QR code | Second phone: the code is already in use. The first pairing is unaffected | |
| 2e.6 | Leave the PC QR code untouched for 11 minutes | The code changes by itself; scanning an old photo of it says the link no longer works | |
| 2e.7 | Press the browser Back button on each screen (both devices) | Never a broken or blank page | |
| 2e.8 | Open the site directly on the phone with no QR code | "Connect to your PC" start page, with the option to use the phone as the PC instead and back | |
| 2e.9 | Deny camera permission for the in-page scanner | Clear message on how to allow it | |
| 2e.10 | Phone storage nearly full; send a large file PC → phone | A clear failure message, not a hang | |

### 2f. Accessibility (real assistive tech)

| # | Do | Expect | Result |
| --- | --- | --- | --- |
| 2f.1 | iPhone VoiceOver: pair and send a photo | Every button is announced with a sensible name; progress is announced | |
| 2f.2 | Android TalkBack: same | Same | |
| 2f.3 | Windows Narrator or NVDA: accept a transfer, keyboard only | Everything is reachable with Tab/Enter; focus is visible | |
| 2f.4 | Phone text size at maximum; PC at 200% zoom | Nothing cut off or overlapping; no sideways scrolling | |
| 2f.5 | Dark mode and Reduce Motion on | Looks right; animations calmed | |

## Phase 3: Staging deploy (on a free `*.fly.dev` address, ~1 hour)

Deploy per [deploy.md](deploy.md) with `QRDROP_SITE_URL` and `QRDROP_ALLOWED_ORIGINS` set to the staging address. Then:

| # | Check | How | Expect | Result |
| --- | --- | --- | --- | --- |
| 3.1 | HTTPS only | open `http://…` | Redirects to `https://` | |
| 3.2 | Security headers | `curl -sI https://…/` | `content-security-policy`, `strict-transport-security`, `x-content-type-options`, `referrer-policy: no-referrer`, `permissions-policy` | |
| 3.3 | Pairing links hidden from search | `curl -sI https://…/r/test` | `x-robots-tag: noindex` | |
| 3.4 | WebSockets survive the proxy | Pair, then leave both idle for 5 min | Still connected (or reconnects silently), and sending works afterwards | |
| 3.5 | Origin lock | From another site's console: `new WebSocket("wss://…/ws")` | Refused | |
| 3.6 | Real IPs behind the proxy | Pair from two different networks at once | Both work. (If every user shared one IP, the per-IP limits would block people; `QRDROP_TRUST_PROXY=1` must be set) | |
| 3.7 | Redeploy during a pairing | Pair, then `fly deploy` | Existing transfers finish, or both sides recover with a fresh code | |
| 3.8 | Re-run Phase 2's **bold** pairs, checks 2b.1–2b.4, plus 2c.1 | | Same results as on the tunnel | |
| 3.9 | No file data through the server | Fly dashboard bandwidth during a 500 MB transfer | Server traffic stays tiny (kilobytes) | |
| 3.10 | Privacy: platform logs | Fly dashboard › logs | No access logs listing `/r/<code>` paths. Turn them off or shorten retention if present | |
| 3.11 | Speed | PageSpeed Insights (pagespeed.web.dev) on `/` and `/iphone-to-pc/` | Performance 90+, Accessibility 100, SEO 100 | |
| 3.12 | Memory over time | Fly metrics after 24 h | Flat, no climbing memory | |

## Phase 4: Domain cut-over (~1 hour)

| # | Check | Expect | Result |
| --- | --- | --- | --- |
| 4.1 | Rebuild with `QRDROP_SITE_URL=https://yourdomain` and update `QRDROP_ALLOWED_ORIGINS` | `view-source:` on the home page: canonical and `og:url` show your domain | |
| 4.2 | `www.` and bare domain | One redirects to the other (pick one); the canonical matches the one you keep | |
| 4.3 | `https://yourdomain/sitemap.xml` and `/robots.txt` | URLs use your domain; robots lists the sitemap | |
| 4.4 | QR codes | Scanning opens `https://yourdomain/r/…` | |
| 4.5 | Link previews: paste your domain into iMessage, WhatsApp, Slack, X | Preview image and title show | |
| 4.6 | Rich results: Google's Rich Results Test on `/` and `/iphone-to-pc/` | FAQ and HowTo detected, no errors | |
| 4.7 | Google Search Console: verify the domain, submit `sitemap.xml`, request indexing for `/` and the 4 guides | Accepted | |
| 4.8 | Bing Webmaster Tools: import from Search Console | Accepted | |
| 4.9 | Free uptime monitor (e.g. UptimeRobot) on `https://yourdomain/healthz` | Alerts you by email if it goes down | |
| 4.10 | One last pass of 2b.1, 2b.3 and 2b.7 on the real domain | Works | |

## Go / no-go

**Launch when:**

- Phase 1 passes.
- All **bold** device pairs pass 2b.1–2b.7 and 2c.1–2c.3.
- 2d.2 never hangs.
- 2e.1–2e.5 pass.
- Phase 3 and 4 checks pass.

**Fine to launch with, then fix:**

- slow speed on a specific network
- Samsung Internet or Firefox quirks
- cosmetic issues at extreme text sizes
- 2d.4–2d.7 failing (on those networks, the blocked screen and hotspot tip are the expected fallback)

**Blockers:**

- anything that hangs without a message
- lost or corrupted files
- a file saved in the wrong place
- a screen with no way out
- a security header missing in production

## Reporting a bug

To make problems quick to fix, note:

- phone model and iOS/Android version, plus browser
- PC OS and browser
- network type (home Wi‑Fi, guest, hotspot, mobile data)
- what you did, what you expected, and what happened
- screenshots of both screens

For connection problems, open `chrome://webrtc-internals` on the PC *before* pairing, reproduce the problem, then click **Create dump** and send the file. It shows exactly which network route was tried, and it contains no file contents.
