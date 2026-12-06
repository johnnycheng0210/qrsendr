import { Card, Shell } from "../components/ui.tsx";

export function PrivacyPage() {
  return (
    <Shell>
      <Card testId="privacy">
        <h1>Privacy</h1>
        <ul className="privacy-list">
          <li>
            <strong>Your files never touch our servers.</strong> They go directly from one device to the other, over your
            network.
          </li>
          <li>
            <strong>Encrypted in transit</strong> with WebRTC's built-in encryption.
          </li>
          <li>
            <strong>Nothing is stored.</strong> No accounts, no tracking, no analytics.
          </li>
        </ul>
        <h2>What our server sees</h2>
        <p className="muted">
          Only what it takes to introduce your devices: a random pairing code, their network addresses, and the device type
          (like “iPhone”). It's kept in memory only, never logged, and deleted within 10 minutes after you disconnect.
        </p>
        <p className="muted">
          To find a direct route, your devices may also ask a public STUN server (Google) for their public address. No file
          data is involved.
        </p>
        <h2>On your phone</h2>
        <p className="muted">
          Files received from your PC wait in your browser's private storage until you save them, and are cleared the next
          time you open QRdrop.
        </p>
        <a
          className="btn btn-secondary btn-block"
          href="/"
          onClick={(e) => {
            // Opened from a session (e.g. the phone's pairing page): go back to it, not to the start.
            if (history.length > 1) {
              e.preventDefault();
              history.back();
            }
          }}
        >
          Back to QRdrop
        </a>
      </Card>
    </Shell>
  );
}
