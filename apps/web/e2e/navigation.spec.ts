/** Ways out and back in: stop, start over, the phone start page, and in-page QR scanning. */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "@playwright/test";
import QRCode from "qrcode";
import { expect, openReceiver, pair, test } from "./fixtures.ts";

const IPHONE_UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";

/**
 * One Y4M video frame showing `text` as a QR code `qrPx` wide, centred in a W×H frame
 * (Chromium's fake camera plays it in a loop).
 */
function qrVideo(text: string, path: string, W = 640, H = 480, qrPx = 400): void {
  const qr = QRCode.create(text, { errorCorrectionLevel: "M" });
  const scale = Math.max(1, Math.floor(qrPx / (qr.modules.size + 8)));
  const size = (qr.modules.size + 8) * scale;
  const x0 = Math.floor((W - size) / 2);
  const y0 = Math.floor((H - size) / 2);
  const y = Buffer.alloc(W * H, 235); // white
  for (let r = 0; r < qr.modules.size; r++) {
    for (let c = 0; c < qr.modules.size; c++) {
      if (!qr.modules.get(r, c)) continue;
      for (let dy = 0; dy < scale; dy++) {
        const row = y0 + (r + 4) * scale + dy;
        y.fill(16, row * W + x0 + (c + 4) * scale, row * W + x0 + (c + 5) * scale);
      }
    }
  }
  const uv = Buffer.alloc((W / 2) * (H / 2) * 2, 128);
  writeFileSync(path, Buffer.concat([Buffer.from(`YUV4MPEG2 W${W} H${H} F30:1 Ip A1:1 C420jpeg\nFRAME\n`), y, uv]));
}

test.describe("ways out: every screen has exactly one", () => {
  test("phone, reconnecting: the header's Disconnect goes back to the start screen and its scanner", async ({ pc, phone }) => {
    await pair(pc, phone);
    await pc.close(); // nothing to reconnect to
    await expect(phone.getByTestId("reconnecting")).toBeVisible();
    await expect(phone.getByTestId("cancel-connecting")).toHaveCount(0); // no duplicate in the card
    await phone.getByTestId("disconnect").click();
    await expect(phone).toHaveURL(/\/$/);
    await expect(phone.getByTestId("phone-home").getByTestId("scan-qr")).toBeVisible();
  });

  test("phone, connecting (before pairing): the card's Cancel ends it", async ({ pc, phone }) => {
    await pc.addInitScript(() => {
      RTCPeerConnection.prototype.createOffer = (() => new Promise(() => {})) as never;
    });
    await phone.goto(await openReceiver(pc));
    await expect(phone.getByTestId("disconnect")).toHaveCount(0);
    await phone.getByTestId("cancel-connecting").click();
    await expect(phone.getByTestId("phone-home")).toBeVisible();
  });

  test("PC, phone gone: the header's Disconnect goes back to a fresh code", async ({ pc, phone }) => {
    const first = await openReceiver(pc);
    await phone.goto(first);
    await expect(pc.getByText("Connected to iPhone")).toBeVisible();
    await phone.close();
    await expect(pc.getByTestId("reconnecting")).toBeVisible();
    await pc.getByTestId("pair-new").click();
    await expect(pc.getByTestId("waiting")).toBeVisible();
    expect(await pc.getByTestId("join-url").textContent()).not.toBe(first);
  });

  test("PC, connecting: Cancel goes back to a fresh code", async ({ pc, phone }) => {
    await phone.addInitScript(() => {
      RTCPeerConnection.prototype.setRemoteDescription = () => new Promise(() => {});
    });
    await phone.goto(await openReceiver(pc));
    await pc.getByTestId("cancel-connecting").click();
    await expect(pc.getByTestId("waiting")).toBeVisible();
  });

  test("disconnecting mid-transfer asks first", async ({ pc, phone, files }) => {
    await pair(pc, phone);
    await phone.getByTestId("pick-files").setInputFiles([files.create("big.mov", 300 * 1024 * 1024).path]);
    await pc.getByTestId("accept-folder").click();
    await expect(phone.getByTestId("send-sending")).toBeVisible();
    pc.once("dialog", (d) => void d.dismiss()); // "Stop the transfer…?" → no
    await pc.getByTestId("pair-new").click();
    await expect(pc.getByTestId("transfer-receiving")).toBeVisible();
  });

  test("the PC says so when it can't reach the server, instead of spinning", async ({ pc }) => {
    await pc.routeWebSocket(/\/ws$/, (ws) => ws.close());
    await pc.goto("/");
    await expect(pc.getByTestId("server-unreachable")).toContainText("Can't reach QRsendr", { timeout: 20_000 });
  });

  test("a broken link leads back to the start", async ({ phone }) => {
    await phone.goto("/r/not-a-room");
    await phone.getByTestId("go-start").click();
    await expect(phone.getByTestId("phone-home")).toBeVisible();
  });

  test("mode switch works both ways on a phone", async ({ phone }) => {
    await phone.goto("/");
    await phone.getByText("Show a QR code instead").click();
    await expect(phone.getByTestId("waiting")).toBeVisible();
    await phone.getByTestId("use-as-sender").click();
    await expect(phone.getByTestId("phone-home")).toBeVisible();
  });
});

test.describe("phone start page and scanner", () => {
  test("a phone opening the site gets the scanner, not the PC screen", async ({ phone }) => {
    await phone.goto("/");
    await expect(phone.getByTestId("phone-home")).toContainText("Scan to connect");
    await expect(phone.getByTestId("scan-qr")).toBeVisible();
  });

  for (const [label, W, H, qrPx] of [
    ["close up", 640, 480, 400],
    ["from further away (small in a 720p frame)", 1280, 720, 200],
  ] as const) {
    test(`scanning the PC's code with the in-page scanner pairs the phone: ${label}`, async ({ pc, baseURL, files, senderBrowser }) => {
      test.skip(senderBrowser !== "chromium", "fake camera input is a Chromium feature");
      const url = await openReceiver(pc);
      const video = join(files.dir, "qr.y4m");
      qrVideo(url, video, W, H, qrPx);
      const browser = await chromium.launch({
        args: [
          "--disable-features=WebRtcHideLocalIpsWithMdns",
          "--use-fake-device-for-media-stream",
          "--use-fake-ui-for-media-stream",
          `--use-file-for-fake-video-capture=${video}`,
        ],
      });
      try {
        const context = await browser.newContext({ baseURL, userAgent: IPHONE_UA, viewport: { width: 390, height: 844 } });
        await context.grantPermissions(["camera"]);
        const phone = await context.newPage();
        await phone.goto("/");
        await phone.getByTestId("scan-qr").click();
        await expect(phone.getByTestId("scanner")).toBeVisible();
        await expect(phone.getByText("Connected to computer")).toBeVisible({ timeout: 20_000 });
        expect(phone.url()).toBe(url);
        await expect(pc.getByText("Connected to iPhone")).toBeVisible();
      } finally {
        await browser.close();
      }
    });
  }
});

test.describe("your own actions don't leave error screens behind", () => {
  test("declining on the PC goes straight back to Ready; the phone hears it calmly", async ({ pc, phone, files }) => {
    await pair(pc, phone);
    await phone.getByTestId("pick-files").setInputFiles([files.create("a.jpg", 1000).path]);
    await pc.getByTestId("decline").click();
    await expect(pc.getByTestId("idle")).toBeVisible();
    await expect(pc.getByTestId("transfer-rejected")).toHaveCount(0);
    const card = phone.getByTestId("send-rejected");
    await expect(card).toContainText("Declined on the other device");
    await expect(card).toHaveClass(/card-info/);
  });

  test("received files aren't thrown away by accident", async ({ pc, phone, files }) => {
    await pair(pc, phone);
    await pc.getByTestId("pc-pick").setInputFiles([files.create("doc.pdf", 1000).path]);
    await phone.getByTestId("phone-accept").click();
    await expect(phone.getByTestId("phone-recv-complete")).toBeVisible();
    phone.once("dialog", (d) => void d.dismiss()); // "Discard without saving?" → No
    await phone.getByTestId("phone-recv-done").click();
    await expect(phone.getByTestId("phone-recv-complete")).toBeVisible();
    phone.once("dialog", (d) => void d.accept());
    await phone.getByTestId("phone-recv-done").click();
    await expect(phone.getByTestId("picker")).toBeVisible();
  });

  test("Privacy from a session comes back to the same session", async ({ pc, phone }) => {
    await pair(pc, phone);
    const session = phone.url();
    await phone.getByTestId("privacy-note").getByRole("link", { name: "Privacy" }).click();
    await expect(phone.getByTestId("privacy")).toBeVisible();
    await phone.getByRole("link", { name: "Back to QRsendr" }).click();
    await expect(phone).toHaveURL(session);
    await expect(phone.getByTestId("picker")).toBeVisible();
  });
});
