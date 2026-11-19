/**
 * Scan the PC's QR code from inside the page, with the phone's camera.
 * The decoder (jsQR) loads only when the scanner opens.
 */
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { pairingUrl } from "../lib/pairing.ts";
import { isApple } from "../lib/persist.ts";
import { CloseIcon } from "./icons.tsx";

export function canScanInPage(): boolean {
  return window.isSecureContext && !!navigator.mediaDevices?.getUserMedia;
}

/** On-screen size of the framing square, in CSS px. */
const guideSize = (w: number, h: number) => Math.min(w * 0.7, h * 0.6, 320);

type ZoomTrack = MediaStreamTrack;
/** `zoom` is a real capability on phones but not yet in TypeScript's DOM types. */
type ZoomCapabilities = MediaTrackCapabilities & { zoom?: { min: number; max: number } };

export function QrScanner({ onClose }: { onClose(): void }) {
  const video = useRef<HTMLVideoElement>(null);
  const track = useRef<ZoomTrack | null>(null);
  const [message, setMessage] = useState("Point at the code on your PC");
  const [error, setError] = useState<string | null>(null);
  const [zoom, setZoom] = useState<{ value: number; max: number } | null>(null);

  useEffect(() => {
    let stream: MediaStream | null = null;
    let stopped = false;
    let timer = 0;
    let pass = 0;
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d", { willReadFrequently: true });

    (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: false,
          // A sharper feed makes a QR code on a screen readable from further away.
          video: { facingMode: { ideal: "environment" }, width: { ideal: 1920 }, height: { ideal: 1080 } },
        });
      } catch (err) {
        const denied = err instanceof DOMException && (err.name === "NotAllowedError" || err.name === "SecurityError");
        setError(
          !denied
            ? "No camera found"
            : isApple()
              ? "Camera blocked. Allow it in Settings › Safari › Camera."
              : "Camera blocked. Allow it in the browser's site settings.",
        );
        return;
      }
      if (stopped) return stream.getTracks().forEach((t) => t.stop());
      const t = stream.getVideoTracks()[0] as ZoomTrack | undefined;
      track.current = t ?? null;
      // Start zoomed in (2×) where the camera supports it: the code fills more of the frame.
      const caps = t?.getCapabilities?.() as ZoomCapabilities | undefined;
      if (t && caps?.zoom && caps.zoom.max > caps.zoom.min) {
        const value = Math.min(2, caps.zoom.max);
        await t.applyConstraints({ advanced: [{ zoom: value } as MediaTrackConstraintSet] }).catch(() => {});
        setZoom({ value, max: caps.zoom.max });
      }
      const el = video.current!;
      el.srcObject = stream;
      await el.play().catch(() => {});
      const { default: jsQR } = await import("jsqr");

      const decode = () => {
        if (stopped) return;
        if (el.readyState >= el.HAVE_CURRENT_DATA && ctx && el.videoWidth) {
          const vw = el.videoWidth;
          const vh = el.videoHeight;
          let sx = 0;
          let sy = 0;
          let sw = vw;
          let sh = vh;
          // Alternate: the framed square at full detail, then the whole frame (in case the code is off-centre).
          if (pass++ % 2 === 0) {
            const shown = Math.max(el.clientWidth / vw, el.clientHeight / vh); // object-fit: cover
            const side = Math.min(vw, vh, (guideSize(el.clientWidth, el.clientHeight) / shown) * 1.15);
            sx = (vw - side) / 2;
            sy = (vh - side) / 2;
            sw = sh = side;
          }
          const scale = Math.min(1, 800 / Math.max(sw, sh));
          canvas.width = Math.round(sw * scale);
          canvas.height = Math.round(sh * scale);
          ctx.drawImage(el, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
          const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
          const code = jsQR(img.data, img.width, img.height, { inversionAttempts: "dontInvert" });
          if (code?.data) {
            const url = pairingUrl(code.data);
            if (url) {
              stopped = true;
              setMessage("Connecting…");
              location.assign(url.href);
              return;
            }
            setMessage("Not a PC Drop code");
          }
        }
        timer = window.setTimeout(decode, 80);
      };
      decode();
    })();

    return () => {
      stopped = true;
      clearTimeout(timer);
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, []);

  const toggleZoom = () => {
    const t = track.current;
    if (!t || !zoom) return;
    const value = zoom.value > 1 ? 1 : Math.min(2, zoom.max);
    void t.applyConstraints({ advanced: [{ zoom: value } as MediaTrackConstraintSet] }).then(() => setZoom({ ...zoom, value }));
  };

  // Rendered into <body>: inside an animated card, `position: fixed` would be relative to
  // the card (transforms create a containing block) instead of the whole screen.
  return createPortal(
    <div className="scanner" role="dialog" aria-modal="true" aria-label="Scan QR code" data-testid="scanner">
      <video ref={video} playsInline muted aria-hidden />
      <div className="scanner-guide" aria-hidden>
        <span />
        <span />
        <span />
        <span />
      </div>
      <button className="scanner-close" onClick={onClose} aria-label="Close scanner">
        <CloseIcon size={22} />
      </button>
      <div className="scanner-bottom">
        {zoom && (
          <button className="scanner-zoom" onClick={toggleZoom} aria-label={`Zoom ${zoom.value > 1 ? "out" : "in"}`}>
            {zoom.value > 1 ? "2×" : "1×"}
          </button>
        )}
        <p className="scanner-status" role="status">
          {error ?? message}
        </p>
      </div>
    </div>,
    document.body,
  );
}

/** "Scan QR code" that opens the in-page scanner, or explains the Camera app where that isn't possible. */
export function ScanQrButton({ label = "Scan QR code", primary = true }: { label?: string; primary?: boolean }) {
  const [open, setOpen] = useState(false);
  if (!canScanInPage()) {
    return <p className="small muted">Scan the code on your PC with the Camera app.</p>;
  }
  return (
    <>
      <button className={`btn btn-block${primary ? "" : " btn-secondary"}`} data-testid="scan-qr" onClick={() => setOpen(true)}>
        <QrIconInline /> {label}
      </button>
      {open && <QrScanner onClose={() => setOpen(false)} />}
    </>
  );
}

function QrIconInline() {
  return (
    <svg width={18} height={18} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M4 8V5a1 1 0 0 1 1-1h3M16 4h3a1 1 0 0 1 1 1v3M20 16v3a1 1 0 0 1-1 1h-3M8 20H5a1 1 0 0 1-1-1v-3M8 12h8" />
    </svg>
  );
}
