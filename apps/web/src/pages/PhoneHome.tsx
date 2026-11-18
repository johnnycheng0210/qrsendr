/** A phone that opens PC Drop directly (not via a QR link): help it pair. */
import { ScanQrButton } from "../components/QrScanner.tsx";
import { PhoneIcon } from "../components/icons.tsx";
import { Card, Hero, Shell } from "../components/ui.tsx";

export function PhoneHome() {
  return (
    <Shell>
      <Card center testId="phone-home">
        <Hero icon={<PhoneIcon size={26} />} title="Connect to your PC" sub={`On your PC, open ${location.host} and scan the QR code it shows.`} />
        <ScanQrButton />
        <a className="link small" href="/?pc=1">
          Use this device as the PC instead
        </a>
      </Card>
    </Shell>
  );
}
