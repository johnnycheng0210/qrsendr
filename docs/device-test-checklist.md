# On-device test checklist (iPhone + Windows PC)

Setup: run `dist/qrdrop-windows/qrdrop.exe` on the PC (allow it on private networks), open http://localhost:8787 in Chrome or Edge, and put both devices on the same home Wi-Fi.

| # | Check | Expect |
| --- | --- | --- |
| 1 | Scan the QR code with the iPhone Camera, tap the link | Both pages say "Connected" within about 3 s |
| 2 | **Choose photos & videos** → 3 photos (HEIC) | The PC prompt lists `.HEIC` names. Note whether they arrive as `.HEIC` or `.JPG` (spike Q1) |
| 3 | **Choose files** → Choose File → a HEIC in Files | Arrives as `.HEIC`, same size as on the phone |
| 4 | A 30-second 4K video (about 90 MB) | Arrives in under 10 s. Check it plays on the PC |
| 5 | Accept with "Choose folder and accept" | Files appear in that folder. Sending the same file again saves `name (1).ext` |
| 6 | Lock the iPhone mid-transfer, wait 10 s, unlock | Phone shows "Reconnecting…", then the transfer continues and completes |
| 7 | Turn Wi-Fi off and on mid-transfer (phone) | Same as #6 |
| 8 | Decline on the PC | Phone shows "Declined on the PC" |
| 9 | Cancel on the phone mid-transfer | PC shows "Cancelled by sender". No partial file is left in the folder |
| 10 | Leave the PC page open for over 10 minutes without scanning | The QR code changes by itself, and the old one no longer works |
| 11 | Guest Wi-Fi / client isolation (if available) | Both sides show "Your network is blocking the connection" within about 15 s |
| 11b | Same as #11, then follow the hotspot tip: phone hotspot on, PC joins it, Try again | Connects. Pill says "Same network". Note whether the phone's mobile-data counter grows by roughly the file size (it shouldn't) |
| 12 | `chrome://webrtc-internals` on the PC during a transfer | Selected candidate pair is `host` or `srflx`, not `relay` (spike Q2) |

Record results in [spikes.md](spikes.md).
