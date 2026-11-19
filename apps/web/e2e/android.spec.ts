/** An Android phone (Chrome) in both directions. */
import { chromium } from "@playwright/test";
import { expect, openReceiver, receivedFolder, test } from "./fixtures.ts";

const PIXEL_UA = "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";

test("an Android phone pairs, sends and receives", async ({ pc, baseURL, files, senderBrowser }) => {
  test.skip(senderBrowser !== "chromium", "Android runs Chrome");
  const browser = await chromium.launch({ args: ["--disable-features=WebRtcHideLocalIpsWithMdns"] });
  try {
    const phone = await (await browser.newContext({ baseURL, userAgent: PIXEL_UA, viewport: { width: 412, height: 915 }, isMobile: true, hasTouch: true })).newPage();
    await phone.goto(await openReceiver(pc));
    await expect(pc.getByText("Connected to Android phone")).toBeVisible();

    // Phone → PC
    const photo = files.create("PXL_20261119_101500.jpg", 2_000_000);
    await phone.getByTestId("pick-files").setInputFiles([photo.path]);
    await expect(pc.getByTestId("incoming")).toContainText("From Android phone");
    await pc.getByTestId("accept-folder").click();
    await expect(pc.getByTestId("transfer-complete")).toBeVisible();
    expect(await receivedFolder(pc)).toEqual({ [photo.name]: { size: photo.size, sha256: photo.sha256 } });
    await pc.getByTestId("dismiss").click();
    await phone.getByTestId("send-dismiss").click();

    // PC → phone
    await pc.getByTestId("pc-pick").setInputFiles([files.create("notes.pdf", 300_000).path]);
    await phone.getByTestId("phone-accept").click();
    await expect(phone.getByTestId("phone-recv-complete")).toContainText("Received 1 file");
    await expect(pc.getByTestId("pc-send-complete")).toBeVisible();
    // No iPhone-only advice on Android.
    await expect(phone.getByTestId("prep-time")).toHaveCount(0);
  } finally {
    await browser.close();
  }
});
