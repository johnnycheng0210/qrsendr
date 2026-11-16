import { ReceiverPage } from "./pages/ReceiverPage.tsx";
import { SenderPage } from "./pages/SenderPage.tsx";
import { route } from "./route.ts";

export function App() {
  const r = route(location.pathname);
  if (r.page === "receiver") return <ReceiverPage />;
  if (r.page === "sender") return <SenderPage roomId={r.roomId} />;
  return (
    <div className="shell">
      <main>
        <section className="card card-error" data-testid="not-found">
          <h2>That link isn't valid</h2>
          <p className="muted">Scan the QR code shown by PC Drop on your PC again.</p>
        </section>
      </main>
    </div>
  );
}
