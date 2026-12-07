# Launch test plan

## Automated (run these, don't test by hand)

| When | Command | Covers |
| --- | --- | --- |
| Before deploying | `pnpm test:all` | ~360 tests: transfers both ways, big files, 250+ files, reloads, network drops, blocked networks, expired codes, every Cancel/Disconnect, Chromium/WebKit/Firefox/Android, accessibility (WCAG AA), SEO tags |
| After every deploy | `pnpm --filter @qrsendr/web smoke https://yourdomain` | HTTPS redirect, HSTS and security headers, pairing links hidden from search, canonical/sitemap/robots on your domain, social image, caching, signaling refuses other sites, then two real browsers pair through the live site and send files both ways, checking every byte |

## Manual (real phones only, ~20 minutes)

Use the live link on your PC in Chrome or Edge. Do these on an iPhone, and on an Android if you have one.

| # | Do | Expect |
| --- | --- | --- |
| 1 | Scan the QR code with the phone's **Camera app** | Connected within a few seconds |
| 2 | **Photos & videos** → pick a few photos and a video → **Downloads** on the PC | One zip; photos open and the video plays |
| 3 | Drop a photo onto the PC page → accept on the phone → **Save to Photos or Files** | The share sheet opens; the photo lands in Photos |
| 4 | Start a big video, lock the phone for 10 s, unlock | Continues where it left off |
| 5 | Mid-transfer, turn the phone's Wi‑Fi off for 10 s, then on | "You're offline", then it continues by itself |
| 6 | Open the site directly on the phone → **Scan QR code** (in-page scanner) | Camera opens and pairs |
| 7 | **Disconnect** on the phone, then scan again | Clean exit; re-pairs fine |
| 8 | On guest/café Wi‑Fi (if handy): follow the hotspot tip | Connects. Check the phone's mobile-data counter barely moves on a large transfer |

**Launch if** 1–7 pass on your phones and the smoke test is all green. Nothing should ever hang without a message or lose a file.

**If something fails,** note the phone, browser and network, and take screenshots of both screens. For connection problems, open `chrome://webrtc-internals` on the PC before pairing, reproduce the problem, then click **Create dump** and send me the file.
