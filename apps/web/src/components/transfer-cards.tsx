import { useEffect, useState } from "react";
import { formatBytes, formatDuration, plural } from "../lib/format.ts";
import { useLiveProgress } from "../lib/hooks.ts";
import type { OutgoingView } from "../lib/transfers.ts";
import { AlertIcon, AnimatedCheck } from "./icons.tsx";
import { Card, FileList, Hero, Progress, Spinner, type FileRow } from "./ui.tsx";

/** A paused transfer that hasn't recovered after this long is shown as broken. */
const STUCK_AFTER_MS = 20_000;

function useElapsedSince(active: boolean): number {
  const [since] = useState(() => Date.now());
  const [now, setNow] = useState(since);
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [active]);
  return now - since;
}

interface OutgoingCardProps {
  view: OutgoingView;
  /** "PC", "iPhone": the device receiving. */
  peer: string;
  progress(): { done: number; total: number } | null;
  onCancel(): void;
  onRetry(): void;
  onDismiss(): void;
  /** Prefix for data-testid ("send" → "send-complete"). */
  testPrefix: string;
  /** Label of the button that clears a completed transfer. */
  doneLabel?: string;
}

/** Progress and outcome of files this device is sending. Remount (via `key`) per state. */
export function OutgoingCard({ view: t, peer, progress, onCancel, onRetry, onDismiss, testPrefix, doneLabel = "Done" }: OutgoingCardProps) {
  const moving = t.state === "sending" || t.state === "finishing" || t.state === "interrupted";
  const live = useLiveProgress(progress, moving);
  const stuck = useElapsedSince(t.state === "interrupted") > STUCK_AFTER_MS && t.state === "interrupted";
  const rows: FileRow[] = t.files.map((f) => ({ ...f, status: t.state === "complete" ? "done" : "waiting" }));
  const count = plural(t.files.length, "file");
  const elapsed = t.finishedAt ? (t.finishedAt - t.startedAt) / 1000 : 0;
  const testId = `${testPrefix}-${t.state}`;

  if (t.state === "awaiting-accept") {
    return (
      <Card center testId={testId}>
        <Spinner label={`Waiting for your ${peer} to accept ${count}…`} />
        <FileList files={rows} limit={3} />
        <button className="btn btn-quiet btn-block" data-testid={`${testPrefix}-cancel`} onClick={onCancel}>
          Cancel
        </button>
      </Card>
    );
  }

  if (moving) {
    const label = t.state === "interrupted" ? (stuck ? "Connection lost" : "Reconnecting…") : t.state === "finishing" ? "Finishing…" : `Sending to your ${peer}`;
    return (
      <Card testId={testId}>
        <span className="eyebrow">{label}</span>
        <Progress progress={live} total={t.totalBytes} paused={t.state === "interrupted"} />
        {stuck ? (
          <p className="small muted">Still trying. Check that both devices are on the same Wi‑Fi, or cancel and send again.</p>
        ) : (
          <p className="small muted">Keep this page open. If a device locks, the transfer resumes when it's back.</p>
        )}
        <button className="btn btn-quiet btn-block" data-testid={`${testPrefix}-cancel`} onClick={onCancel}>
          Cancel
        </button>
      </Card>
    );
  }

  if (t.state === "complete") {
    return (
      <Card center testId={testId}>
        <AnimatedCheck />
        <Hero title={`Sent ${count}`} sub={`${formatBytes(t.totalBytes)} in ${formatDuration(elapsed)}`} />
        <button className="btn btn-big" data-testid={`${testPrefix}-dismiss`} onClick={onDismiss}>
          {doneLabel}
        </button>
      </Card>
    );
  }

  // Rejected or failed. Offer to send the same files again unless the other side said no.
  const declined = t.detail?.startsWith("Declined") ?? false;
  return (
    <Card center tone="error" testId={testId}>
      <Hero icon={<AlertIcon size={26} />} title={declined ? `Your ${peer} declined` : "Transfer stopped"} sub={declined ? undefined : t.detail} />
      <div className={`actions${declined ? " single" : ""}`}>
        {!declined && (
          <button className="btn" data-testid={`${testPrefix}-retry`} onClick={onRetry}>
            Send again
          </button>
        )}
        <button className="btn btn-secondary" data-testid={`${testPrefix}-dismiss`} onClick={onDismiss}>
          {declined ? "OK" : "Close"}
        </button>
      </div>
    </Card>
  );
}
