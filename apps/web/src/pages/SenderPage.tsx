import { useEffect, useMemo } from "react";
import { Card, FileList, ProgressBar, ProgressStats, Shell, Spinner, StatusPill, type FileRow } from "../components/ui.tsx";
import { formatBytes, formatDuration, plural } from "../lib/format.ts";
import { useLiveProgress, useStore, useWakeLock } from "../lib/hooks.ts";
import { deviceName } from "../lib/persist.ts";
import { SenderSession, type SenderSnapshot } from "../lib/sender-session.ts";

const MEDIA_INPUT = "pcdrop-pick-media";
const FILES_INPUT = "pcdrop-pick-files";

export function SenderPage({ roomId }: { roomId: string }) {
  const session = useMemo(() => new SenderSession(roomId), [roomId]);
  const snap = useStore(session);
  const t = snap.transfer;
  const active = !!t && (t.state === "sending" || t.state === "interrupted" || t.state === "finishing" || t.state === "awaiting-accept");
  useWakeLock(active);

  useEffect(() => {
    void session.start();
    (window as unknown as { __pcdrop?: unknown }).__pcdrop = session;
    const warn = (e: BeforeUnloadEvent) => {
      if (session.getSnapshot().transfer?.state === "sending") e.preventDefault();
    };
    window.addEventListener("beforeunload", warn);
    return () => {
      window.removeEventListener("beforeunload", warn);
      session.dispose();
    };
  }, [session]);

  // The file inputs live outside the conditional UI and are never unmounted. On iOS the
  // photo picker can background the page; if the input re-rendered meanwhile, the
  // selection was lost and the user had to pick again.
  const pick = (input: HTMLInputElement) => {
    if (!input.files?.length) return;
    session.send(Array.from(input.files));
    input.value = ""; // allow picking the same files again
  };

  return (
    <Shell subtitle={`on this ${deviceName()}`}>
      <input id={MEDIA_INPUT} className="visually-hidden" type="file" multiple accept="image/*,video/*" tabIndex={-1} data-testid="pick-media" onChange={(e) => pick(e.currentTarget)} />
      <input id={FILES_INPUT} className="visually-hidden" type="file" multiple tabIndex={-1} data-testid="pick-files" onChange={(e) => pick(e.currentTarget)} />
      <SenderStatus snap={snap} session={session} />
      {snap.phase === "connected" && (!t || t.state === "complete" || t.state === "rejected" || t.state === "failed") && <Picker again={!!t} />}
      {t && <TransferCard snap={snap} session={session} />}
    </Shell>
  );
}

function SenderStatus({ snap, session }: { snap: SenderSnapshot; session: SenderSession }) {
  switch (snap.phase) {
    case "joining":
    case "connecting":
      return (
        <Card testId="connecting">
          <Spinner label="Connecting to your PC…" />
        </Card>
      );
    case "connected":
      return (
        <div className="status-row">
          <StatusPill status="ok">Connected to PC</StatusPill>
          <button className="link small" data-testid="disconnect" onClick={() => session.disconnect()}>
            Disconnect
          </button>
        </div>
      );
    case "reconnecting":
      return (
        <Card tone="warn" testId="reconnecting">
          <Spinner label="Reconnecting to your PC…" />
          <p className="small muted">If PC Drop was closed on the PC, open it again there and scan the new QR code.</p>
        </Card>
      );
    case "blocked":
      return (
        <Card tone="error" testId="blocked">
          <h2>Your network is blocking the connection</h2>
          <p>This Wi-Fi won't let your iPhone and PC talk directly. Check both are on the same network (not a guest network), or connect the PC to your iPhone's Personal Hotspot.</p>
          <button className="btn" onClick={() => session.retryConnection()}>
            Try again
          </button>
        </Card>
      );
    case "ended":
      return (
        <Card tone="error" testId="ended">
          <h2>{snap.error ?? "This link no longer works."}</h2>
          <p className="muted">Open PC Drop on your PC and scan the new QR code.</p>
        </Card>
      );
  }
}

/**
 * Native <label for> opens the file picker on the first tap on iOS; a JS
 * `input.click()` from a button is less reliable there.
 */
function Picker({ again }: { again: boolean }) {
  return (
    <Card testId="picker">
      <h1>{again ? "Send more" : "What do you want to send?"}</h1>
      <label htmlFor={MEDIA_INPUT} className="btn btn-big" role="button">
        Choose photos & videos
      </label>
      <label htmlFor={FILES_INPUT} className="btn btn-secondary btn-big" role="button">
        Choose files
      </label>
      <p className="small muted">PC Drop sends files byte for byte. It never compresses them.</p>
    </Card>
  );
}

function TransferCard({ snap, session }: { snap: SenderSnapshot; session: SenderSession }) {
  const t = snap.transfer!;
  const moving = t.state === "sending" || t.state === "finishing" || t.state === "interrupted";
  const live = useLiveProgress(() => {
    const p = session.progress();
    return p && { done: p.sent, total: p.total };
  }, moving);
  const rows: FileRow[] = t.files.map((f) => ({ ...f, status: t.state === "complete" ? "done" : "waiting" }));
  const count = plural(t.files.length, "file");
  const elapsed = t.finishedAt ? (t.finishedAt - t.startedAt) / 1000 : 0;

  return (
    <Card tone={t.state === "complete" ? "success" : t.state === "rejected" || t.state === "failed" ? "error" : undefined} testId={`send-${t.state}`}>
      {t.state === "awaiting-accept" && <Spinner label={`Waiting for the PC to accept ${count}…`} />}
      {moving && (
        <>
          <h2>{t.state === "interrupted" ? "Paused: reconnecting…" : t.state === "finishing" ? "Finishing…" : `Sending ${count}`}</h2>
          <ProgressBar value={live?.done ?? 0} max={t.totalBytes} label="Send progress" />
          <ProgressStats progress={live} />
          <p className="small muted">Keep this page open. If your phone locks, unlock it and the transfer picks up where it stopped.</p>
        </>
      )}
      {t.state === "complete" && (
        <h2>
          Sent {count} ({formatBytes(t.totalBytes)}) in {formatDuration(elapsed)}
        </h2>
      )}
      {t.state === "rejected" && <h2>{t.detail ?? "The PC declined"}</h2>}
      {t.state === "failed" && <h2>Sending failed: {t.detail}</h2>}
      <FileList files={rows} limit={6} />
      <div className="actions">
        {t.state === "complete" || t.state === "rejected" || t.state === "failed" ? (
          <button className="btn btn-secondary" data-testid="dismiss" onClick={() => session.dismiss()}>
            OK
          </button>
        ) : (
          <button className="btn btn-ghost" data-testid="cancel" onClick={() => session.cancel()}>
            Cancel
          </button>
        )}
      </div>
    </Card>
  );
}
