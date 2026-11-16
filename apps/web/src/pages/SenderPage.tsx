import { useEffect, useMemo, useRef } from "react";
import { Card, FileList, ProgressBar, ProgressStats, Shell, Spinner, StatusPill, type FileRow } from "../components/ui.tsx";
import { formatBytes, formatDuration, plural } from "../lib/format.ts";
import { useLiveProgress, useStore, useWakeLock } from "../lib/hooks.ts";
import { SenderSession, type SenderSnapshot } from "../lib/sender-session.ts";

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

  return (
    <Shell subtitle="on this iPhone">
      <SenderStatus snap={snap} session={session} />
      {snap.phase === "connected" && (!t || t.state === "complete" || t.state === "rejected" || t.state === "failed") && (
        <Picker onFiles={(files) => session.send(files)} again={!!t} />
      )}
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
        </div>
      );
    case "reconnecting":
      return (
        <Card tone="warn" testId="reconnecting">
          <Spinner label="Reconnecting to your PC…" />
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

function Picker({ onFiles, again }: { onFiles: (files: File[]) => void; again: boolean }) {
  const media = useRef<HTMLInputElement>(null);
  const any = useRef<HTMLInputElement>(null);
  const pick = (input: HTMLInputElement | null) => {
    if (!input?.files?.length) return;
    onFiles(Array.from(input.files));
    input.value = ""; // allow picking the same files again
  };
  return (
    <Card testId="picker">
      <h1>{again ? "Send more" : "What do you want to send?"}</h1>
      <button className="btn btn-big" onClick={() => media.current?.click()}>
        Choose photos & videos
      </button>
      <button className="btn btn-secondary btn-big" onClick={() => any.current?.click()}>
        Choose files
      </button>
      <p className="small muted">PC Drop sends files byte for byte. It never compresses them.</p>
      <input ref={media} type="file" multiple accept="image/*,video/*" hidden data-testid="pick-media" onChange={(e) => pick(e.currentTarget)} />
      <input ref={any} type="file" multiple hidden data-testid="pick-files" onChange={(e) => pick(e.currentTarget)} />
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
