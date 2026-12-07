/*
 * QRsendr download service worker.
 *
 * The page registers a download (name, size, a MessagePort) and then navigates
 * a hidden iframe to /__qrsendr/dl/<id>/<name>. We answer that request with a
 * stream fed from the port, so the browser saves the file as it arrives
 * instead of the page holding it all in memory. Flow control: we post "pull"
 * whenever the stream wants more, and the page sends one piece per pull.
 */
const PREFIX = "/__qrsendr/dl/";
/** id → { name, size, mime, port } — waiting for their download request. */
const pending = new Map();

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

self.addEventListener("message", (event) => {
  const msg = event.data;
  if (!msg || msg.type !== "register" || !msg.port) return;
  pending.set(msg.id, { name: msg.name, size: msg.size, port: msg.port });
  msg.port.postMessage({ type: "registered" });
  // Forget registrations nobody downloads.
  setTimeout(() => pending.delete(msg.id), 60_000);
});

function contentDisposition(name) {
  const ascii = name.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin || !url.pathname.startsWith(PREFIX)) return;
  const id = url.pathname.slice(PREFIX.length).split("/")[0];
  const download = pending.get(id);
  if (!download) {
    event.respondWith(new Response("Download expired", { status: 404 }));
    return;
  }
  pending.delete(id);
  const { port } = download;
  let waiting = null;

  const stream = new ReadableStream(
    {
      start(controller) {
        port.onmessage = ({ data }) => {
          if (data.type === "data") {
            controller.enqueue(new Uint8Array(data.buffer, data.offset, data.length));
          } else if (data.type === "end") {
            controller.close();
            port.close();
          } else if (data.type === "abort") {
            controller.error(new Error(data.reason || "aborted"));
            port.close();
          }
          const resolve = waiting;
          waiting = null;
          if (resolve) resolve();
        };
      },
      pull() {
        port.postMessage({ type: "pull" });
        return new Promise((resolve) => (waiting = resolve));
      },
      cancel() {
        port.postMessage({ type: "cancel" });
        port.close();
      },
    },
    // Up to 4 pieces (≈4 MiB) buffered between the page and the disk.
    new CountQueuingStrategy({ highWaterMark: 4 }),
  );

  const headers = {
    // Not the file's real type: browsers (Firefox) "fix" the extension to match
    // a known type, e.g. IMG_1.HEIC → IMG_1.heif. Files must keep their exact names.
    "Content-Type": "application/octet-stream",
    "Content-Disposition": contentDisposition(download.name),
    "X-Content-Type-Options": "nosniff",
  };
  if (Number.isSafeInteger(download.size)) headers["Content-Length"] = String(download.size);
  event.respondWith(new Response(stream, { headers }));
});
