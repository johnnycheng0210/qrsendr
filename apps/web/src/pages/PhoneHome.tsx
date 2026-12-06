/** A phone that opens QRdrop directly (not via a QR link): help it pair. */
import { ScanQrButton } from "../components/QrScanner.tsx";
import { PhoneIcon } from "../components/icons.tsx";
import { Card, Hero, Shell } from "../components/ui.tsx";
import { PrivacyNote } from "../components/PrivacyNote.tsx";

export function PhoneHome() {
  return (
    <Shell>
      <Card center testId="phone-home">
        <Hero icon={<PhoneIcon size={26} />} title="Connect to your PC" sub={`Open ${location.host} on your PC, then scan its code.`} />
        <ScanQrButton />
        <a className="link small" href="/?pc=1">
          Use this phone as the PC
        </a>
        <PrivacyNote link={false} />
      </Card>
    </Shell>
  );
}
