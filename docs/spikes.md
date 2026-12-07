# M0 spike findings

The design doc asks three questions before building further. This file records what was measured and how, and which parts still need a real iPhone and a Windows PC on home Wi-Fi.

> **Status:** Measured in automated browsers on a Linux/WSL2 dev box (headless Chromium as the PC, headless WebKit standing in for iPhone Safari, loopback network). The on-device checks below are **not done yet**. They need hardware, and the M0 exit criterion (50 MB iPhone → Windows, peer to peer) has not been verified on real devices.

## 1. Does Safari keep HEIC?

**Not yet answered: needs an iPhone.** Headless WebKit has no photo library, so this can't be automated.

What the app does today, so the test can be run against it:

- **Choose photos & videos**: `<input type="file" multiple accept="image/*,video/*">`. iOS opens the photo picker directly. When an `accept` filter is set, iOS may transcode HEIC to JPEG and compress videos. This is the thing to measure.
- **Choose files**: `<input type="file" multiple>` with no `accept`. iOS offers Photo Library / Take Photo / Choose File. "Choose File" goes through the Files app, which hands over originals.
- QRsendr never re-encodes. It sends exactly the bytes Safari gives it, and the file names and sizes appear on the PC's accept prompt, so the check is easy:

| Route | Expected | Result (fill in) |
| --- | --- | --- |
| Photos & videos button → a HEIC photo | `.HEIC`, same size as in Photos → Info | |
| Photos & videos button → a 4K video | `.MOV`, original size (not "Compressing…") | |
| Choose files → Photo Library → HEIC | | |
| Choose files → Choose File (Files app) → HEIC | `.HEIC` original | |
| Settings → Camera → Formats → Most Compatible | JPEG either way (control) | |

If the photo-picker route transcodes, the fix is to change or drop the `accept` value on the first button (`apps/web/src/pages/SenderPage.tsx`). The protocol isn't affected.

### Answer from WebKit's source (no device needed)

`Source/WebKit/UIProcess/ios/forms/WKFileUploadPanel.mm`, `-_preferredAssetRepresentationMode`: the photo picker uses `PHPickerConfigurationAssetRepresentationModeCompatible` unless the delegate's `fileUploadPanelPhotoPickerPrefersOriginalImageFormat:` returns YES. That method (`WKContentViewInteraction.mm`) returns the `PhotoPickerPrefersOriginalImageFormat` preference, which `UnifiedWebPreferences.yaml` marks `status: internal`, `defaultValue: false`. Only when it's on does `accept` matter (no filter or `image/*` → originals). In Compatible mode WebKit hands Photos' converted file straight over (`picker:didFinishPicking:` skips its own transcoder).

Consequences for shipping Safari:

- Library photos arrive as **JPEG**, videos as **H.264**, whatever `accept` says. The slow "Preparing…" for videos is Photos re-encoding HEVC → H.264, plus an iCloud download for optimized-storage libraries. Confirmed on device: a HEIC arrived as `IMG_2296.jpeg`.
- Videos recorded with Settings › Camera › Formats › **Most Compatible** (H.264) need no conversion, so preparation is just a copy.
- The "Choose File" route (document picker, import mode) passes files through unconverted, so files saved to Files arrive as originals.
- A web page can't change this. Faster, original-quality library access needs the native app with a share extension (design doc "Later").

## 2. Do Safari and Chrome connect directly on home Wi-Fi without a relay?

**Partly answered.**

- WebKit ↔ Chromium (separate browser processes) connect directly with **host candidates only** (`QRSENDR_ICE_SERVERS=[]`), and both pages show "connected" in about **170–210 ms** after the phone opens the link (e2e `pairing` test; the M1 target is under 3 s).
- On real devices, both browsers hide local IPs behind mDNS names (`<uuid>.local`) unless camera or microphone permission was granted. Chrome on Windows and Safari on iOS both resolve mDNS on a normal home LAN, so host-to-host should work. As a backstop the default config adds one public STUN server (`stun.l.google.com`), which gives each side a server-reflexive candidate. That helps on routers with NAT hairpinning.
- No TURN relay is configured. Adding one needs sign-off (design rule).
- **To verify on device:** pair an iPhone and a Windows PC on home Wi-Fi, then check `chrome://webrtc-internals` on the PC. The selected candidate pair should be `host`↔`host` (or `srflx`), never `relay`. Also try a guest network or one with client isolation and confirm the PC shows "Your network is blocking the connection" within about 15 s.

## 3. Throughput: 64 KiB vs 256 KiB chunks

Raw `RTCDataChannel` throughput between two browser processes over loopback, with no app code (`tools/bench/dc-throughput.mjs`, 256 MiB per run):

| Sender → receiver | 16 KiB | 64 KiB | 64 KiB, 8/2 MiB watermarks | 256 KiB |
| --- | --- | --- | --- | --- |
| Chromium → Chromium | 27 MB/s | 27 MB/s | 26 MB/s | 29 MB/s |
| WebKit → Chromium | 35 MB/s | 37–40 MB/s | 40 MB/s | 34 MB/s |

- Chunk size barely matters. Throughput is bound by the browsers' SCTP stack (CPU), not by per-message overhead. 64 KiB is kept: every browser accepts it (the protocol shrinks chunks automatically if a peer advertises a smaller `max-message-size`), and it keeps resume granularity fine.
- The full app (read file → frame → backpressure → receive → write to disk) reaches **26 MB/s (Chromium phone)** and **32 MB/s (WebKit phone)** on the same box. That's 80–95% of the raw channel, so app overhead is small.
- Loopback has near-zero latency, and real Wi-Fi does not. A larger chunk or higher watermark might help on a high-latency link. Re-run the benchmark on device before changing anything.
- **Design target:** a 90 MB video in under 10 s (about 9 MB/s) on home Wi-Fi. The app's own overhead clears this by a wide margin. Whether a given Wi-Fi link gets there depends on the radio. The "≥ 70% of the link" target needs an on-device measurement (iPerf baseline vs QRsendr).

## Memory (M2 criterion: flat memory for a 2 GB video)

From `e2e/performance.spec.ts` (`QRSENDR_PERF_MB=2048`), receiving into a folder:

| Phone engine | Time | Throughput | Peak JS heap (PC / phone) | Browser RSS growth (PC / phone) |
| --- | --- | --- | --- | --- |
| Chromium | 68.6 s | 30 MB/s | 5 MB / 4 MB | 70 MB / 53 MB |
| WebKit | 62.7 s | 33 MB/s | 5 MB / n/a | 77 MB / 55 MB |

The 2 GB file arrives byte-identical (verified by segment hashes). Memory stays flat: the 256 MB run shows the same ~65 MB RSS growth as the 2 GB run. The test asserts growth stays under 256 MB, or under half the file size, whichever is smaller.

## How to reproduce

```bash
pnpm test:e2e pairing                         # connect time
QRSENDR_PERF_MB=2048 pnpm test:e2e performance # throughput + memory, 2 GB
node tools/bench/dc-throughput.mjs webkit     # raw channel benchmark (run from apps/web for module resolution)
```
