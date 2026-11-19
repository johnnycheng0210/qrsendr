import { useEffect, useMemo, useRef, useState } from "react";
import { AlertIcon, AnimatedCheck, CloseIcon, QrIcon, DownloadIcon, FolderIcon, PhoneIcon, UploadIcon, WifiOffIcon } from "../components/icons.tsx";
import { OutgoingCard } from "../components/transfer-cards.tsx";
import { Card, ConnectionPill, FileList, Hero, Progress, QrCode, Shell, Spinner, type FileRow } from "../components/ui.tsx";
import { formatBytes, plural } from "../lib/format.ts";
import { useLiveProgress, useSecondsSinceMount, useStore } from "../lib/hooks.ts";
import { deviceName } from "../lib/persist.ts";
import { ReceiverSession, type ReceiverSnapshot } from "../lib/receiver-session.ts";
import { bestDownloadMode, prepareStreamDownloads, type DownloadMode } from "../lib/save/download.ts";
import { canPickFolder, ensureWritable, pickFolder } from "../lib/save/folder.ts";
import { loadRememberedFolder, rememberFolder } from "../lib/save/remembered-folder.ts";

const PC_PICK = "pcdrop-pc-pick";

/**
 * Files dragged onto the page. Drops are always swallowed (otherwise the browser would
 * open the file and leave PC Drop) but only sent while `enabled`. Returns whether a
 * sendable drag is over the page.
 */
function useFileDrop(enabled: boolean, onFiles: (files: File[]) => void): boolean {
  const [dragging, setDragging] = useState(false);
  const latest = useRef({ enabled, onFiles });
  latest.current = { enabled, onFiles };
  useEffect(() => {
    let depth = 0;
    const hasFiles = (e: DragEvent) => e.dataTransfer?.types.includes("Files") ?? false;
    const enter = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      depth++;
      setDragging(latest.current.enabled);
    };
    const leave = (e: DragEvent) => {
      if (hasFiles(e) && --depth <= 0) setDragging(false);
    };
    const over = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = latest.current.enabled ? "copy" : "none";
    };
    const drop = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth = 0;
      setDragging(false);
      const files = Array.from(e.dataTransfer?.files ?? []);
      if (latest.current.enabled && files.length) latest.current.onFiles(files);
    };
    window.addEventListener("dragenter", enter);
    window.addEventListener("dragleave", leave);
    window.addEventListener("dragover", over);
    window.addEventListener("drop", drop);
    return () => {
      window.removeEventListener("dragenter", enter);
      window.removeEventListener("dragleave", leave);
      window.removeEventListener("dragover", over);
      window.removeEventListener("drop", drop);
    };
  }, []);
  return dragging && enabled;
}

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

  const acceptToFolder = async (choose: boolean, always = false) => {
    let dir = folder;
    if (choose || !dir) {
      dir = await chooseFolder();
      if (!dir) return;
    } else if (!(await ensureWritable(dir))) {
      throw new Error(`PC Drop needs permission to save into “${dir.name}”. Allow it, choose another folder, or save to Downloads.`);
    }
    session.accept({ kind: "folder", dir });
    if (always) session.setAutoAccept({ kind: "folder", dir });
  };

  const acceptToDownloads = (always = false) => {
    const target = { kind: "download", mode: forcedDownloadMode() ?? downloadMode } as const;
    session.accept(target);
    if (always) session.setAutoAccept(target);
  };

  const device = snap.peerDevice ?? "phone";
  // Files picked or dropped while a transfer runs are queued, so sending is always possible.
  const canSend = snap.phase === "connected";
  const sendingNow = !!snap.outgoing && !["complete", "failed", "rejected"].includes(snap.outgoing.state);
  const dragging = useFileDrop(canSend, (files) => {
    if (snap.outgoing && !sendingNow) session.dismissSend();
    session.sendFiles(files);
  });
  const paired = snap.phase === "connected" || snap.phase === "reconnecting";
  const status = paired ? (
    <ConnectionPill
      label={snap.phase === "reconnecting" ? `${snap.peerDevice ?? "Phone"} disconnected` : `Connected to ${snap.peerDevice ?? "your phone"}`}
      path={snap.phase === "reconnecting" ? null : snap.path}
      busy={snap.phase === "reconnecting"}
    />
  ) : null;

  // One way out while paired: Disconnect (asks first if a transfer is running).
  const disconnect = () => {
    const busy = snap.transfer?.state === "receiving" || sendingNow;
    if (busy && !window.confirm(`Stop the transfer and disconnect your ${device}?`)) return;
    session.pairNewPhone();
  };
  const hasTransfers = !!snap.transfer || !!snap.outgoing;

  return (
    <Shell
      status={status}
      action={
        paired && (
          <div className="row tight">
            {snap.phase === "connected" && !snap.rescan && (
              <button className="chip" data-testid="show-qr" aria-label="Show the QR code to reconnect your phone" onClick={() => session.showQr()}>
                <QrIcon size={16} /> QR code
              </button>
            )}
            <button className="chip" data-testid="pair-new" aria-label={`Disconnect from your ${device} and show a new QR code`} onClick={disconnect}>
              <CloseIcon size={16} /> Disconnect
            </button>
          </div>
        )
      }
    >
      <input
        id={PC_PICK}
        className="visually-hidden"
        type="file"
        multiple
        tabIndex={-1}
        data-testid="pc-pick"
        aria-label="Choose files to send to your phone"
        onChange={(e) => {
          const input = e.currentTarget;
          if (input.files?.length) session.sendFiles(Array.from(input.files));
          input.value = "";
        }}
      />
      {dragging && <div className="dropzone">Drop to send to your {device}</div>}
      {(snap.phase === "connecting" || snap.phase === "reconnecting") && (
        <LinkNotice key={snap.phase} snap={snap} session={session} device={device} />
      )}
      {snap.phase === "connected" && snap.rescan && snap.joinUrl && (
        <Card center testId="rescan">
          <QrCode value={snap.joinUrl} />
          <Hero title="Scan to reconnect" sub={`For your ${device} if its page was closed, or another phone. Whichever connects takes over.`} />
          <RescanLink url={snap.joinUrl} />
          <button className="btn btn-quiet btn-block" onClick={() => session.hideQr()}>
            Hide
          </button>
        </Card>
      )}
      {snap.outgoing && (
        <OutgoingCard
          key={`${snap.outgoing.transferId}-${snap.outgoing.state}`}
          view={snap.outgoing}
          peer={device}
          progress={() => session.sendProgress()}
          onCancel={() => session.cancelSend()}
          onRetry={() => session.retrySend()}
          onDismiss={() => session.dismissSend()}
          testPrefix="pc-send"
        />
      )}
      {sendingNow && (
        <div className="add-more">
          <span className="small muted" data-testid="pc-queued">
            {snap.queued.count > 0
              ? `${plural(snap.queued.count, "more file")} queued (${formatBytes(snap.queued.bytes)}). ${snap.queued.count === 1 ? "It'll" : "They'll"} go next.`
              : "Drop more files here, or"}
          </span>
          <label htmlFor={PC_PICK} className="chip" role="button">
            <UploadIcon size={16} /> Add more files
          </label>
        </div>
      )}
      {snap.transfer ? (
        <TransferCard
          key={`${snap.transfer.manifest.transferId}-${snap.transfer.state}`}
          snap={snap}
          session={session}
          folder={folder}
          onAcceptFolder={acceptToFolder}
          onAcceptDownload={acceptToDownloads}
        />
      ) : hasTransfers || snap.phase === "connecting" || snap.phase === "reconnecting" || (snap.phase === "connected" && snap.rescan) ? null : (
        <ConnectionCard key={snap.phase} snap={snap} session={session} device={device} folder={folder} onChangeFolder={chooseFolder} />
      )}
    </Shell>
  );
}

/** Spinner while getting a code; if the server can't be reached, say so instead of spinning. */
function StartingCard() {
  const seconds = useSecondsSinceMount();
  if (seconds < 10) {
    return (
      <Card center>
        <Spinner />
      </Card>
    );
  }
  return (
    <Card center tone="error" testId="server-unreachable">
      <Hero icon={<WifiOffIcon size={26} />} title="Can't reach PC Drop" sub="Check this PC's internet connection. Still trying…" />
      <button className="btn btn-block" onClick={() => location.reload()}>
        Reload
      </button>
    </Card>
  );
}

function RescanLink({ url }: { url: string }) {
  return (
    <details>
      <summary>Can't scan?</summary>
      <code data-testid="rescan-url">{url}</code>
    </details>
  );
}

/**
 * The link to the phone isn't up: connecting (a phone just scanned) or reconnecting
 * (it dropped). Stays on screen above any transfer. Once the phone has been gone a
 * while, the QR code appears right here so it (or another phone) can scan back in.
 */
function LinkNotice({ snap, session, device }: { snap: ReceiverSnapshot; session: ReceiverSession; device: string }) {
  const qr = snap.rescan && snap.joinUrl;
  return (
    <Card center tone={snap.phase === "reconnecting" ? "warn" : undefined} testId={snap.phase}>
      {snap.phase === "connecting" ? (
        <Spinner label={`Connecting to your ${device}…`} />
      ) : (
        <Spinner label={`Your ${device} disconnected. Waiting for it…`} />
      )}
      {qr ? (
        <>
          <QrCode value={snap.joinUrl!} />
          <p className="small muted">If its page was closed, scan this with it (or another phone) to reconnect.</p>
          <RescanLink url={snap.joinUrl!} />
        </>
      ) : (
        snap.phase === "reconnecting" && <p className="small muted">If it locked or lost Wi‑Fi, it reconnects by itself and transfers continue.</p>
      )}
      {snap.phase === "connecting" && (
        <button className="btn btn-quiet btn-block" data-testid="cancel-connecting" onClick={() => session.pairNewPhone()}>
          Cancel
        </button>
      )}
    </Card>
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
      return <StartingCard />;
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
          {deviceName() !== "phone" && (
            <a className="link small" href="/" data-testid="use-as-sender">
              Use this {deviceName()} to send instead
            </a>
          )}
        </Card>
      );
    case "connected":
      return (
        <Card center testId="idle">
          <Hero icon={<PhoneIcon size={26} />} title="Ready" sub={`Choose photos on your ${device} to send them here.`} />
          <label htmlFor={PC_PICK} className="btn btn-secondary btn-block" role="button" data-testid="pc-send-button">
            <UploadIcon size={18} /> Send files to your {device}
          </label>
          <p className="small muted">…or drop files anywhere on this page.</p>
          {snap.path?.kind === "internet" && (
            <p className="small muted">Your devices seem to be on different networks, so transfers may be slower.</p>
          )}
          {snap.autoAccept && (
            <p className="small muted" data-testid="auto-accept-on">
              Accepting automatically into {snap.autoAccept.kind === "folder" ? `“${snap.autoAccept.dir.name}”` : "Downloads"}.{" "}
              <button className="link" onClick={() => session.setAutoAccept(null)}>
                Turn off
              </button>
            </p>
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
    case "connecting":
    case "reconnecting":
      return null; // shown by LinkNotice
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
  onAcceptFolder(choose: boolean, always: boolean): Promise<void>;
  onAcceptDownload(always: boolean): void;
}

function TransferCard({ snap, session, folder, onAcceptFolder, onAcceptDownload }: TransferCardProps) {
  const t = snap.transfer!;
  const receiving = t.state === "receiving";
  const live = useLiveProgress(() => {
    const p = session.progress();
    return p && { done: p.received, total: p.total };
  }, receiving);
  const [error, setError] = useState<string | null>(null);
  const [always, setAlways] = useState(false);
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
          <button className="btn" data-testid="accept-download" onClick={() => onAcceptDownload(always)}>
            <DownloadIcon size={18} /> Save to Downloads
          </button>
          {canPickFolder() && (
            <button className="btn btn-secondary" data-testid="accept-folder" onClick={guard(() => onAcceptFolder(!folder, always))}>
              <FolderIcon size={18} /> {folder ? folder.name : "Choose folder"}
            </button>
          )}
        </div>
        <label className="toggle">
          <input type="checkbox" data-testid="always-accept" checked={always} onChange={(e) => setAlways(e.currentTarget.checked)} />
          <span>Always accept from this {device} until it disconnects</span>
        </label>
        <div className="row small">
          {folder && (
            <button className="link" onClick={guard(() => onAcceptFolder(true, always))}>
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
    const where =
      t.target?.kind === "folder"
        ? `In “${t.target.dir.name}”`
        : t.target?.kind === "download" && t.target.archive
          ? `In your Downloads, as “${t.target.archive}”`
          : "In your Downloads";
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

  // A batch stopped part-way keeps the files that fully arrived; say which.
  // (In a zip download nothing is kept: an unfinished archive is discarded as a whole.)
  const kept = t.target?.kind === "download" && t.target.archive ? 0 : t.savedIds.length;
  return (
    <Card center tone="error" testId={`transfer-${t.state}`}>
      <Hero icon={<AlertIcon size={26} />} title={t.state === "failed" ? "Transfer failed" : "Transfer stopped"} sub={t.detail} />
      {kept > 0 && (
        <>
          <p className="small muted" data-testid="partial-saved">
            {kept} of {t.manifest.files.length} files arrived completely and were saved.
          </p>
          <FileList files={rows.filter((r) => r.status === "done")} limit={4} />
        </>
      )}
      <button className="btn btn-block" data-testid="dismiss" onClick={() => session.dismiss()}>
        OK
      </button>
    </Card>
  );
}
