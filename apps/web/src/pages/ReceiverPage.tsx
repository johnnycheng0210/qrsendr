import { useEffect, useMemo, useState } from "react";
import { Card, FileList, ProgressBar, ProgressStats, QrCode, Shell, Spinner, StatusPill, type FileRow } from "../components/ui.tsx";
import { formatBytes, plural } from "../lib/format.ts";
import { useLiveProgress, useStore } from "../lib/hooks.ts";
import { ReceiverSession, type ReceiverSnapshot, type SaveTarget } from "../lib/receiver-session.ts";
import { bestDownloadMode, prepareStreamDownloads, type DownloadMode } from "../lib/save/download.ts";
import { canPickFolder, ensureWritable, pickFolder } from "../lib/save/folder.ts";
import { loadRememberedFolder, rememberFolder } from "../lib/save/remembered-folder.ts";

/** `?save=blob|stream` forces a download mode (used by tests and for troubleshooting). */
function forcedDownloadMode(): DownloadMode | null {
  const mode = new URLSearchParams(location.search).get("save");
  return mode === "blob" || mode === "stream" ? mode : null;
}

export function ReceiverPage() {
  const session = useMemo(() => new ReceiverSession(), []);
  const snap = useStore(session);
  const [folder, setFolder] = useState<FileSystemDirectoryHandle | null>(null);
  const [downloadMode, setDownloadMode] = useState<DownloadMode>("blob");

  useEffect(() => {
    void session.start();
    if (canPickFolder()) void loadRememberedFolder().then((dir) => dir && setFolder((current) => current ?? dir));
    const forced = forcedDownloadMode();
    if (forced) setDownloadMode(forced);
    else void bestDownloadMode().then(setDownloadMode);
    if (forced === "stream") void prepareStreamDownloads();
    (window as unknown as { __pcdrop?: unknown }).__pcdrop = session;
    const warn = (e: BeforeUnloadEvent) => {
      const t = session.getSnapshot().transfer;
      if (t && t.state === "receiving") e.preventDefault();
    };
    window.addEventListener("beforeunload", warn);
    return () => {
      window.removeEventListener("beforeunload", warn);
      session.dispose();
    };
  }, [session]);

  const chooseFolder = async (): Promise<FileSystemDirectoryHandle | null> => {
    const dir = await pickFolder();
    if (dir) {
      setFolder(dir);
      void rememberFolder(dir);
    }
    return dir;
  };

  const acceptToFolder = async (choose: boolean) => {
    let dir = folder;
    if (choose || !dir) {
      dir = await chooseFolder();
      if (!dir) return;
    } else if (!(await ensureWritable(dir))) {
      return; // the user declined to let us write there again
    }
    session.accept({ kind: "folder", dir });
  };

  return (
    <Shell subtitle="on this PC">
      <ConnectionCard snap={snap} session={session} />
      {snap.transfer && (
        <TransferCard
          snap={snap}
          session={session}
          folder={folder}
          downloadMode={downloadMode}
          onAcceptFolder={acceptToFolder}
          onAcceptDownload={() => session.accept({ kind: "download", mode: forcedDownloadMode() ?? downloadMode })}
        />
      )}
      {snap.phase === "connected" && !snap.transfer && (
        <Card testId="idle">
          <h2>Ready</h2>
          <p className="muted">Choose photos or videos on your {snap.peerDevice ?? "phone"}. You'll be asked to accept them here first.</p>
          {canPickFolder() && (
            <p className="muted small">
              Saving to: <strong>{folder ? folder.name : "a folder you choose"}</strong>
              {folder && (
                <button className="link" onClick={() => void chooseFolder()}>
                  Change
                </button>
              )}
            </p>
          )}
          {snap.history.length > 0 && (
            <p className="small muted" data-testid="history">
              Received this session: {plural(snap.history.reduce((n, h) => n + h.files, 0), "file")},{" "}
              {formatBytes(snap.history.reduce((n, h) => n + h.bytes, 0))}
            </p>
          )}
        </Card>
      )}
    </Shell>
  );
}

function ConnectionCard({ snap, session }: { snap: ReceiverSnapshot; session: ReceiverSession }) {
  switch (snap.phase) {
    case "starting":
      return (
        <Card>
          <Spinner label="Getting a code…" />
        </Card>
      );
    case "waiting":
      return (
        <Card testId="waiting">
          <h1>Send from your iPhone</h1>
          <p className="muted">Open the Camera on your iPhone and point it at this code.</p>
          {snap.joinUrl && <QrCode value={snap.joinUrl} />}
          <ol className="steps">
            <li>Scan the code and tap the link.</li>
            <li>Pick photos or videos in Safari.</li>
            <li>Accept them here. They go straight to this PC over your Wi-Fi.</li>
          </ol>
          {snap.joinUrl && (
            <details className="small muted">
              <summary>Can't scan?</summary>
              Open this link on your phone: <code data-testid="join-url">{snap.joinUrl}</code>
            </details>
          )}
          <p className="small muted">Your phone and PC must be on the same Wi-Fi. The code works once and expires in 10 minutes.</p>
        </Card>
      );
    case "connecting":
      return (
        <Card testId="connecting">
          <Spinner label={`${snap.peerDevice ?? "Phone"} found. Connecting directly…`} />
        </Card>
      );
    case "connected":
      return (
        <div className="status-row">
          <StatusPill status="ok">Connected to {snap.peerDevice ?? "your phone"}</StatusPill>
          <button className="link small" data-testid="pair-new" onClick={() => session.pairNewPhone()}>
            Disconnect / pair another phone
          </button>
        </div>
      );
    case "reconnecting":
      return (
        <Card tone="warn" testId="reconnecting">
          <Spinner label={`Lost the connection to the ${snap.peerDevice ?? "phone"}. Waiting for it to come back…`} />
          <p className="small muted">If the phone locked, unlock it and keep PC Drop open in Safari. Transfers continue where they stopped.</p>
          <button className="btn btn-ghost" data-testid="pair-new" onClick={() => session.pairNewPhone()}>
            Pair a different phone
          </button>
        </Card>
      );
    case "blocked":
      return (
        <Card tone="error" testId="blocked">
          <h2>Your network is blocking the connection</h2>
          <p>
            Your phone reached PC Drop, but this network won't let the two devices talk to each other directly. Guest and
            office Wi-Fi often do this ("client isolation").
          </p>
          <ul className="small">
            <li>Make sure both devices are on the same Wi-Fi network (not a guest network).</li>
            <li>Or turn on the iPhone's Personal Hotspot and connect the PC to it.</li>
          </ul>
          <button className="btn" onClick={() => session.retryConnection()}>
            Try again
          </button>
        </Card>
      );
    case "ended":
      return (
        <Card tone="error" testId="ended">
          <h2>{snap.error ?? "This session has ended."}</h2>
          <button className="btn" onClick={() => location.reload()}>
            Get a new code
          </button>
        </Card>
      );
  }
}

interface TransferCardProps {
  snap: ReceiverSnapshot;
  session: ReceiverSession;
  folder: FileSystemDirectoryHandle | null;
  downloadMode: DownloadMode;
  onAcceptFolder(choose: boolean): Promise<void>;
  onAcceptDownload(): void;
}

function TransferCard({ snap, session, folder, onAcceptFolder, onAcceptDownload }: TransferCardProps) {
  const t = snap.transfer!;
  const receiving = t.state === "receiving";
  const live = useLiveProgress(() => {
    const p = session.progress();
    return p && { done: p.received, total: p.total };
  }, receiving);
  const [error, setError] = useState<string | null>(null);
  const total = t.manifest.files.reduce((n, f) => n + f.size, 0);
  const perFile = receiving || t.state === "complete" ? session.progress()?.perFile : undefined;
  const rows: FileRow[] = t.manifest.files.map((f) => ({
    id: f.id,
    name: t.savedNames[f.id] ?? f.name,
    size: f.size,
    status: t.savedIds.includes(f.id) ? "done" : (perFile?.get(f.id) ?? 0) > 0 ? "active" : "waiting",
  }));
  const count = plural(t.manifest.files.length, "file");
  const guard = (fn: () => Promise<void>) => () => {
    setError(null);
    fn().catch((err: unknown) => setError(err instanceof Error ? err.message : String(err)));
  };

  if (t.state === "pending") {
    return (
      <Card testId="incoming">
        <h2>
          Your {snap.peerDevice ?? "phone"} wants to send {count} ({formatBytes(total)})
        </h2>
        <FileList files={rows} limit={8} />
        <div className="actions">
          {canPickFolder() ? (
            <>
              {folder ? (
                <button className="btn" data-testid="accept-folder" onClick={guard(() => onAcceptFolder(false))}>
                  Accept: save to “{folder.name}”
                </button>
              ) : (
                <button className="btn" data-testid="accept-folder" onClick={guard(() => onAcceptFolder(true))}>
                  Choose folder and accept
                </button>
              )}
              {folder && (
                <button className="btn btn-secondary" onClick={guard(() => onAcceptFolder(true))}>
                  Other folder…
                </button>
              )}
              <button className="btn btn-secondary" data-testid="accept-download" onClick={onAcceptDownload}>
                Save to Downloads
              </button>
            </>
          ) : (
            <button className="btn" data-testid="accept-download" onClick={onAcceptDownload}>
              Accept and download
            </button>
          )}
          <button className="btn btn-ghost" data-testid="decline" onClick={() => session.decline()}>
            Decline
          </button>
        </div>
        {error && <p className="error">{error}</p>}
        {canPickFolder() && !folder && t.manifest.files.length > 1 && (
          <p className="small muted">
            Tip: saving to a folder is one click and PC Drop remembers it. “Save to Downloads” makes Chrome ask once
            whether this site may download multiple files.
          </p>
        )}
      </Card>
    );
  }

  const where = t.target?.kind === "folder" ? `“${t.target.dir.name}”` : "your Downloads";
  return (
    <Card tone={t.state === "complete" ? "success" : t.state === "receiving" ? undefined : "error"} testId={`transfer-${t.state}`}>
      {receiving && (
        <>
          <h2>
            Receiving {count}
            {snap.phase === "reconnecting" && <span className="muted"> (paused)</span>}
          </h2>
          <ProgressBar value={live?.done ?? 0} max={total} label="Transfer progress" />
          <ProgressStats progress={live} />
        </>
      )}
      {t.state === "complete" && (
        <h2>
          Saved {count} to {where}
        </h2>
      )}
      {t.state === "rejected" && <h2>{t.detail ?? "Transfer cancelled"}</h2>}
      {t.state === "failed" && <h2>Transfer failed: {t.detail}</h2>}
      <FileList files={rows} />
      <div className="actions">
        {receiving ? (
          <button className="btn btn-ghost" onClick={() => session.cancel()}>
            Cancel
          </button>
        ) : (
          <button className="btn" data-testid="dismiss" onClick={() => session.dismiss()}>
            Done
          </button>
        )}
      </div>
    </Card>
  );
}
