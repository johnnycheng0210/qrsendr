/** Minimal stroke icons (24px grid, currentColor). */
import type { ReactNode } from "react";

function Svg({ children, size = 20 }: { children: ReactNode; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      {children}
    </svg>
  );
}

export const PhotoIcon = (p: { size?: number }) => (
  <Svg {...p}>
    <rect x="3" y="4" width="18" height="16" rx="3" />
    <circle cx="9" cy="10" r="1.8" />
    <path d="m21 16-5-5-9 9" />
  </Svg>
);

export const VideoIcon = (p: { size?: number }) => (
  <Svg {...p}>
    <rect x="3" y="5" width="13" height="14" rx="3" />
    <path d="m16 10 5-3v10l-5-3" />
  </Svg>
);

export const FileIcon = (p: { size?: number }) => (
  <Svg {...p}>
    <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" />
    <path d="M14 3v5h5" />
  </Svg>
);

export const FolderIcon = (p: { size?: number }) => (
  <Svg {...p}>
    <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
  </Svg>
);

export const DownloadIcon = (p: { size?: number }) => (
  <Svg {...p}>
    <path d="M12 4v11m0 0-4.5-4.5M12 15l4.5-4.5M5 20h14" />
  </Svg>
);

export const UploadIcon = (p: { size?: number }) => (
  <Svg {...p}>
    <path d="M12 20V9m0 0-4.5 4.5M12 9l4.5 4.5M5 4h14" />
  </Svg>
);

export const PhoneIcon = (p: { size?: number }) => (
  <Svg {...p}>
    <rect x="6.5" y="2.5" width="11" height="19" rx="3" />
    <path d="M11 18.5h2" />
  </Svg>
);

export const QrIcon = (p: { size?: number }) => (
  <Svg {...p}>
    <rect x="3.5" y="3.5" width="6" height="6" rx="1" />
    <rect x="14.5" y="3.5" width="6" height="6" rx="1" />
    <rect x="3.5" y="14.5" width="6" height="6" rx="1" />
    <path d="M14.5 14.5h2v2h-2zM18.5 18.5h2v2h-2zM14.5 20.5v-2M20.5 14.5h-2" />
  </Svg>
);

export const CloseIcon = (p: { size?: number }) => (
  <Svg {...p}>
    <path d="M6 6l12 12M18 6 6 18" />
  </Svg>
);

export const AlertIcon = (p: { size?: number }) => (
  <Svg {...p}>
    <circle cx="12" cy="12" r="9" />
    <path d="M12 7.5v5.5m0 3.2v.1" />
  </Svg>
);

export const WifiOffIcon = (p: { size?: number }) => (
  <Svg {...p}>
    <path d="M2 8.5a15 15 0 0 1 20 0M5.5 12a10 10 0 0 1 13 0M9 15.5a5 5 0 0 1 6 0M12 19h.01M3 3l18 18" />
  </Svg>
);

/** A check mark that draws itself in, inside a soft circle. */
export function AnimatedCheck() {
  return (
    <div className="check" aria-hidden>
      <svg viewBox="0 0 52 52" width="52" height="52">
        <path className="check-mark" d="M15 27l7.5 7.5L38 19" fill="none" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </div>
  );
}

export function fileIconFor(name: string, type = "") {
  const ext = name.split(".").pop()?.toLowerCase() ?? "";
  if (type.startsWith("video/") || ["mov", "mp4", "m4v", "hevc", "avi"].includes(ext)) return <VideoIcon size={18} />;
  if (type.startsWith("image/") || ["heic", "heif", "jpg", "jpeg", "png", "gif", "webp", "dng"].includes(ext)) return <PhotoIcon size={18} />;
  return <FileIcon size={18} />;
}
