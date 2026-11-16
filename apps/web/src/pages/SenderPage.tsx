import { useEffect, useMemo, useState } from "react";
import { AlertIcon, AnimatedCheck, FileIcon, PhotoIcon, WifiOffIcon } from "../components/icons.tsx";
import { Card, ConnectionPill, FileList, Hero, Progress, Shell, Spinner, type FileRow } from "../components/ui.tsx";
import { formatBytes, formatDuration, plural } from "../lib/format.ts";
import { useLiveProgress, useStore, useWakeLock } from "../lib/hooks.ts";
import { SenderSession, type SenderSnapshot } from "../lib/sender-session.ts";

const MEDIA_INPUT = "pcdrop-pick-media";
const FILES_INPUT = "pcdrop-pick-files";
/** A paused transfer that hasn't recovered after this long is shown as broken. */
const STUCK_AFTER_MS = 20_000;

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

  const idle = !t || t.state === "complete" || t.state === "rejected" || t.state === "failed";
  const status =
    snap.phase === "connected" || snap.phase === "reconnecting" ? (
      <ConnectionPill label="Connected to PC" path={snap.path} busy={snap.phase === "reconnecting"} />
    ) : null;

  return (
    <Shell
      status={status}
      action={
        status && (
          <button className="link small" data-testid="disconnect" onClick={() => session.disconnect()}>
            Disconnect
          </button>
        )
      }
    >
      <input id={MEDIA_INPUT} className="visually-hidden" type="file" multiple accept="image/*,video/*" tabIndex={-1} data-testid="pick-media" onChange={(e) => pick(e.currentTarget)} />
      <input id={FILES_INPUT} className="visually-hidden" type="file" multiple tabIndex={-1} data-testid="pick-files" onChange={(e) => pick(e.currentTarget)} />
      {t ? (
        <TransferCard key={`${t.transferId}-${t.state}`} snap={snap} session={session} />
      ) : snap.phase === "connected" && idle ? (
        <Picker key="picker" />
      ) : (
        <StatusCard key={snap.phase} snap={snap} session={session} />
      )}
    </Shell>
  );
}

function StatusCard({ snap, session }: { snap: SenderSnapshot; session: SenderSession }) {
  switch (snap.phase) {
    case "joining":
    case "connecting":
    case "connected":
      return (
        <Card center testId="connecting">
          <Spinner label="Connecting to your PC…" />
        </Card>
      );
    case "reconnecting":
      return (
        <Card center tone="warn" testId="reconnecting">
          <Spinner label="Reconnecting to your PC…" />
          <p className="small muted">If PC Drop was closed on the PC, open it again there and scan the new code.</p>
        </Card>
      );
    case "blocked":
      return (
        <Card center tone="error" testId="blocked">
          <Hero
            icon={<WifiOffIcon size={26} />}
            title="Your network is blocking the connection"
            sub="Make sure your phone and PC are on the same Wi‑Fi, not a guest network."
          />
          <button className="btn btn-block" onClick={() => session.retryConnection()}>
            Try again
          </button>
        </Card>
      );
    case "ended":
      return (
        <Card center tone="error" testId="ended">
          <Hero icon={<AlertIcon size={26} />} title={snap.error ?? "This link no longer works."} sub="Open PC Drop on your PC and scan its QR code." />
        </Card>
      );
  }
}

/**
 * Native <label for> opens the file picker on the first tap on iOS; a JS
 * `input.click()` from a button is less reliable there.
 */
function Picker() {
  return (
    <Card center testId="picker">
      <Hero title="Send to your PC" sub="Original quality, straight over your Wi‑Fi." />
      <div className="actions single">
        <label htmlFor={MEDIA_INPUT} className="btn btn-big" role="button">
          <PhotoIcon size={20} /> Photos & videos
        </label>
        <label htmlFor={FILES_INPUT} className="btn btn-secondary btn-big" role="button">
          <FileIcon size={20} /> Files
        </label>
      </div>
    </Card>
  );
}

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

function TransferCard({ snap, session }: { snap: SenderSnapshot; session: SenderSession }) {
  const t = snap.transfer!;
  const moving = t.state === "sending" || t.state === "finishing" || t.state === "interrupted";
  const live = useLiveProgress(() => {
    const p = session.progress();
    return p && { done: p.sent, total: p.total };
  }, moving);
  // The card remounts per state, so this counts time spent in the current state.
  const stuck = useElapsedSince(t.state === "interrupted") > STUCK_AFTER_MS && t.state === "interrupted";
  const rows: FileRow[] = t.files.map((f) => ({ ...f, status: t.state === "complete" ? "done" : "waiting" }));
  const count = plural(t.files.length, "file");
  const elapsed = t.finishedAt ? (t.finishedAt - t.startedAt) / 1000 : 0;

  if (t.state === "awaiting-accept") {
    return (
      <Card center testId="send-awaiting-accept">
        <Spinner label={`Waiting for your PC to accept ${count}…`} />
        <FileList files={rows} limit={3} />
        <button className="btn btn-quiet btn-block" data-testid="cancel" onClick={() => session.cancel()}>
          Cancel
        </button>
      </Card>
    );
  }

  if (moving) {
    return (
      <Card testId={`send-${t.state}`}>
        <span className="eyebrow">{t.state === "interrupted" ? (stuck ? "Connection lost" : "Reconnecting…") : t.state === "finishing" ? "Finishing…" : "Sending to your PC"}</span>
        <Progress progress={live} total={t.totalBytes} paused={t.state === "interrupted"} />
        {stuck ? (
          <p className="small muted">Still trying. Check that your phone and PC are on the same Wi‑Fi, or cancel and send again.</p>
        ) : (
          <p className="small muted">Keep this page open. If your phone locks, the transfer resumes when you unlock it.</p>
        )}
        <button className="btn btn-quiet btn-block" data-testid="cancel" onClick={() => session.cancel()}>
          Cancel
        </button>
      </Card>
    );
  }

  if (t.state === "complete") {
    return (
      <Card center testId="send-complete">
        <AnimatedCheck />
        <Hero title={`Sent ${count}`} sub={`${formatBytes(t.totalBytes)} in ${formatDuration(elapsed)}`} />
        <button className="btn btn-big" data-testid="dismiss" onClick={() => session.dismiss()}>
          Send more
        </button>
      </Card>
    );
  }

  // Rejected or failed. Offer to send the same files again unless the PC said no.
  const declined = t.detail === "Declined on the PC";
  return (
    <Card center tone="error" testId={`send-${t.state}`}>
      <Hero icon={<AlertIcon size={26} />} title={declined ? "The PC declined" : "Transfer stopped"} sub={declined ? undefined : t.detail} />
      <div className={`actions${declined ? " single" : ""}`}>
        {!declined && (
          <button className="btn" data-testid="retry" onClick={() => session.retry()}>
            Send again
          </button>
        )}
        <button className="btn btn-secondary" data-testid="dismiss" onClick={() => session.dismiss()}>
          {declined ? "OK" : "Close"}
        </button>
      </div>
    </Card>
  );
}
