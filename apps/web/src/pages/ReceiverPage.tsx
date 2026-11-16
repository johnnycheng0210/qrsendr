import { useEffect, useMemo, useState } from "react";
import { AlertIcon, AnimatedCheck, DownloadIcon, FolderIcon, PhoneIcon, WifiOffIcon } from "../components/icons.tsx";
import { Card, ConnectionPill, FileList, Hero, Progress, QrCode, Shell, Spinner, type FileRow } from "../components/ui.tsx";
import { formatBytes, plural } from "../lib/format.ts";
import { useLiveProgress, useStore } from "../lib/hooks.ts";
import { ReceiverSession, type ReceiverSnapshot } from "../lib/receiver-session.ts";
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
    const forced = forcedDownloadMode();
    if (forced) setDownloadMode(forced);
    else void bestDownloadMode().then(setDownloadMode);
    if (forced === "stream") void prepareStreamDownloads();
    if (canPickFolder()) void loadRememberedFolder().then((dir) => dir && setFolder((current) => current ?? dir));
    (window as unknown as { __pcdrop?: unknown }).__pcdrop = session;
    const warn = (e: BeforeUnloadEvent) => {
      if (session.getSnapshot().transfer?.state === "receiving") e.preventDefault();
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

  const device = snap.peerDevice ?? "phone";
  const paired = snap.phase === "connected" || snap.phase === "reconnecting";
  const status = paired ? (
    <ConnectionPill label={`Connected to ${snap.peerDevice ?? "your phone"}`} path={snap.path} busy={snap.phase === "reconnecting"} />
  ) : null;

  return (
    <Shell
      status={status}
      action={
        paired && (
          <button className="link small" data-testid="pair-new" onClick={() => session.pairNewPhone()}>
            Disconnect
          </button>
        )
      }
    >
      {snap.transfer ? (
        <TransferCard
          key={`${snap.transfer.manifest.transferId}-${snap.transfer.state}`}
          snap={snap}
          session={session}
          folder={folder}
          onAcceptFolder={acceptToFolder}
          onAcceptDownload={() => session.accept({ kind: "download", mode: forcedDownloadMode() ?? downloadMode })}
        />
      ) : (
        <ConnectionCard key={snap.phase} snap={snap} session={session} device={device} folder={folder} onChangeFolder={chooseFolder} />
      )}
    </Shell>
  );
}

interface ConnectionCardProps {
  snap: ReceiverSnapshot;
  session: ReceiverSession;
  device: string;
  folder: FileSystemDirectoryHandle | null;
  onChangeFolder(): Promise<unknown>;
}

function ConnectionCard({ snap, session, device, folder, onChangeFolder }: ConnectionCardProps) {
  switch (snap.phase) {
    case "starting":
      return (
        <Card center>
          <Spinner />
        </Card>
      );
    case "waiting":
      return (
        <Card center testId="waiting">
          {snap.joinUrl && <QrCode value={snap.joinUrl} />}
          <Hero title="Scan with your iPhone" sub="Point the Camera app at the code. Both devices need to be on the same Wi‑Fi." />
          {snap.joinUrl && (
            <details>
              <summary>Can't scan?</summary>
              <code data-testid="join-url">{snap.joinUrl}</code>
            </details>
          )}
        </Card>
      );
    case "connecting":
      return (
        <Card center testId="connecting">
          <Spinner label={`Connecting to your ${device}…`} />
        </Card>
      );
    case "connected":
      return (
        <Card center testId="idle">
          <Hero icon={<PhoneIcon size={26} />} title="Ready" sub={`Choose photos on your ${device} to send them here.`} />
          {snap.path?.kind === "internet" && (
            <p className="small muted">Your devices seem to be on different networks, so transfers may be slower.</p>
          )}
          {folder && (
            <p className="small muted">
              Folder: {folder.name}{" "}
              <button className="link" onClick={() => void onChangeFolder()}>
                change
              </button>
            </p>
          )}
          {snap.history.length > 0 && (
            <p className="small muted" data-testid="history">
              Received {plural(snap.history.reduce((n, h) => n + h.files, 0), "file")} ·{" "}
              {formatBytes(snap.history.reduce((n, h) => n + h.bytes, 0))}
            </p>
          )}
        </Card>
      );
    case "reconnecting":
      return (
        <Card center tone="warn" testId="reconnecting">
          <Spinner label={`Waiting for your ${device}…`} />
          <p className="small muted">If it locked, unlock it and keep PC Drop open. Transfers pick up where they stopped.</p>
        </Card>
      );
    case "blocked":
      return (
        <Card center tone="error" testId="blocked">
          <Hero
            icon={<WifiOffIcon size={26} />}
            title="Your network is blocking the connection"
            sub="Guest and office Wi‑Fi often stop devices from talking to each other. Use your home Wi‑Fi, or your phone's hotspot."
          />
          <button className="btn btn-block" onClick={() => session.retryConnection()}>
            Try again
          </button>
        </Card>
      );
    case "ended":
      return (
        <Card center tone="error" testId="ended">
          <Hero icon={<AlertIcon size={26} />} title={snap.error ?? "This session has ended"} />
          <button className="btn btn-block" onClick={() => location.reload()}>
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
    type: f.type,
    status: t.savedIds.includes(f.id) ? "done" : (perFile?.get(f.id) ?? 0) > 0 ? "active" : "waiting",
  }));
  const count = plural(t.manifest.files.length, "file");
  const device = snap.peerDevice ?? "phone";
  const guard = (fn: () => Promise<void>) => () => {
    setError(null);
    fn().catch((err: unknown) => setError(err instanceof Error ? err.message : String(err)));
  };

  if (t.state === "pending") {
    return (
      <Card testId="incoming">
        <div className="hero">
          <span className="eyebrow">From your {device}</span>
          <h1>
            {count} · {formatBytes(total)}
          </h1>
        </div>
        <FileList files={rows} limit={4} />
        <div className={`actions${canPickFolder() ? "" : " single"}`}>
          <button className="btn" data-testid="accept-download" onClick={onAcceptDownload}>
            <DownloadIcon size={18} /> Save to Downloads
          </button>
          {canPickFolder() && (
            <button className="btn btn-secondary" data-testid="accept-folder" onClick={guard(() => onAcceptFolder(!folder))}>
              <FolderIcon size={18} /> {folder ? folder.name : "Choose folder"}
            </button>
          )}
        </div>
        <div className="row small">
          {folder && (
            <button className="link" onClick={guard(() => onAcceptFolder(true))}>
              Other folder…
            </button>
          )}
          <button className="link link-danger" data-testid="decline" onClick={() => session.decline()}>
            Decline
          </button>
        </div>
        {error && <p className="error small">{error}</p>}
      </Card>
    );
  }

  if (receiving) {
    return (
      <Card testId="transfer-receiving">
        <span className="eyebrow">Receiving from your {device}</span>
        <Progress progress={live} total={total} paused={snap.phase === "reconnecting"} />
        <FileList files={rows} limit={4} />
        <button className="btn btn-quiet btn-block" onClick={() => session.cancel()}>
          Cancel
        </button>
      </Card>
    );
  }

  if (t.state === "complete") {
    const where = t.target?.kind === "folder" ? `In “${t.target.dir.name}”` : "In your Downloads";
    return (
      <Card center testId="transfer-complete">
        <AnimatedCheck />
        <Hero title={`Saved ${count}`} sub={where} />
        <FileList files={rows} limit={4} />
        <button className="btn btn-block" data-testid="dismiss" onClick={() => session.dismiss()}>
          Done
        </button>
      </Card>
    );
  }

  return (
    <Card center tone="error" testId={`transfer-${t.state}`}>
      <Hero icon={<AlertIcon size={26} />} title={t.state === "failed" ? "Transfer failed" : "Transfer stopped"} sub={t.detail} />
      <button className="btn btn-block" data-testid="dismiss" onClick={() => session.dismiss()}>
        OK
      </button>
    </Card>
  );
}
