import { ReceiverPage } from "./pages/ReceiverPage.tsx";
import { SenderPage } from "./pages/SenderPage.tsx";
import { LabPage } from "./pages/LabPage.tsx";
import { PrivacyPage } from "./pages/PrivacyPage.tsx";
import { deviceName } from "./lib/persist.ts";
import { PhoneHome } from "./pages/PhoneHome.tsx";
import { route } from "./route.ts";
import { useState } from "react";
import { AlertIcon } from "./components/icons.tsx";
import { ScanQrButton } from "./components/QrScanner.tsx";
import { Card, Hero, Shell } from "./components/ui.tsx";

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
  return <NotFound />;
}

/** A /r/ link that isn't a pairing code (mistyped, truncated). */
function NotFound() {
  return (
    <Shell>
      <Card center tone="error" testId="not-found">
        <Hero icon={<AlertIcon size={26} />} title="Link not valid" sub="Scan the code on your PC again." />
        <ScanQrButton />
        <a className="link small" href="/" data-testid="go-start">
          Go to the start page
        </a>
      </Card>
    </Shell>
  );
}

/** Without WebRTC there is no direct connection (old browsers, some in-app browsers). */
function Unsupported() {
  const [copied, setCopied] = useState(false);
  const copy = () =>
    void navigator.clipboard?.writeText(location.href).then(
      () => setCopied(true),
      () => {},
    );
  return (
    <Shell>
      <Card center tone="error" testId="unsupported">
        <Hero
          icon={<AlertIcon size={26} />}
          title="This browser can't connect"
          sub={window.isSecureContext ? "Open this page in Safari or Chrome." : "QRdrop needs a secure (https) page."}
        />
        {navigator.clipboard && (
          <button className="btn btn-block" onClick={copy}>
            {copied ? "Link copied" : "Copy link"}
          </button>
        )}
      </Card>
    </Shell>
  );
}
