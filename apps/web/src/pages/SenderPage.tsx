import { useEffect, useMemo, useState } from "react";
import { AlertIcon, AnimatedCheck, CloseIcon, DownloadIcon, FileIcon, PhotoIcon, UploadIcon, WifiOffIcon } from "../components/icons.tsx";
import { OutgoingCard } from "../components/transfer-cards.tsx";
import { Card, ConnectionPill, FileList, Hero, Progress, Shell, Spinner, type FileRow } from "../components/ui.tsx";
import { formatBytes, plural } from "../lib/format.ts";
import { useLiveProgress, useSecondsSinceMount, useStore, useWakeLock } from "../lib/hooks.ts";
import { canShareFiles, downloadFiles, shareFiles } from "../lib/save/stage.ts";
import { withMediaNames } from "../lib/naming.ts";
import { SenderSession, type SenderSnapshot } from "../lib/sender-session.ts";
import { ScanQrButton } from "../components/QrScanner.tsx";
import { PrivacyNote } from "../components/PrivacyNote.tsx";
import { HotspotTip } from "../components/HotspotTip.tsx";

const MEDIA_INPUT = "qrsendr-pick-media";
const FILES_INPUT = "qrsendr-pick-files";
const MOVING = new Set(["sending", "interrupted", "finishing", "awaiting-accept", "receiving", "pending"]);

export function SenderPage({ roomId }: { roomId: string }) {
  const session = useMemo(() => new SenderSession(roomId), [roomId]);
  const snap = useStore(session);
  const out = snap.transfer;
  const inc = snap.incoming;
  useWakeLock(MOVING.has(out?.state ?? "") || MOVING.has(inc?.state ?? ""));

  useEffect(() => {
    void session.start();
    // Test hook (drives drops/progress in e2e); not part of production builds.
    if (import.meta.env.VITE_TEST_HOOKS === "1") (window as unknown as { __qrsendr?: unknown }).__qrsendr = session;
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
  const pick = (input: HTMLInputElement) => {
    if (!input.files?.length) return;
    const files = Array.from(input.files);
    // Library photos/videos get readable names (Photo_2026-11-18_14-32-05.heic);
    // "Files" picks are usually documents with names the user chose, so they're kept.
    session.send(input.id === MEDIA_INPUT ? withMediaNames(files) : files);
    input.value = ""; // allow picking the same files again
  };

  const paired = snap.phase === "connected" || snap.phase === "reconnecting";

  // One way out while paired: Disconnect (asks first if a transfer is running). Leaving
  // goes back to the start screen, where "Scan QR code" pairs again.
  const disconnect = () => {
    const busy = MOVING.has(out?.state ?? "") || MOVING.has(inc?.state ?? "");
    if (busy && !window.confirm("Stop the transfer and disconnect?")) return;
    leave(session);
  };
  // Blocked or ended: that screen wins over leftover transfer cards.
  const linkless = snap.phase === "blocked" || snap.phase === "ended";

  return (
    <Shell
      status={
        paired && (
          <ConnectionPill
            label={snap.phase === "reconnecting" ? (snap.offline ? "Offline" : "Reconnecting…") : snap.peerDevice ? `Connected to ${snap.peerDevice}` : "Connected"}
            path={snap.phase === "reconnecting" ? null : snap.path}
            busy={snap.phase === "reconnecting"}
          />
        )
      }
      action={
        paired && (
          <button className="chip" data-testid="disconnect" aria-label="Disconnect" onClick={disconnect}>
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
      {!linkless && inc && <IncomingCard key={`${inc.manifest.transferId}-${inc.state}`} snap={snap} session={session} />}
      {!linkless && out && (
        <OutgoingCard
          key={`${out.transferId}-${out.state}`}
          view={out}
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
      {!out && !inc && snap.phase === "connected" && <Picker key="picker" />}
      {linkless && <StatusCard key={snap.phase} snap={snap} session={session} />}
    </Shell>
  );
}

/** Disconnect and go back to the start screen (Scan QR code). */
function leave(session: SenderSession): void {
  session.disconnect();
  location.assign("/");
}

function StatusCard({ snap, session }: { snap: SenderSnapshot; session: SenderSession }) {
  switch (snap.phase) {
    case "joining":
    case "connecting":
    case "connected":
      return (
        <Card center testId="connecting">
          <Spinner label="Connecting…" />
        </Card>
      );
    case "reconnecting":
      return null; // see ReconnectCard
    case "blocked":
      return (
        <Card center tone="error" testId="blocked">
          <Hero
            icon={<WifiOffIcon size={26} />}
            title="Network is blocking the connection"
            sub="Guest and public Wi‑Fi often keep devices apart."
          />
          <HotspotTip side="phone" />
          <button className="btn btn-block" onClick={() => session.retryConnection()}>
            Try again
          </button>
          <button className="btn btn-quiet btn-block" data-testid="cancel-blocked" onClick={() => leave(session)}>
            Cancel
          </button>
        </Card>
      );
    case "ended": {
      // The other device disconnecting on purpose is a normal ending; a dead or used link is an error.
      const byPc = snap.error === "Disconnected by the other device";
      return (
        <Card center tone={byPc ? "info" : "error"} testId="ended">
          <Hero icon={<AlertIcon size={26} />} title={snap.error ?? "This link no longer works."} sub="Scan the QR code again to reconnect." />
          <ScanQrButton />
        </Card>
      );
    }
  }
}

/** Can't reach the other device (yet). Says why as soon as we know, and offers a way out. */
function ReconnectCard({ snap, session }: { snap: SenderSnapshot; session: SenderSession }) {
  const seconds = useSecondsSinceMount();
  // Before pairing there's no header Disconnect, so the card offers the way out.
  const stop =
    snap.phase === "reconnecting" ? null : (
      <button className="btn btn-quiet btn-block" data-testid="cancel-connecting" onClick={() => leave(session)}>
        Cancel
      </button>
    );
  if (snap.offline) {
    return (
      <Card center tone="warn" testId="offline">
        <Hero icon={<WifiOffIcon size={26} />} title="You're offline" sub="Reconnects when Wi‑Fi is back." />
        {stop}
      </Card>
    );
  }
  if (seconds < 15) {
    return snap.phase !== "reconnecting" ? (
      <Card center testId="connecting">
        <Spinner label="Connecting…" />
        {stop}
      </Card>
    ) : (
      <Card center tone="warn" testId="reconnecting">
        <Spinner label="Reconnecting…" />
        <p className="small muted">Usually takes a few seconds. Transfers pick up where they left off.</p>
        {stop}
      </Card>
    );
  }
  return (
    <Card center tone="error" testId="unreachable">
      <Hero
        icon={<WifiOffIcon size={26} />}
        title="Can't reach the other device"
        sub="Same Wi‑Fi? Is QRsendr still open?"
      />
      <Spinner label="Retrying…" />
      <ScanQrButton primary={false} />
      {stop}
    </Card>
  );
}

/**
 * Native <label for> opens the file picker on the first tap on iOS; a JS
 * `input.click()` from a button is less reliable there.
 */
function Picker() {
  return (
    <Card center testId="picker">
      <Hero title="Send files" />
      <div className="actions single">
        <label htmlFor={MEDIA_INPUT} className="btn btn-big" role="button">
          <PhotoIcon size={20} /> Photos & videos
        </label>
        <label htmlFor={FILES_INPUT} className="btn btn-secondary btn-big" role="button">
          <FileIcon size={20} /> Files
        </label>
      </div>
      <PrivacyNote />
    </Card>
  );
}

/** Files coming from the other device: accept, progress, then save via the share sheet. */
function IncomingCard({ snap, session }: { snap: SenderSnapshot; session: SenderSession }) {
  const t = snap.incoming!;
  const receiving = t.state === "receiving";
  const live = useLiveProgress(() => session.incomingProgress(), receiving);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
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
          <span className="eyebrow">Incoming</span>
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
        <span className="eyebrow">Receiving</span>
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
        setSaved(true);
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setSaving(false);
      }
    };
    return (
      <Card center testId="phone-recv-complete">
        <AnimatedCheck />
        <Hero title={`Received ${count}`} sub={files.length > t.manifest.files.length ? `${files.length} files ready to save` : undefined} />
        <div className="actions single">
          <button className="btn btn-big" data-testid="phone-save" disabled={saving} onClick={() => void save()}>
            {share ? <UploadIcon size={20} /> : <DownloadIcon size={20} />} {share ? "Save to Photos or Files" : "Download"}
          </button>
          <button
            className="btn btn-quiet btn-block"
            data-testid="phone-recv-done"
            onClick={() => {
              // Received files live only in this page until saved: don't drop them by accident.
              if (!saved && !window.confirm(`Discard ${files.length === 1 ? "this file" : "these files"} without saving?`)) return;
              session.dismissIncoming();
            }}
          >
            Done
          </button>
        </div>
        {error && <p className="error small">{error}</p>}
      </Card>
    );
  }

  const cancelled = t.state === "rejected" && /^Cancelled/.test(t.detail ?? "");
  return (
    <Card center tone={cancelled ? "info" : "error"} testId={`phone-recv-${t.state}`}>
      <Hero icon={<AlertIcon size={26} />} title={cancelled ? "Cancelled on the other device" : "Stopped"} sub={cancelled ? undefined : t.detail} />
      <button className={`btn btn-block${cancelled ? " btn-secondary" : ""}`} onClick={() => session.dismissIncoming()}>
        OK
      </button>
    </Card>
  );
}
