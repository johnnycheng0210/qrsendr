import { useEffect, useState, type ReactNode } from "react";
import QRCode from "qrcode";
import { formatBytes, formatDuration, formatRate } from "../lib/format.ts";
import type { LiveProgress } from "../lib/hooks.ts";

export function Shell({ children, subtitle }: { children: ReactNode; subtitle?: string }) {
  return (
    <div className="shell">
      <header className="brand">
        <img src="/icon.svg" alt="" width={28} height={28} />
        <span>PC Drop</span>
        {subtitle && <span className="brand-sub">{subtitle}</span>}
      </header>
      <main>{children}</main>
    </div>
  );
}

export function Card({ children, tone, testId }: { children: ReactNode; tone?: "error" | "success" | "warn"; testId?: string }) {
  return (
    <section className={`card${tone ? ` card-${tone}` : ""}`} data-testid={testId}>
      {children}
    </section>
  );
}

export function Spinner({ label }: { label: string }) {
  return (
    <div className="spinner-row" role="status">
      <span className="spinner" aria-hidden />
      <span>{label}</span>
    </div>
  );
}

export function StatusPill({ status, children }: { status: "ok" | "busy" | "bad"; children: ReactNode }) {
  return (
    <span className={`pill pill-${status}`} data-testid="status">
      <span className="dot" aria-hidden />
      {children}
    </span>
  );
}

export function QrCode({ value, size = 260 }: { value: string; size?: number }) {
  const [svg, setSvg] = useState<string>("");
  useEffect(() => {
    let live = true;
    QRCode.toString(value, { type: "svg", errorCorrectionLevel: "M", margin: 1, color: { dark: "#0f172a", light: "#ffffff" } })
      .then((out) => live && setSvg(out))
      .catch(() => live && setSvg(""));
    return () => {
      live = false;
    };
  }, [value]);
  return (
    <div
      className="qr"
      style={{ width: size, height: size }}
      role="img"
      aria-label="QR code to open PC Drop on your phone"
      data-testid="qr"
      // SVG markup produced locally by the qrcode library from our own URL.
      dangerouslySetInnerHTML={{ __html: svg }}
    />
  );
}

export function ProgressBar({ value, max, label }: { value: number; max: number; label: string }) {
  const pct = max > 0 ? Math.min(100, (value / max) * 100) : 100;
  return (
    <div className="progress" role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(pct)}>
      <div className="progress-fill" style={{ transform: `scaleX(${pct / 100})` }} />
    </div>
  );
}

export function ProgressStats({ progress }: { progress: LiveProgress | null }) {
  if (!progress) return null;
  return (
    <div className="stats" data-testid="progress-stats">
      <span>
        {formatBytes(progress.done)} of {formatBytes(progress.total)}
      </span>
      <span>{formatRate(progress.rate)}</span>
      <span>{Number.isNaN(progress.eta) ? "" : `${formatDuration(progress.eta)} left`}</span>
    </div>
  );
}

export interface FileRow {
  id: number;
  name: string;
  size: number;
  status?: "waiting" | "active" | "done";
}

export function FileList({ files, limit = 50 }: { files: FileRow[]; limit?: number }) {
  const shown = files.slice(0, limit);
  return (
    <ul className="files">
      {shown.map((f) => (
        <li key={f.id} className={`file file-${f.status ?? "waiting"}`}>
          <span className="file-icon" aria-hidden>
            {f.status === "done" ? "✓" : iconFor(f.name)}
          </span>
          <span className="file-name" title={f.name}>
            {f.name}
          </span>
          <span className="file-size">{formatBytes(f.size)}</span>
        </li>
      ))}
      {files.length > limit && <li className="file more">and {files.length - limit} more…</li>}
    </ul>
  );
}

function iconFor(name: string): string {
  const ext = name.split(".").pop()?.toLowerCase() ?? "";
  if (["heic", "heif", "jpg", "jpeg", "png", "gif", "webp", "dng", "raw"].includes(ext)) return "🖼";
  if (["mov", "mp4", "m4v", "hevc", "avi"].includes(ext)) return "🎞";
  return "📄";
}
