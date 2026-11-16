#!/usr/bin/env bash
# Build a self-contained Windows folder: pcdrop.exe + the built site.
# Cross-compiles from Linux/WSL using zig (tools/zigcc-windows); needs:
#   rustup target add x86_64-pc-windows-gnu
#   zig >= 0.14 (ZIG_WINDOWS=/path/to/zig, default ~/.local/opt/zig-x86_64-linux-0.14.1/zig)
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="$ROOT/dist/pcdrop-windows"
cd "$ROOT"

pnpm --filter @pc-drop/web build
PATH="$ROOT/tools/win-bin:$PATH" \
  CARGO_TARGET_X86_64_PC_WINDOWS_GNU_LINKER="$ROOT/tools/zigcc-windows" \
  cargo build --release -p pcdrop-signal --target x86_64-pc-windows-gnu

rm -rf "$OUT"
mkdir -p "$OUT"
cp target/x86_64-pc-windows-gnu/release/pcdrop-signal.exe "$OUT/pcdrop.exe"
cp -r apps/web/dist "$OUT/web"
find "$OUT/web" -name '*.map' -delete
cat > "$OUT/README.txt" <<'TXT'
PC Drop: iPhone to PC transfer
==============================

1. Double-click pcdrop.exe. A console window opens and your browser shows PC Drop.
   If Windows Firewall asks, allow access on PRIVATE networks (your phone connects through it).
2. Use Chrome or Edge on this PC (http://localhost:8787).
3. Scan the QR code with your iPhone's Camera app and tap the link.
   The phone and the PC must be on the same Wi-Fi.
4. Choose photos on the phone, then accept on the PC.

Close the console window (or press Ctrl+C) to stop PC Drop.

Phone can't open the page?
  - Check the phone is on the same Wi-Fi as the PC (not a guest network).
  - Windows only lets the phone in on networks marked "Private": Settings >
    Network & internet > Wi-Fi > (your network) > Private network. Or allow
    pcdrop.exe in Windows Defender Firewall for Public networks too.
  - Type the address shown in this window into Safari by hand.

Options (set as environment variables before starting):
  PCDROP_ADDR=0.0.0.0:9000          use another port
  PCDROP_PUBLIC_ORIGIN=http://IP:8787  force the address used in the QR code
  PCDROP_NO_BROWSER=1               don't open the browser automatically
TXT
echo "Packaged: $OUT"
ls -la "$OUT"
