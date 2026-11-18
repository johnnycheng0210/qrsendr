/** Ways out and back in: stop, start over, the phone start page, and in-page QR scanning. */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "@playwright/test";
import QRCode from "qrcode";
import { expect, openReceiver, pair, test } from "./fixtures.ts";

const IPHONE_UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";

/** One Y4M video frame showing `text` as a QR code (Chromium's fake camera plays it in a loop). */
function qrVideo(text: string, path: string): void {
  const qr = QRCode.create(text, { errorCorrectionLevel: "M" });
  const W = 640;
  const H = 480;
  const scale = Math.floor(400 / (qr.modules.size + 8));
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

test.describe("ways out", () => {
  test("the phone can stop reconnecting and is offered the scanner", async ({ pc, phone }) => {
    await pair(pc, phone);
    await pc.close(); // nothing to reconnect to
    await phone.getByTestId("stop-reconnecting").click();
    const ended = phone.getByTestId("ended");
    await expect(ended).toContainText("Disconnected");
    await expect(ended.getByTestId("scan-qr")).toBeVisible();
  });

  test("the PC can stop waiting for a phone that left", async ({ pc, phone }) => {
    await pair(pc, phone);
    await phone.close();
    await pc.getByTestId("stop-waiting").click();
    await expect(pc.getByTestId("waiting")).toBeVisible();
  });

  test("start over: the logo and the footer reset both devices", async ({ pc, phone }) => {
    const first = await openReceiver(pc);
    await phone.goto(first);
    await expect(phone.getByText("Connected to PC")).toBeVisible();
    await pc.getByTestId("logo").click();
    await expect(pc.getByTestId("waiting")).toBeVisible();
    expect(await pc.getByTestId("join-url").textContent()).not.toBe(first);
    await expect(phone.getByTestId("ended")).toContainText("Disconnected by the PC");

    // On the phone, "Start over" leads to the start page with the scanner.
    await phone.getByTestId("start-over").click();
    await expect(phone.getByTestId("phone-home")).toBeVisible();
  });

  test("starting over mid-transfer asks first", async ({ pc, phone, files }) => {
    await pair(pc, phone);
    await phone.getByTestId("pick-files").setInputFiles([files.create("big.mov", 300 * 1024 * 1024).path]);
    await pc.getByTestId("accept-folder").click();
    await expect(phone.getByTestId("send-sending")).toBeVisible();
    pc.once("dialog", (d) => void d.dismiss()); // "Stop the transfer…?" → no
    await pc.getByTestId("start-over").click();
    await expect(pc.getByTestId("transfer-receiving")).toBeVisible();
  });
});

test.describe("phone start page and scanner", () => {
  test("a phone opening the site gets the scanner, not the PC screen", async ({ phone }) => {
    await phone.goto("/");
    await expect(phone.getByTestId("phone-home")).toContainText("Connect to your PC");
    await expect(phone.getByTestId("scan-qr")).toBeVisible();
    await phone.getByText("Use this device as the PC instead").click();
    await expect(phone.getByTestId("qr")).toBeVisible();
  });

  test("scanning the PC's code with the in-page scanner pairs the phone", async ({ pc, baseURL, files, senderBrowser }) => {
    test.skip(senderBrowser !== "chromium", "fake camera input is a Chromium feature");
    const url = await openReceiver(pc);
    const video = join(files.dir, "qr.y4m");
    qrVideo(url, video);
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
      await expect(phone.getByText("Connected to PC")).toBeVisible({ timeout: 20_000 });
      expect(phone.url()).toBe(url);
      await expect(pc.getByText("Connected to iPhone")).toBeVisible();
    } finally {
      await browser.close();
    }
  });
});
