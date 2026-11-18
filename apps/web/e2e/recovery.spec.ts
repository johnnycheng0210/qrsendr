import { expect, expectPcTransferComplete, openReceiver, pair, receivedFolder, test } from "./fixtures.ts";

const MB = 1024 * 1024;
const drop = (page: import("@playwright/test").Page) => page.evaluate(() => (window as any).__pcdrop.simulateDrop());

test.describe("losing the network", () => {
  test("the phone says it's offline, then recovers and finishes the transfer", async ({ pc, phone, files }) => {
    const video = files.create("IMG_0500.MOV", 80 * MB);
    await pair(pc, phone);
    await phone.getByTestId("pick-files").setInputFiles([video.path]);
    await pc.getByTestId("accept-folder").click();
    await expect.poll(() => pc.evaluate(() => (window as any).__pcdrop.progress()?.received ?? 0), { timeout: 30_000 }).toBeGreaterThan(10 * MB);

    // Wi-Fi off: no network, and the direct link dies with it.
    await phone.context().setOffline(true);
    await drop(phone);
    await expect(phone.getByTestId("offline")).toContainText("You're offline");
    await expect(pc.getByTestId("transfer-receiving")).toContainText("Receiving"); // PC keeps the partial transfer

    await phone.context().setOffline(false);
    await expect(phone.getByTestId("offline")).toHaveCount(0);
    await expectPcTransferComplete(pc, 60_000);
    expect(await receivedFolder(pc)).toEqual({ [video.name]: { size: video.size, sha256: video.sha256 } });
  });

  test("when the phone's page is closed, the PC shows its QR code again and the phone can scan back in", async ({ pc, phone, phoneBrowser }) => {
    const firstUrl = await openReceiver(pc);
    await phone.goto(firstUrl);
    await expect(pc.getByText("Connected to iPhone")).toBeVisible();

    // The page is gone for good (closed tab), so it can't reconnect by itself.
    await phone.close();
    await expect(pc.getByTestId("reconnecting")).toBeVisible();
    const rescan = pc.getByTestId("rescan");
    await expect(rescan).toBeVisible({ timeout: 20_000 });
    expect(await pc.getByTestId("rescan-url").textContent()).toBe(firstUrl);

    // Scanning it again (a fresh page, no saved pairing) connects again.
    const fresh = await (await phoneBrowser.newContext({ userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1" })).newPage();
    await fresh.goto(firstUrl);
    await expect(fresh.getByText("Connected to PC")).toBeVisible();
    await expect(pc.getByText("Connected to iPhone")).toBeVisible();
    await expect(rescan).toHaveCount(0);
    await fresh.context().close();
  });

  test("the phone stops spinning and explains when it can't reach the PC", async ({ pc, phone }) => {
    test.setTimeout(60_000);
    await pair(pc, phone);
    await pc.close(); // PC Drop closed on the PC: nothing to reconnect to
    await expect(phone.getByTestId("reconnecting")).toBeVisible({ timeout: 15_000 });
    const card = phone.getByTestId("unreachable");
    await expect(card).toContainText("Can't reach your PC", { timeout: 25_000 });
    await expect(card.getByRole("button", { name: "Try again now" })).toBeEnabled();
  });

  test("the QR code can be shown on demand while connected", async ({ pc, phone, phoneBrowser }) => {
    await pair(pc, phone);
    await pc.getByTestId("show-qr").click();
    const url = await pc.getByTestId("rescan-url").textContent();
    const other = await phoneBrowser.newPage();
    await other.goto(url!);
    await expect(other.getByText("Connected to PC")).toBeVisible();
    await expect(phone.getByTestId("ended")).toContainText("This pairing has ended");
    await other.close();
  });

  test("if the original phone comes back first, the re-shown code is withdrawn", async ({ pc, phone, phoneBrowser }) => {
    await pair(pc, phone);
    await pc.getByTestId("show-qr").click();
    const url = await pc.getByTestId("rescan-url").textContent();
    await drop(phone); // reconnects by itself with its saved token
    await expect(pc.getByTestId("rescan")).toHaveCount(0, { timeout: 15_000 });
    await expect(phone.getByText("Connected to PC")).toBeVisible();
    const intruder = await phoneBrowser.newPage();
    await intruder.goto(url!);
    await expect(intruder.getByTestId("ended")).toContainText("Another device already used this code");
    await intruder.close();
  });
});

test.describe("sending without waiting", () => {
  test("files picked while sending are queued and auto-accepted", async ({ pc, phone, files }) => {
    const first = files.create("IMG_0001.MOV", 60 * MB);
    const second = files.create("IMG_0002.MOV", 5 * MB);
    const third = files.create("IMG_0003.HEIC", 2 * MB);
    await pair(pc, phone);
    await phone.getByTestId("pick-files").setInputFiles([first.path]);
    await pc.getByTestId("always-accept").check();
    await pc.getByTestId("accept-folder").click();
    await expect(phone.getByTestId("send-sending")).toBeVisible();

    // Pick more while the first is still going: they queue up behind it.
    await phone.getByTestId("pick-files").setInputFiles([second.path, third.path]);
    await expect(phone.getByTestId("add-more")).toContainText("2 more files queued");

    // No second accept click on the PC: the queued batch goes straight through.
    await expect(phone.getByTestId("send-complete")).toContainText("Sent 2 files", { timeout: 60_000 });
    await expectPcTransferComplete(pc);
    const got = await receivedFolder(pc);
    expect(Object.keys(got).sort()).toEqual([first.name, second.name, third.name].sort());
    for (const f of [first, second, third]) expect(got[f.name]).toEqual({ size: f.size, sha256: f.sha256 });
  });
});
