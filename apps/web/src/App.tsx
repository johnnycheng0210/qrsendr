import { ReceiverPage } from "./pages/ReceiverPage.tsx";
import { SenderPage } from "./pages/SenderPage.tsx";
import { LabPage } from "./pages/LabPage.tsx";
import { deviceName } from "./lib/persist.ts";
import { PhoneHome } from "./pages/PhoneHome.tsx";
import { route } from "./route.ts";

export function App() {
  const r = route(location.pathname);
  if ((r.page === "receiver" || r.page === "sender") && typeof window.RTCPeerConnection !== "function") return <Unsupported />;
  if (r.page === "receiver") {
    // A phone opening the site itself (not a QR link) wants to send: help it scan.
    const forcePc = new URLSearchParams(location.search).has("pc");
    if (deviceName() !== "phone" && !forcePc) return <PhoneHome />;
    return <ReceiverPage />;
  }
  if (r.page === "sender") return <SenderPage roomId={r.roomId} />;
  if (r.page === "lab") return <LabPage />;
  return (
    <div className="shell">
      <main>
        <section className="card card-error" data-testid="not-found">
          <h2>That link isn't valid</h2>
          <p className="muted">Scan the QR code shown by PC Drop on your PC again.</p>
          <a className="btn btn-block" href="/" data-testid="go-start">
            Go to the start page
          </a>
        </section>
      </main>
    </div>
  );
}

/** Without WebRTC there is no direct connection (old browsers, some in-app browsers). */
function Unsupported() {
  return (
    <div className="shell">
      <main>
        <section className="card card-error" data-testid="unsupported">
          <h2>This browser can't connect directly to other devices</h2>
          <p className="muted">
            Open this page in Safari on iPhone, or in Chrome or Edge on the PC. If you opened it from another app, use
            “Open in Safari”.
          </p>
          {!window.isSecureContext && (
            <p className="muted small">
              This page was opened over plain HTTP, which some browsers restrict. Serving PC Drop over HTTPS fixes that.
            </p>
          )}
        </section>
      </main>
    </div>
  );
}
