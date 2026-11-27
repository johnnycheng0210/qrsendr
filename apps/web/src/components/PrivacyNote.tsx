/** One-line privacy promise, linking to the details. */
export function PrivacyNote() {
  return (
    <p className="privacy-note small muted" data-testid="privacy-note">
      <LockIcon /> Files go straight between your devices, never through a server.
      <br />
      <a className="link" href="/privacy">
        Privacy
      </a>
    </p>
  );
}

function LockIcon() {
  return (
    <svg width={14} height={14} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <rect x="5" y="11" width="14" height="10" rx="2" />
      <path d="M8 11V8a4 4 0 0 1 8 0v3" />
    </svg>
  );
}
