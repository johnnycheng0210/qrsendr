import { useEffect, useState } from "react";
import { plural } from "../lib/format.ts";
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
  const testId = `${testPrefix}-${t.state}`;

  if (t.state === "awaiting-accept") {
    return (
      <Card center testId={testId}>
        <Spinner label={`Waiting for ${peer} to accept…`} />
        <FileList files={rows} limit={3} />
        <button className="btn btn-quiet btn-block" data-testid={`${testPrefix}-cancel`} onClick={onCancel}>
          Cancel
        </button>
      </Card>
    );
  }

  if (moving) {
    const label = t.state === "interrupted" ? (stuck ? "Connection lost" : "Reconnecting…") : t.state === "finishing" ? "Finishing…" : "Sending";
    return (
      <Card testId={testId}>
        <span className="eyebrow">{label}</span>
        <Progress progress={live} total={t.totalBytes} paused={t.state === "interrupted"} />
        <p className="small muted">{stuck ? "Still trying. Same Wi‑Fi on both?" : "Keep this page open."}</p>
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
        <Hero title={`Sent ${count}`} />
        <button className="btn btn-big" data-testid={`${testPrefix}-dismiss`} onClick={onDismiss}>
          {doneLabel}
        </button>
      </Card>
    );
  }

  // Rejected or failed. The other device declining or cancelling is a normal ending (calm,
  // just OK); anything else is an error with the option to send the same files again.
  const declined = /^Declined/.test(t.detail ?? "");
  const cancelled = /^Cancelled/.test(t.detail ?? "");
  const normal = declined || cancelled;
  return (
    <Card center tone={normal ? "info" : "error"} testId={testId}>
      <Hero
        icon={<AlertIcon size={26} />}
        title={declined ? `${peer} declined` : cancelled ? `Cancelled on your ${peer}` : "Stopped"}
        sub={normal ? undefined : t.detail}
      />
      <div className={`actions${normal ? " single" : ""}`}>
        {!normal && (
          <button className="btn" data-testid={`${testPrefix}-retry`} onClick={onRetry}>
            Send again
          </button>
        )}
        <button className="btn btn-secondary" data-testid={`${testPrefix}-dismiss`} onClick={onDismiss}>
          {normal ? "OK" : "Close"}
        </button>
      </div>
    </Card>
  );
}
