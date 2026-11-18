import { useEffect, useMemo, useRef, useState } from "react";
import { AlertIcon, AnimatedCheck, CloseIcon, DownloadIcon, FileIcon, PhotoIcon, UploadIcon, WifiOffIcon } from "../components/icons.tsx";
import { OutgoingCard } from "../components/transfer-cards.tsx";
import { Card, ConnectionPill, FileList, Hero, Progress, Shell, Spinner, type FileRow } from "../components/ui.tsx";
import { formatBytes, plural } from "../lib/format.ts";
import { useLiveProgress, useStore, useWakeLock } from "../lib/hooks.ts";
import { canShareFiles, downloadFiles, shareFiles } from "../lib/save/stage.ts";
import { withMediaNames } from "../lib/naming.ts";
import { SenderSession, type SenderSnapshot } from "../lib/sender-session.ts";
import { ScanQrButton } from "../components/QrScanner.tsx";

const MEDIA_INPUT = "pcdrop-pick-media";
const FILES_INPUT = "pcdrop-pick-files";
const MOVING = new Set(["sending", "interrupted", "finishing", "awaiting-accept", "receiving", "pending"]);

export function SenderPage({ roomId }: { roomId: string }) {
  const session = useMemo(() => new SenderSession(roomId), [roomId]);
  const snap = useStore(session);
  const out = snap.transfer;
  const inc = snap.incoming;
  useWakeLock(MOVING.has(out?.state ?? "") || MOVING.has(inc?.state ?? ""));

  useEffect(() => {
    void session.start();
    (window as unknown as { __pcdrop?: unknown }).__pcdrop = session;
    const warn = (e: BeforeUnloadEvent) => {
      const s = session.getSnapshot();
      if (s.transfer?.state === "sending" || s.incoming?.state === "receiving" || (s.received.length > 0 && s.incoming?.state === "complete")) {
        e.preventDefault();
      }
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
  // How long iOS took between the tap and handing us the files (copying videos out of
  // Photos, downloading them from iCloud, converting formats). Shown so routes can be compared.
  const pickStarted = useRef<number | null>(null);
  const [prepSeconds, setPrepSeconds] = useState<number | null>(null);
  const pick = (input: HTMLInputElement) => {
    if (!input.files?.length) return;
    if (pickStarted.current !== null) setPrepSeconds((performance.now() - pickStarted.current) / 1000);
    pickStarted.current = null;
    const files = Array.from(input.files);
    // Library photos/videos get readable names (Photo_2026-11-18_14-32-05.heic);
    // "Files" picks are usually documents with names the user chose, so they're kept.
    session.send(input.id === MEDIA_INPUT ? withMediaNames(files) : files);
    input.value = ""; // allow picking the same files again
  };

  const paired = snap.phase === "connected" || snap.phase === "reconnecting";

  const startOver = () => {
    const busy = MOVING.has(out?.state ?? "") || MOVING.has(inc?.state ?? "");
    if (busy && !window.confirm("Stop the transfer and start over?")) return;
    session.disconnect();
    location.assign("/"); // the phone start page, with the QR scanner
  };

  return (
    <Shell
      onStartOver={startOver}
      status={
        paired && (
          <ConnectionPill
            label={snap.phase === "reconnecting" ? (snap.offline ? "Offline" : "Reconnecting…") : "Connected to PC"}
            path={snap.phase === "reconnecting" ? null : snap.path}
            busy={snap.phase === "reconnecting"}
          />
        )
      }
      action={
        paired && (
          <button className="chip" data-testid="disconnect" aria-label="Disconnect from your PC" onClick={() => session.disconnect()}>
            <CloseIcon size={16} /> Disconnect
          </button>
        )
      }
    >
      <input id={MEDIA_INPUT} className="visually-hidden" type="file" multiple accept="image/*,video/*" tabIndex={-1} aria-label="Choose photos and videos to send" data-testid="pick-media" onChange={(e) => pick(e.currentTarget)} />
      <input id={FILES_INPUT} className="visually-hidden" type="file" multiple tabIndex={-1} aria-label="Choose files to send" data-testid="pick-files" onChange={(e) => pick(e.currentTarget)} />

      {(snap.phase === "reconnecting" || snap.phase === "connecting" || snap.phase === "joining") && (
        <ReconnectCard key={`${snap.phase}-${snap.offline}`} snap={snap} session={session} />
      )}
      {inc && <IncomingCard key={`${inc.manifest.transferId}-${inc.state}`} snap={snap} session={session} />}
      {out && (
        <OutgoingCard
          key={`${out.transferId}-${out.state}`}
          view={out}
          peer="PC"
          progress={() => {
            const p = session.progress();
            return p && { done: p.sent, total: p.total };
          }}
          onCancel={() => session.cancel()}
          onRetry={() => session.retry()}
          onDismiss={() => session.dismiss()}
          testPrefix="send"
          doneLabel="Send more"
        />
      )}
      {out && !["complete", "failed", "rejected"].includes(out.state) && (
        <div className="add-more" data-testid="add-more">
          <span className="small muted">
            {snap.queued.count > 0
              ? `${plural(snap.queued.count, "more file")} queued (${formatBytes(snap.queued.bytes)}). ${snap.queued.count === 1 ? "It'll" : "They'll"} go next.`
              : "Add more while this sends:"}
          </span>
          <div className="row">
            <label htmlFor={MEDIA_INPUT} className="chip" role="button" onClick={() => (pickStarted.current = performance.now())}>
              <PhotoIcon size={16} /> Photos & videos
            </label>
            <label htmlFor={FILES_INPUT} className="chip" role="button" onClick={() => (pickStarted.current = performance.now())}>
              <FileIcon size={16} /> Files
            </label>
          </div>
        </div>
      )}
      {out && prepSeconds !== null && prepSeconds > 3 && (
        <details className="small muted center-text" data-testid="prep-time">
          <summary>Your iPhone took {Math.round(prepSeconds)} s to prepare these. Why?</summary>
          <p>
            Safari always asks Photos for a “most compatible” copy, so HEVC videos are converted to H.264 (and HEIC
            photos to JPEG) before PC Drop gets them, plus a download first if they're stored in iCloud. To skip it: set
            Settings › Camera › Formats to <strong>Most Compatible</strong> (new videos need no conversion), and Settings ›
            Photos to <strong>Download and Keep Originals</strong>. For an existing video, save it to Files first and send
            it with “Files”: that sends the original, unconverted.
          </p>
        </details>
      )}
      {!out && !inc && snap.phase === "connected" && <Picker key="picker" onPick={() => (pickStarted.current = performance.now())} />}
      {!out && !inc && !["connected", "reconnecting", "connecting", "joining"].includes(snap.phase) && <StatusCard key={snap.phase} snap={snap} session={session} />}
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
      return null; // see ReconnectCard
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
          <ScanQrButton />
        </Card>
      );
  }
}

/** Seconds since this component mounted (remount it to restart the count). */
function useSecondsSinceMount(): number {
  const [start] = useState(() => Date.now());
  const [now, setNow] = useState(start);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return (now - start) / 1000;
}

/** Can't reach the PC (yet). Says why as soon as we know, and offers a way out. */
function ReconnectCard({ snap, session }: { snap: SenderSnapshot; session: SenderSession }) {
  const seconds = useSecondsSinceMount();
  // Always a way out, e.g. when the phone is on the wrong network.
  const stop = (
    <button className="btn btn-quiet btn-block" data-testid="stop-reconnecting" onClick={() => session.disconnect()}>
      Stop and disconnect
    </button>
  );
  if (snap.offline) {
    return (
      <Card center tone="warn" testId="offline">
        <Hero icon={<WifiOffIcon size={26} />} title="You're offline" sub="Turn Wi‑Fi back on. PC Drop reconnects by itself and picks up where it left off." />
        {stop}
      </Card>
    );
  }
  if (seconds < 15) {
    return snap.phase !== "reconnecting" ? (
      <Card center testId="connecting">
        <Spinner label="Connecting to your PC…" />
        {stop}
      </Card>
    ) : (
      <Card center tone="warn" testId="reconnecting">
        <Spinner label="Reconnecting to your PC…" />
        {stop}
      </Card>
    );
  }
  return (
    <Card center tone="error" testId="unreachable">
      <Hero
        icon={<WifiOffIcon size={26} />}
        title="Can't reach your PC"
        sub="Check your phone is on the same Wi‑Fi as the PC, and that PC Drop is still open there."
      />
      <Spinner label="Retrying automatically…" />
      <p className="small muted">If your PC shows a QR code, scan it to connect again.</p>
      <ScanQrButton label="Scan the QR code" />
      {stop}
    </Card>
  );
}

/**
 * Native <label for> opens the file picker on the first tap on iOS; a JS
 * `input.click()` from a button is less reliable there.
 */
function Picker({ onPick }: { onPick(): void }) {
  return (
    <Card center testId="picker">
      <Hero title="Send to your PC" sub="Original quality, straight over your Wi‑Fi." />
      <div className="actions single">
        <label htmlFor={MEDIA_INPUT} className="btn btn-big" role="button" onClick={onPick}>
          <PhotoIcon size={20} /> Photos & videos
        </label>
        <label htmlFor={FILES_INPUT} className="btn btn-secondary btn-big" role="button" onClick={onPick}>
          <FileIcon size={20} /> Files
        </label>
      </div>
      <p className="small muted">Files sent from your PC will appear here.</p>
    </Card>
  );
}

/** Files coming from the PC: accept, progress, then save via the share sheet. */
function IncomingCard({ snap, session }: { snap: SenderSnapshot; session: SenderSession }) {
  const t = snap.incoming!;
  const receiving = t.state === "receiving";
  const live = useLiveProgress(() => session.incomingProgress(), receiving);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const total = t.manifest.files.reduce((n, f) => n + f.size, 0);
  const count = plural(t.manifest.files.length, "file");
  const rows: FileRow[] = t.manifest.files.map((f) => ({
    id: f.id,
    name: f.name,
    size: f.size,
    type: f.type,
    status: t.savedIds.includes(f.id) ? "done" : "waiting",
  }));

  if (t.state === "pending") {
    return (
      <Card testId="phone-incoming">
        <div className="hero">
          <span className="eyebrow">From your PC</span>
          <h1>
            {count} · {formatBytes(total)}
          </h1>
        </div>
        <FileList files={rows} limit={4} />
        <div className="actions">
          <button className="btn" data-testid="phone-accept" onClick={() => session.acceptIncoming()}>
            <DownloadIcon size={18} /> Accept
          </button>
          <button className="btn btn-secondary" data-testid="phone-decline" onClick={() => session.declineIncoming()}>
            Decline
          </button>
        </div>
      </Card>
    );
  }

  if (receiving) {
    return (
      <Card testId="phone-recv-receiving">
        <span className="eyebrow">Receiving from your PC</span>
        <Progress progress={live} total={total} paused={snap.phase === "reconnecting"} />
        <FileList files={rows} limit={4} />
        <button className="btn btn-quiet btn-block" onClick={() => session.cancelIncoming()}>
          Cancel
        </button>
      </Card>
    );
  }

  if (t.state === "complete") {
    const files = snap.received;
    const share = canShareFiles(files);
    const save = async () => {
      setError(null);
      setSaving(true);
      try {
        if (share) await shareFiles(files);
        else downloadFiles(files);
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setSaving(false);
      }
    };
    return (
      <Card center testId="phone-recv-complete">
        <AnimatedCheck />
        <Hero title={`Received ${count}`} sub={share ? "Pick “Save Images” or “Save to Files” in the share sheet." : "Download them to keep them."} />
        <div className="actions single">
          <button className="btn btn-big" data-testid="phone-save" disabled={saving} onClick={() => void save()}>
            {share ? <UploadIcon size={20} /> : <DownloadIcon size={20} />} {share ? "Save to Photos or Files" : "Download"}
          </button>
          <button className="btn btn-quiet btn-block" data-testid="phone-recv-done" onClick={() => session.dismissIncoming()}>
            Done
          </button>
        </div>
        {error && <p className="error small">{error}</p>}
      </Card>
    );
  }

  return (
    <Card center tone="error" testId={`phone-recv-${t.state}`}>
      <Hero icon={<AlertIcon size={26} />} title="Transfer stopped" sub={t.detail} />
      <button className="btn btn-block" onClick={() => session.dismissIncoming()}>
        OK
      </button>
    </Card>
  );
}
