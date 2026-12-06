import { useEffect, useState, type ReactNode } from "react";
import QRCode from "qrcode";
import { formatBytes, formatDuration } from "../lib/format.ts";
import type { LiveProgress } from "../lib/hooks.ts";
import type { PathInfo } from "../lib/peer.ts";
import { fileIconFor } from "./icons.tsx";

export function Shell({ children, status, action }: { children: ReactNode; status?: ReactNode; action?: ReactNode }) {
  return (
    <div className="shell">
      <header className="top">
        <div className="brand">
          <img src="/icon.svg" alt="" width={28} height={28} />
          <div className="brand-text">
            <span className="brand-name">QRdrop</span>
            {/* First impressions only: once paired, the header holds the Disconnect controls. */}
            {!action && <span className="tagline">Seamlessly move photos between devices.</span>}
          </div>
        </div>
        {action}
      </header>
      <main>
        {status && <div className="status-row">{status}</div>}
        {children}
      </main>
    </div>
  );
}

interface CardProps {
  children: ReactNode;
  /** error: something went wrong. warn: waiting on the network. info: a normal ending (declined, cancelled by the other device). */
  tone?: "error" | "warn" | "info";
  testId?: string;
  center?: boolean;
}

/** A panel that fades/slides in when it mounts (give it a `key` to replay on state changes). */
export function Card({ children, tone, testId, center }: CardProps) {
  return (
    <section className={["card", tone && `card-${tone}`, center && "center"].filter(Boolean).join(" ")} data-testid={testId}>
      {children}
    </section>
  );
}

export function Hero({ icon, title, sub }: { icon?: ReactNode; title: ReactNode; sub?: ReactNode }) {
  return (
    <div className="hero">
      {icon && <div className="hero-icon">{icon}</div>}
      <h1>{title}</h1>
      {sub && <p className="muted">{sub}</p>}
    </div>
  );
}

export function Spinner({ label }: { label?: string }) {
  return (
    <div className="spinner-row" role="status">
      <span className="spinner" aria-hidden />
      {label && <span>{label}</span>}
    </div>
  );
}

const PATH_LABEL: Record<PathInfo["kind"], string> = {
  lan: "Same network",
  internet: "Different networks",
  relay: "Relayed",
  unknown: "",
};

/** "● Connected to iPhone · Same network · 4 ms" */
export function ConnectionPill({ label, path, busy }: { label: string; path?: PathInfo | null; busy?: boolean }) {
  const route = path ? PATH_LABEL[path.kind] : "";
  const warn = path?.kind === "internet" || path?.kind === "relay";
  return (
    <span className={`pill${busy ? " pill-busy" : ""}${warn ? " pill-warn" : ""}`} data-testid="status" title={warn ? "Traffic leaves your local network. Put both devices on the same Wi-Fi for full speed." : undefined}>
      <span className="dot" aria-hidden />
      <span>{label}</span>
      {route && (
        <span className="pill-meta" data-testid="path">
          {route}
        </span>
      )}
    </span>
  );
}

export function QrCode({ value }: { value: string }) {
  const [svg, setSvg] = useState("");
  useEffect(() => {
    let live = true;
    QRCode.toString(value, { type: "svg", errorCorrectionLevel: "M", margin: 0, color: { dark: "#111111", light: "#ffffff" } })
      .then((out) => live && setSvg(out))
      .catch(() => live && setSvg(""));
    return () => {
      live = false;
    };
  }, [value]);
  return (
    <div
      key={value}
      className="qr"
      role="img"
      aria-label="QR code to open QRdrop on your phone"
      data-testid="qr"
      // SVG markup produced locally by the qrcode library from our own URL.
      dangerouslySetInnerHTML={{ __html: svg }}
    />
  );
}

/** Big percentage, a thin bar, and one muted line of stats. */
export function Progress({ progress, total, paused }: { progress: LiveProgress | null; total: number; paused?: boolean }) {
  const done = progress?.done ?? 0;
  const pct = total > 0 ? Math.min(100, (done / total) * 100) : 100;
  return (
    <div className={`progress-block${paused ? " paused" : ""}`}>
      <div className="pct" aria-hidden>
        {Math.floor(pct)}
        <span>%</span>
      </div>
      <div className="bar" role="progressbar" aria-label="Transfer progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(pct)}>
        <div className="bar-fill" style={{ transform: `scaleX(${pct / 100})` }} />
      </div>
      <div className="stats" data-testid="progress-stats">
        <span>{paused ? "Paused" : timeLeft(progress)}</span>
      </div>
    </div>
  );
}

/** Only a believable estimate: none while stalled or for absurd values. */
const MAX_ETA_S = 24 * 3600;
export function timeLeft(p: LiveProgress | null): string {
  if (!p || !(p.rate > 0) || !Number.isFinite(p.eta) || p.eta > MAX_ETA_S) return "";
  return `About ${formatDuration(p.eta)} left`;
}

export interface FileRow {
  id: number;
  name: string;
  size: number;
  type?: string;
  status?: "waiting" | "active" | "done";
}

export function FileList({ files, limit = 5 }: { files: FileRow[]; limit?: number }) {
  const [expanded, setExpanded] = useState(false);
  const shown = expanded ? files : files.slice(0, limit);
  return (
    <ul className="files">
      {shown.map((f) => (
        <li key={f.id} className={`file file-${f.status ?? "waiting"}`}>
          <span className="file-icon">{fileIconFor(f.name, f.type)}</span>
          <span className="file-name" title={f.name}>
            {f.name}
          </span>
          <span className="file-size">{formatBytes(f.size)}</span>
          <span className="file-state" aria-hidden />
        </li>
      ))}
      {files.length > shown.length && (
        <li className="file more">
          <button className="link" onClick={() => setExpanded(true)}>
            +{files.length - shown.length} more
          </button>
        </li>
      )}
    </ul>
  );
}
