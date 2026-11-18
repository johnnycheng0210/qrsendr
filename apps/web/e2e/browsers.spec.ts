import { firefox } from "@playwright/test";
import { expect, openReceiver, sha256File, test } from "./fixtures.ts";

test.describe("other PC browsers", () => {
  test("Firefox on the PC saves through a streamed download", async ({ phone, files, baseURL }) => {
    const browser = await firefox.launch({
      firefoxUserPrefs: {
        // Same reason as Chromium's mDNS flag: expose host candidates on this test box.
        "media.peerconnection.ice.obfuscate_host_addresses": false,
      },
    });
    const context = await browser.newContext({ baseURL, acceptDownloads: true });
    const pc = await context.newPage();
    try {
      const sent = [files.create("IMG_1.HEIC", 3 * 1024 * 1024 + 1), files.create("IMG_2.MOV", 9 * 1024 * 1024)];
      const url = await openReceiver(pc);
      await phone.goto(url);
      await expect(pc.getByText("Connected to iPhone")).toBeVisible();
      await phone.getByTestId("pick-files").setInputFiles(sent.map((f) => f.path));
      const downloads: import("@playwright/test").Download[] = [];
      pc.on("download", (d) => downloads.push(d));
      // No folder picker in Firefox: a single "Accept and download" button.
      await expect(pc.getByTestId("accept-folder")).toHaveCount(0);
      await pc.getByTestId("accept-download").click();
      await expect(pc.getByTestId("transfer-complete")).toContainText("Saved 2 files");
      await expect.poll(() => downloads.length).toBe(2);
      for (const download of downloads) {
        const file = sent.find((f) => f.name === download.suggestedFilename());
        expect(file, download.suggestedFilename()).toBeTruthy();
        expect(await sha256File(await download.path())).toBe(file!.sha256);
      }
    } finally {
      await browser.close();
    }
  });

  test("a browser without WebRTC gets a clear message", async ({ phone }) => {
    await phone.addInitScript(() => {
      Object.defineProperty(window, "RTCPeerConnection", { value: undefined, configurable: true, writable: true });
    });
    await phone.goto(`/r/${"a".repeat(32)}`);
    await expect(phone.getByTestId("unsupported")).toBeVisible();
  });
});

test("the picker lab records what iOS hands over", async ({ phone, files }) => {
  const clip = files.create("IMG_0001.MOV", 50_000);
  await phone.goto("/lab");
  await phone.getByText("video/* only").click(); // starts the timer, like a tap on the phone
  await phone.getByLabel("video/* only").setInputFiles([clip.path]);
  await expect(phone.getByTestId("lab-results")).toContainText("IMG_0001.MOV");
  await expect(phone.getByTestId("lab-results")).toContainText("video");
});
