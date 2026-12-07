/** Regression tests for bugs found in the app-wide audit. */
import { createHash } from "node:crypto";
import type { Page } from "@playwright/test";
import { expect, expectPcTransferComplete, openReceiver, pair, receivedFolder, test } from "./fixtures.ts";

/** name → sha256 of the files the phone has received (staged, not yet saved). */
async function phoneFiles(phone: Page): Promise<string[]> {
  return phone.evaluate(async () => {
    const files: File[] = (window as any).__qrsendr.getSnapshot().received;
    const out: string[] = [];
    for (const f of files) {
      const d = await crypto.subtle.digest("SHA-256", await f.arrayBuffer());
      out.push(`${f.name}:${Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, "0")).join("")}`);
    }
    return out;
  });
}
const sha = (s: string) => createHash("sha256").update(s).digest("hex");

test("two batches to the phone with the same file name: both stay intact and saveable", async ({ pc, phone }) => {
  await pair(pc, phone);
  await pc.getByTestId("pc-pick").setInputFiles({ name: "photo.jpg", mimeType: "image/jpeg", buffer: Buffer.from("first batch") });
  await phone.getByTestId("phone-accept").click();
  await expect(phone.getByTestId("phone-recv-complete")).toBeVisible();
  await pc.getByTestId("pc-send-dismiss").click();
  // The phone hasn't saved the first one yet when the second arrives.
  await pc.getByTestId("pc-pick").setInputFiles({ name: "photo.jpg", mimeType: "image/jpeg", buffer: Buffer.from("second batch!") });
  await phone.getByTestId("phone-accept").click();
  await expect(phone.getByTestId("phone-recv-complete")).toContainText("2 files ready to save");
  expect(await phoneFiles(phone)).toEqual([`photo.jpg:${sha("first batch")}`, `photo.jpg:${sha("second batch!")}`]);
});

test("files dropped on the PC while it's sending are ignored, not queued invisibly", async ({ pc, phone, files }) => {
  await pair(pc, phone);
  await pc.getByTestId("pc-pick").setInputFiles([files.create("big.zip", 150 * 1024 * 1024).path]);
  await phone.getByTestId("phone-accept").click();
  await expect(pc.getByTestId("pc-send-sending")).toBeVisible();
  await pc.evaluate(() => {
    const dt = new DataTransfer();
    dt.items.add(new File(["x"], "sneaky.txt"));
    for (const type of ["dragenter", "dragover", "drop"]) window.dispatchEvent(new DragEvent(type, { dataTransfer: dt, bubbles: true, cancelable: true }));
  });
  expect(await pc.evaluate(() => (window as any).__qrsendr.getSnapshot().queued.count)).toBe(0);
});

test("PC reloaded while the phone is away: it waits, then offers a code that works", async ({ pc, phone, phoneBrowser }) => {
  const url = await openReceiver(pc);
  await phone.goto(url);
  await expect(pc.getByText("Connected to iPhone")).toBeVisible();
  await phone.close(); // phone gone for good
  await pc.reload();
  // Not the used-up code: "disconnected", then a re-opened code.
  await expect(pc.getByTestId("reconnecting")).toBeVisible();
  await expect(pc.getByTestId("reconnecting").getByTestId("qr")).toBeVisible({ timeout: 20_000 });
  const again = await phoneBrowser.newPage();
  await again.goto((await pc.getByTestId("rescan-url").textContent())!);
  await expect(again.getByText("Connected to computer")).toBeVisible();
  await again.close();
});

test("a selection of hundreds of files goes through in parts", async ({ pc, phone }) => {
  test.setTimeout(120_000);
  await pair(pc, phone);
  const many = Array.from({ length: 260 }, (_, i) => ({ name: `IMG_${String(i).padStart(4, "0")}.JPG`, mimeType: "image/jpeg", buffer: Buffer.from(`photo ${i}`) }));
  await phone.getByTestId("pick-files").setInputFiles(many);
  await pc.getByTestId("always-accept").check(); // accept every part without asking
  await pc.getByTestId("accept-folder").click();
  // 250 go in the first transfer, the last 10 follow automatically.
  await expect(phone.getByTestId("send-complete")).toContainText("Sent 10 files", { timeout: 90_000 });
  await expectPcTransferComplete(pc);
  expect(Object.keys(await receivedFolder(pc))).toHaveLength(260);
});

test("the privacy page is one tap away and says files never touch the server", async ({ pc, phone }) => {
  await openReceiver(pc);
  await expect(pc.getByTestId("privacy-note")).toContainText("never through a server");
  await pc.locator("#about").getByRole("link", { name: "Privacy" }).click(); // footer: Privacy · FAQ
  await expect(pc.getByTestId("privacy")).toContainText("Your files never touch our servers");
  await phone.goto("/");
  await expect(phone.getByTestId("privacy-note")).toBeVisible();
});
