/**
 * Scan the PC's QR code from inside the page, with the phone's camera.
 * The decoder (jsQR) loads only when the scanner opens.
 */
import { useEffect, useRef, useState } from "react";
import { pairingUrl } from "../lib/pairing.ts";
import { CloseIcon } from "./icons.tsx";

export function canScanInPage(): boolean {
  return window.isSecureContext && !!navigator.mediaDevices?.getUserMedia;
}

export function QrScanner({ onClose }: { onClose(): void }) {
  const video = useRef<HTMLVideoElement>(null);
  const [message, setMessage] = useState("Point your camera at the QR code on your PC.");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let stream: MediaStream | null = null;
    let stopped = false;
    let frame = 0;
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d", { willReadFrequently: true });

    (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" }, audio: false });
      } catch (err) {
        const denied = err instanceof DOMException && (err.name === "NotAllowedError" || err.name === "SecurityError");
        setError(denied ? "Camera access was denied. Allow it in Safari, or scan with the Camera app instead." : "No camera available. Scan with the Camera app instead.");
        return;
      }
      if (stopped) return stream.getTracks().forEach((t) => t.stop());
      const el = video.current!;
      el.srcObject = stream;
      await el.play().catch(() => {});
      const { default: jsQR } = await import("jsqr");
      const tick = () => {
        if (stopped) return;
        if (el.readyState >= el.HAVE_CURRENT_DATA && ctx && el.videoWidth) {
          // Decode a downscaled frame: plenty for a QR code on a screen, and fast.
          const scale = Math.min(1, 640 / el.videoWidth);
          canvas.width = Math.round(el.videoWidth * scale);
          canvas.height = Math.round(el.videoHeight * scale);
          ctx.drawImage(el, 0, 0, canvas.width, canvas.height);
          const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
          const code = jsQR(img.data, img.width, img.height, { inversionAttempts: "dontInvert" });
          if (code?.data) {
            const url = pairingUrl(code.data);
            if (url) {
              stopped = true;
              setMessage("Found it. Connecting…");
              location.assign(url.href);
              return;
            }
            setMessage("That's not a PC Drop code. Scan the one shown on your PC.");
          }
        }
        frame = requestAnimationFrame(tick);
      };
      frame = requestAnimationFrame(tick);
    })();

    return () => {
      stopped = true;
      cancelAnimationFrame(frame);
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, []);

  return (
    <div className="scanner" role="dialog" aria-modal="true" aria-label="Scan QR code" data-testid="scanner">
      <video ref={video} playsInline muted aria-hidden />
      <div className="scanner-frame" aria-hidden />
      <div className="scanner-bar">
        <p role="status">{error ?? message}</p>
        <button className="chip" onClick={onClose} aria-label="Close the scanner">
          <CloseIcon size={16} /> Close
        </button>
      </div>
    </div>
  );
}

/** "Scan QR code" that opens the in-page scanner, or explains the Camera app where that isn't possible. */
export function ScanQrButton({ label = "Scan QR code", primary = true }: { label?: string; primary?: boolean }) {
  const [open, setOpen] = useState(false);
  if (!canScanInPage()) {
    return <p className="small muted">Open your iPhone's Camera app and point it at the QR code on your PC.</p>;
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
