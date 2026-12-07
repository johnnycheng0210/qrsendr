/**
 * /lab — measure how long iOS takes to hand over picked files, per picker variant.
 *
 * Finding (WebKit source, WKFileUploadPanel.mm `_preferredAssetRepresentationMode`):
 * Safari always uses PHPicker's *Compatible* representation unless the internal
 * `PhotoPickerPrefersOriginalImageFormat` preference is on (default off), so `accept`
 * does not change conversion in shipping Safari. This page remains for verifying that
 * on a device, or after a future iOS/WebKit change (see WebKit FIXME 270470).
 */
import { useRef, useState } from "react";
import { Card, Hero, Shell } from "../components/ui.tsx";
import { formatBytes } from "../lib/format.ts";

const VARIANTS: { id: string; label: string; accept?: string }[] = [
  { id: "current", label: "Current (image/*, video/*)", accept: "image/*,video/*" },
  { id: "video", label: "video/* only", accept: "video/*" },
  { id: "none", label: "No filter", accept: undefined },
  { id: "any", label: "*/*", accept: "*/*" },
  { id: "exact", label: "Exact types (quicktime, mp4, heic…)", accept: "video/quicktime,video/mp4,image/heic,image/heif,image/jpeg" },
  { id: "ext", label: "Extensions (.mov .mp4 .heic .jpg)", accept: ".mov,.mp4,.heic,.heif,.jpg" },
];

interface Result {
  variant: string;
  seconds: number;
  files: { name: string; type: string; size: number }[];
}

export function LabPage() {
  const started = useRef<{ id: string; at: number } | null>(null);
  const [results, setResults] = useState<Result[]>([]);
  const [copied, setCopied] = useState(false);

  const onPick = (id: string, input: HTMLInputElement) => {
    const files = Array.from(input.files ?? []);
    input.value = "";
    if (!files.length || started.current?.id !== id) return;
    const seconds = (performance.now() - started.current.at) / 1000;
    started.current = null;
    setResults((r) => [{ variant: id, seconds, files: files.map((f) => ({ name: f.name, type: f.type || "(none)", size: f.size })) }, ...r]);
  };

  const report = results
    .map((r) => `${r.variant}\t${r.seconds.toFixed(1)}s\t${r.files.map((f) => `${f.name} ${f.type} ${f.size}`).join(" | ")}`)
    .join("\n");

  return (
    <Shell>
      <Card>
        <Hero title="Picker lab" sub="Tap a variant, choose the same video each time, and compare. Lower time and the original size = better." />
        <a className="link small" href="/">
          Back to QRsendr
        </a>
        <div className="actions single">
          {VARIANTS.map((v) => (
            <label key={v.id} className="btn btn-secondary" onClick={() => (started.current = { id: v.id, at: performance.now() })}>
              {v.label}
              <input className="visually-hidden" type="file" multiple accept={v.accept} aria-label={v.label} onChange={(e) => onPick(v.id, e.currentTarget)} />
            </label>
          ))}
        </div>
      </Card>
      {results.length > 0 && (
        <Card testId="lab-results">
          <h2>Results</h2>
          <ul className="files">
            {results.map((r, i) => (
              <li key={i} className="file" style={{ gridTemplateColumns: "1fr auto" }}>
                <span className="file-name">
                  <strong>{r.variant}</strong> · {r.files.map((f) => `${f.name} (${f.type}, ${formatBytes(f.size)})`).join(", ")}
                </span>
                <span className="file-size">{r.seconds.toFixed(1)} s</span>
              </li>
            ))}
          </ul>
          <button
            className="btn btn-block"
            onClick={() => {
              void navigator.clipboard?.writeText(report).then(() => setCopied(true));
            }}
          >
            {copied ? "Copied" : "Copy results"}
          </button>
        </Card>
      )}
    </Shell>
  );
}
