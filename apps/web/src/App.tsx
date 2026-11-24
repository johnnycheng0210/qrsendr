import { ReceiverPage } from "./pages/ReceiverPage.tsx";
import { SenderPage } from "./pages/SenderPage.tsx";
import { LabPage } from "./pages/LabPage.tsx";
import { PrivacyPage } from "./pages/PrivacyPage.tsx";
import { deviceName } from "./lib/persist.ts";
import { PhoneHome } from "./pages/PhoneHome.tsx";
import { route } from "./route.ts";

const TITLES: Record<string, string> = {
  privacy: "Privacy · QRdrop",
  lab: "Picker lab · QRdrop",
  sender: "QRdrop",
  "not-found": "QRdrop",
};

export function App() {
  const r = route(location.pathname);
  const title = TITLES[r.page];
  if (title) document.title = title;
  if ((r.page === "receiver" || r.page === "sender") && typeof window.RTCPeerConnection !== "function") return <Unsupported />;
  if (r.page === "receiver") {
    // A phone opening the site itself (not a QR link) wants to send: help it scan.
    const forcePc = new URLSearchParams(location.search).has("pc");
    if (deviceName() !== "phone" && !forcePc) return <PhoneHome />;
    return <ReceiverPage />;
  }
  if (r.page === "sender") return <SenderPage roomId={r.roomId} />;
  if (r.page === "lab") return <LabPage />;
  if (r.page === "privacy") return <PrivacyPage />;
  return (
    <div className="shell">
      <main>
        <section className="card card-error" data-testid="not-found">
          <h2>Link not valid</h2>
          <p className="muted">Scan the code on your PC again.</p>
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
          <h2>This browser can't connect</h2>
          <p className="muted">Use Safari on iPhone, or Chrome or Edge on PC.</p>
          {!window.isSecureContext && (
            <p className="muted small">Needs HTTPS.</p>
          )}
        </section>
      </main>
    </div>
  );
}
