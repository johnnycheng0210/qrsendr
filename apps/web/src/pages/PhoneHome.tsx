/** A phone that opens QRsendr directly (not via a QR link): help it pair. */
import { ScanQrButton } from "../components/QrScanner.tsx";
import { PhoneIcon } from "../components/icons.tsx";
import { Card, Hero, Shell } from "../components/ui.tsx";
import { PrivacyNote } from "../components/PrivacyNote.tsx";

export function PhoneHome() {
  return (
    <Shell>
      <Card center testId="phone-home">
        <Hero icon={<PhoneIcon size={26} />} title="Scan to connect" sub={`Open ${location.host} on your other device, then scan its QR code.`} />
        <ScanQrButton />
        <a className="link small" href="/?pc=1">
          Show a QR code instead
        </a>
        <PrivacyNote link={false} />
      </Card>
    </Shell>
  );
}
