import { isApple } from "../lib/persist.ts";

/**
 * Fallback for networks that keep devices apart (guest, café, office Wi‑Fi):
 * the PC joins the phone's hotspot, so both are on one small local network and
 * files go directly between them. Only the tiny pairing messages use the internet.
 */
export function HotspotTip({ side }: { side: "pc" | "phone" }) {
  const where = side === "phone" ? (isApple() ? "Settings › Personal Hotspot" : "quick settings › Hotspot") : null;
  return (
    <div className="tip" data-testid="hotspot-tip">
      <p className="tip-title">Use your phone's hotspot</p>
      <ol>
        <li>Turn on the hotspot on your phone{where ? ` (${where})` : ""}.</li>
        <li>Connect {side === "pc" ? "this computer" : "your computer"} to it.</li>
        <li>Then try again below.</li>
      </ol>
      <p className="small muted">Files still go directly between your devices.</p>
    </div>
  );
}
