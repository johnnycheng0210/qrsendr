/**
 * Edge cases found by walking the state machines (docs/state-machines.md): each one
 * used to leave a screen spinning forever or the two devices disagreeing.
 */
import { expect, expectPcTransferComplete, openReceiver, pair, receivedFolder, test } from "./fixtures.ts";

const MB = 1024 * 1024;
const hook = (page: import("@playwright/test").Page, fn: string) => page.evaluate((f) => (window as any).__qrsendr[f](), fn);
const pcReceived = (pc: import("@playwright/test").Page) => pc.evaluate(() => (window as any).__qrsendr.progress()?.received ?? 0);

test("cancelling on the phone while the link is down still reaches the PC", async ({ pc, phone, files }) => {
  const video = files.create("IMG_0700.MOV", 100 * MB);
  await pair(pc, phone);
  await phone.getByTestId("pick-files").setInputFiles([video.path]);
  await pc.getByTestId("accept-folder").click();
  await expect.poll(() => pcReceived(pc), { timeout: 30_000 }).toBeGreaterThan(10 * MB);
  await hook(phone, "simulateDrop"); // link gone…
  await hook(phone, "cancel"); // …so this cancel can't be delivered right now
  await expect(pc.getByTestId("transfer-rejected")).toContainText("Cancelled", { timeout: 30_000 });
  await expect.poll(async () => Object.keys(await receivedFolder(pc))).toEqual([]);
});

test("if the phone page reloads mid-transfer, the PC stops waiting for it", async ({ pc, phone, files }) => {
  const video = files.create("IMG_0701.MOV", 150 * MB);
  await pair(pc, phone);
  await phone.getByTestId("pick-files").setInputFiles([video.path]);
  await pc.getByTestId("accept-folder").click();
  await expect.poll(() => pcReceived(pc), { timeout: 30_000 }).toBeGreaterThan(10 * MB);
  await phone.reload(); // the phone page (and the file it was sending) is gone
  await expect(phone.getByText("Connected to computer")).toBeVisible();
  await expect(pc.getByTestId("transfer-rejected")).toContainText("no longer has this transfer", { timeout: 30_000 });
});

test("a batch stopped part-way says which files were saved", async ({ pc, phone, files }) => {
  const small = files.create("a.heic", 200_000);
  const big = files.create("b.mov", 200 * MB);
  await pair(pc, phone);
  await phone.getByTestId("pick-files").setInputFiles([small.path, big.path]);
  await pc.getByTestId("accept-folder").click();
  await expect.poll(() => pcReceived(pc), { timeout: 30_000 }).toBeGreaterThan(20 * MB);
  await phone.getByTestId("send-cancel").click();
  const card = pc.getByTestId("transfer-rejected");
  await expect(card.getByTestId("partial-saved")).toContainText("1 of 2 saved");
  expect(await receivedFolder(pc)).toEqual({ [small.name]: { size: small.size, sha256: small.sha256 } });
});

test("if the phone vanishes before the connection is up, the PC offers the QR code", async ({ pc, phone }) => {
  // This phone joins the room but never manages to connect (it never answers the offer).
  await phone.addInitScript(() => {
    RTCPeerConnection.prototype.setRemoteDescription = () => new Promise(() => {});
  });
  const url = await openReceiver(pc);
  await phone.goto(url);
  await expect(pc.getByTestId("connecting")).toBeVisible();
  // The QR code appears inside the "Connecting…" notice.
  await expect(pc.getByTestId("connecting").getByTestId("rescan-url")).toBeAttached({ timeout: 20_000 });
  expect(await pc.getByTestId("rescan-url").textContent()).toBe(url);
});

test("if the PC never connects after the scan, the phone explains instead of spinning", async ({ pc, phone }) => {
  test.setTimeout(60_000);
  // A PC that registers the phone but never makes its offer.
  await pc.addInitScript(() => {
    RTCPeerConnection.prototype.createOffer = (() => new Promise(() => {})) as never;
  });
  const url = await openReceiver(pc);
  await phone.goto(url);
  await expect(phone.getByTestId("connecting")).toBeVisible();
  await expect(phone.getByTestId("unreachable")).toContainText("Can't reach the other device", { timeout: 25_000 });
});

test("declining folder access gives a clear way forward", async ({ pc, phone, files }) => {
  await pair(pc, phone);
  // First transfer picks the folder…
  await phone.getByTestId("pick-files").setInputFiles([files.create("one.jpg", 1000).path]);
  await pc.getByTestId("accept-folder").click();
  await expectPcTransferComplete(pc);
  await pc.getByTestId("dismiss").click();
  await phone.getByTestId("send-dismiss").click();
  // …then the browser's permission for it is revoked, and the user says no when asked again.
  await pc.evaluate(() => {
    const proto = Object.getPrototypeOf(FileSystemDirectoryHandle.prototype) as FileSystemHandle;
    (proto as any).queryPermission = async () => "prompt";
    (proto as any).requestPermission = async () => "denied";
  });
  await phone.getByTestId("pick-files").setInputFiles([files.create("two.jpg", 1000).path]);
  await pc.getByTestId("accept-folder").click();
  await expect(pc.getByTestId("incoming")).toContainText("No permission for “Received”");
  // Downloads still works.
  await expect(pc.getByTestId("accept-download")).toBeEnabled();
});

test("an interrupted save leaves no empty file behind for the retry to dodge", async ({ pc, phone, files }) => {
  const big = files.create("clip.mov", 200 * MB);
  await pair(pc, phone);
  await phone.getByTestId("pick-files").setInputFiles([big.path]);
  await pc.getByTestId("accept-folder").click();
  await expect.poll(() => pcReceived(pc), { timeout: 30_000 }).toBeGreaterThan(10 * MB);
  await pc.reload(); // the PC loses the transfer mid-file
  await expect(phone.getByTestId("send-rejected")).toContainText("Send again", { timeout: 30_000 });
  await phone.getByTestId("send-retry").click();
  await pc.getByTestId("accept-folder").click();
  await expectPcTransferComplete(pc, 60_000);
  // Same name, not "clip (1).mov" next to an empty "clip.mov".
  expect(await receivedFolder(pc)).toEqual({ [big.name]: { size: big.size, sha256: big.sha256 } });
});
