import { useEffect, useState, type ReactNode } from "react";
import QRCode from "qrcode";
import { formatBytes, formatDuration, formatRate } from "../lib/format.ts";
import type { LiveProgress } from "../lib/hooks.ts";
import type { PathInfo } from "../lib/peer.ts";
import { fileIconFor } from "./icons.tsx";

interface ShellProps {
  children: ReactNode;
  status?: ReactNode;
  action?: ReactNode;
  /** Start over: the logo and a footer button both trigger it, so nobody is ever stuck. */
  onStartOver?: () => void;
}

export function Shell({ children, status, action, onStartOver }: ShellProps) {
  const brand = (
    <>
      <img src="/icon.svg" alt="" width={22} height={22} />
      PC Drop
    </>
  );
  return (
    <div className="shell">
      <header className="top">
        {onStartOver ? (
          <button className="brand brand-button" onClick={onStartOver} aria-label="PC Drop: start over" data-testid="logo">
            {brand}
          </button>
        ) : (
          <a className="brand brand-button" href="/" aria-label="PC Drop home">
            {brand}
          </a>
        )}
        {action}
      </header>
      <main>
        {status && <div className="status-row">{status}</div>}
        {children}
      </main>
      {onStartOver && (
        <footer className="foot">
          <button className="link small" data-testid="start-over" onClick={onStartOver}>
            Stuck? Start over
          </button>
        </footer>
      )}
    </div>
  );
}

interface CardProps {
  children: ReactNode;
  tone?: "error" | "warn";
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
          {path?.rttMs != null && ` · ${path.rttMs < 1 ? "<1" : path.rttMs} ms`}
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
      aria-label="QR code to open PC Drop on your phone"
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
        <span>
          {formatBytes(done)} of {formatBytes(total)}
        </span>
        {paused ? (
          <span>Paused</span>
        ) : (
          <span>
            {progress && progress.rate > 0 && `${formatRate(progress.rate)}`}
            {progress && !Number.isNaN(progress.eta) && progress.rate > 0 ? ` · ${formatDuration(progress.eta)} left` : ""}
          </span>
        )}
      </div>
    </div>
  );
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
