import type { Page } from "@playwright/test";
import { SEGMENT_BYTES, expect, expectPcTransferComplete, pair, receivedFolder, test } from "./fixtures.ts";

const MB = 1024 * 1024;

/** Name → { size, segmented SHA-256 } of the files the phone has received (staged). */
async function phoneReceived(phone: Page): Promise<Record<string, { size: number; sha256: string }>> {
  return phone.evaluate(async (segment) => {
    const hex = (buf: ArrayBuffer) => Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");
    const files: File[] = (window as any).__qrsendr.getSnapshot().received;
    const out: Record<string, { size: number; sha256: string }> = {};
    for (const file of files) {
      const digests: string[] = [];
      for (let start = 0; start < file.size || digests.length === 0; start += segment) {
        digests.push(hex(await crypto.subtle.digest("SHA-256", await file.slice(start, start + segment).arrayBuffer())));
      }
      out[file.name] = { size: file.size, sha256: digests.join(",") };
    }
    return out;
  }, SEGMENT_BYTES);
}

test.describe("PC → phone", () => {
  test("the PC sends files and the phone receives them intact", async ({ pc, phone, files }) => {
    const sent = [files.create("presentation.pdf", 2 * MB + 5), files.create("holiday.mov", 30 * MB), files.create("empty.txt", 0)];
    await pair(pc, phone);
    await pc.getByTestId("pc-pick").setInputFiles(sent.map((f) => f.path));
    await expect(pc.getByTestId("pc-send-awaiting-accept")).toContainText("Waiting for the other device");
    const offer = phone.getByTestId("phone-incoming");
    await expect(offer).toContainText("Incoming");
    await expect(offer).toContainText("3 files");
    await phone.getByTestId("phone-accept").click();
    await expect(phone.getByTestId("phone-recv-complete")).toContainText("Received 3 files");
    await expect(pc.getByTestId("pc-send-complete")).toContainText("Sent 3 files");
    const got = await phoneReceived(phone);
    for (const f of sent) expect(got[f.name], f.name).toEqual({ size: f.size, sha256: f.sha256 });
  });

  test("the phone can decline", async ({ pc, phone, files }) => {
    const f = files.create("x.zip", 1000);
    await pair(pc, phone);
    await pc.getByTestId("pc-pick").setInputFiles([f.path]);
    await phone.getByTestId("phone-decline").click();
    await expect(pc.getByTestId("pc-send-rejected")).toContainText("Declined on the other device");
  });

  test("dropping files onto the PC page sends them", async ({ pc, phone }) => {
    await pair(pc, phone);
    await pc.evaluate(() => {
      const dt = new DataTransfer();
      dt.items.add(new File(["dropped bytes"], "dropped.txt", { type: "text/plain" }));
      for (const type of ["dragenter", "dragover", "drop"]) {
        window.dispatchEvent(new DragEvent(type, { dataTransfer: dt, bubbles: true, cancelable: true }));
      }
    });
    await phone.getByTestId("phone-accept").click();
    await expect(phone.getByTestId("phone-recv-complete")).toBeVisible();
    expect(Object.keys(await phoneReceived(phone))).toEqual(["dropped.txt"]);
  });

  test("received files can be saved from the phone", async ({ pc, phone, files }) => {
    const f = files.create("photo.jpg", 400_000);
    await pair(pc, phone);
    await pc.getByTestId("pc-pick").setInputFiles([f.path]);
    await phone.getByTestId("phone-accept").click();
    const save = phone.getByTestId("phone-save");
    await expect(save).toBeVisible();
    // Headless browsers have no share sheet, so this is the download fallback.
    if ((await save.textContent())?.includes("Download")) {
      const download = phone.waitForEvent("download");
      await save.click();
      expect((await download).suggestedFilename()).toBe("photo.jpg");
    }
  });

  test("resumes after the phone drops mid-transfer", async ({ pc, phone, files }) => {
    const big = files.create("big.mov", 120 * MB);
    await pair(pc, phone);
    await pc.getByTestId("pc-pick").setInputFiles([big.path]);
    await phone.getByTestId("phone-accept").click();
    await expect.poll(() => phone.evaluate(() => (window as any).__qrsendr.incomingProgress()?.done ?? 0), { timeout: 30_000 }).toBeGreaterThan(25 * MB);
    await phone.evaluate(() => (window as any).__qrsendr.simulateDrop());
    await expect(phone.getByTestId("phone-recv-complete")).toBeVisible({ timeout: 60_000 });
    expect(await phoneReceived(phone)).toEqual({ [big.name]: { size: big.size, sha256: big.sha256 } });
  });
});

test.describe("both directions at once", () => {
  test("phone → PC and PC → phone run simultaneously", async ({ pc, phone, files }) => {
    const up = files.create("from-phone.mov", 60 * MB);
    const down = files.create("from-pc.zip", 50 * MB);
    await pair(pc, phone);
    await phone.getByTestId("pick-files").setInputFiles([up.path]);
    await pc.getByTestId("pc-pick").setInputFiles([down.path]);
    await pc.getByTestId("accept-folder").click();
    await phone.getByTestId("phone-accept").click();
    await expectPcTransferComplete(pc, 60_000);
    await expect(phone.getByTestId("phone-recv-complete")).toBeVisible({ timeout: 60_000 });
    await expect(phone.getByTestId("send-complete")).toBeVisible();
    await expect(pc.getByTestId("pc-send-complete")).toBeVisible();
    expect(await receivedFolder(pc)).toEqual({ [up.name]: { size: up.size, sha256: up.sha256 } });
    expect(await phoneReceived(phone)).toEqual({ [down.name]: { size: down.size, sha256: down.sha256 } });
  });
});
