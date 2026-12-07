import { expect, expectPcTransferComplete, pair, openReceiver, readZip, receivedFolder, sha256Buffer, sha256File, test, type TestFile } from "./fixtures.ts";

const MB = 1024 * 1024;

function expectFolderMatches(received: Record<string, { size: number; sha256: string }>, sent: TestFile[]): void {
  expect(Object.keys(received).sort()).toEqual(sent.map((f) => f.name).sort());
  for (const file of sent) {
    expect(received[file.name], file.name).toEqual({ size: file.size, sha256: file.sha256 });
  }
}

test.describe("pairing", () => {
  test("phone and PC connect within 3 seconds of scanning", async ({ pc, phone }) => {
    const ms = await pair(pc, phone);
    console.log(`  paired in ${ms} ms`);
    expect(ms).toBeLessThan(3000);
  });

  test("both sides show that the connection stays on the local network", async ({ pc, phone }) => {
    await pair(pc, phone);
    await expect(pc.getByTestId("path")).toHaveText("Same network"); // no technical numbers
    await expect(phone.getByTestId("path")).toContainText("Same network");
  });

  test("a used QR code can't be used by a second phone", async ({ pc, phone, phoneBrowser }) => {
    const url = await openReceiver(pc);
    await phone.goto(url);
    await expect(phone.getByText("Connected to computer")).toBeVisible();
    const other = await phoneBrowser.newPage();
    await other.goto(url);
    await expect(other.getByTestId("ended")).toContainText("This code was already used");
    await other.close();
  });

  test("an unknown room shows a clear error", async ({ phone }) => {
    await phone.goto(`/r/${"0".repeat(32)}`);
    await expect(phone.getByTestId("ended")).toContainText("This code has expired");
  });

  test("a malformed link shows a clear error", async ({ phone }) => {
    await phone.goto("/r/not-a-room");
    await expect(phone.getByTestId("not-found")).toBeVisible();
  });
});

test.describe("transfer", () => {
  test("sends several files into the chosen folder, byte for byte", async ({ pc, phone, files }) => {
    const sent = [
      files.create("IMG_0001.HEIC", 3 * MB + 12345),
      files.create("IMG_0002.MOV", 24 * MB + 7),
      files.create("empty.txt", 0),
      files.create("exact-chunk.bin", 64 * 1024),
      files.createText("notes ünïcödé.txt", "hello from the phone ✓\n"),
    ];
    await pair(pc, phone);
    await phone.getByTestId("pick-files").setInputFiles(sent.map((f) => f.path));
    await expect(phone.getByTestId("send-awaiting-accept")).toBeVisible();

    const incoming = pc.getByTestId("incoming");
    await expect(incoming).toContainText("Incoming");
    await expect(incoming).toContainText("5 files");
    await expect(incoming).toContainText("IMG_0001.HEIC");
    await pc.getByTestId("accept-folder").click();

    await expect(pc.getByTestId("transfer-complete")).toContainText("Saved 5 files");
    await expect(pc.getByTestId("transfer-complete")).toContainText("Received");
    await expect(phone.getByTestId("send-complete")).toContainText("Sent 5 files");
    expectFolderMatches(await receivedFolder(pc), sent);
  });

  test("a second batch reuses the folder and never overwrites existing files", async ({ pc, phone, files }) => {
    const first = files.create("photo.jpg", 200_000);
    await pair(pc, phone);
    await phone.getByTestId("pick-files").setInputFiles([first.path]);
    await pc.getByTestId("accept-folder").click();
    await expectPcTransferComplete(pc);
    await pc.getByTestId("dismiss").click();
    await phone.getByTestId("send-dismiss").click();

    // Same name again: the PC keeps the old one and saves "photo (1).jpg".
    const second = files.create("photo.jpg", 300_000);
    await phone.getByTestId("pick-files").setInputFiles([second.path]);
    await expect(pc.getByTestId("accept-folder")).toContainText("Received"); // remembered
    await pc.getByTestId("accept-folder").click();
    await expectPcTransferComplete(pc);
    const received = await receivedFolder(pc);
    expect(received["photo.jpg"]?.sha256).toBe(first.sha256);
    expect(received["photo (1).jpg"]?.sha256).toBe(second.sha256);
  });

  test("declining on the PC tells the phone", async ({ pc, phone, files }) => {
    const f = files.create("secret.png", 1000);
    await pair(pc, phone);
    await phone.getByTestId("pick-files").setInputFiles([f.path]);
    await pc.getByTestId("decline").click();
    await expect(phone.getByTestId("send-rejected")).toContainText("Declined on the other device");
    expect(await receivedFolder(pc)).toEqual({});
  });

  test("the phone can cancel mid-transfer and the partial file is removed", async ({ pc, phone, files }) => {
    const big = files.create("big.mov", 400 * MB);
    await pair(pc, phone);
    await phone.getByTestId("pick-files").setInputFiles([big.path]);
    await pc.getByTestId("accept-folder").click();
    await expect(phone.getByTestId("send-sending")).toBeVisible();
    await phone.getByTestId("send-cancel").click();
    await expect(pc.getByTestId("transfer-rejected")).toContainText("Cancelled on the other device");
    await expect.poll(async () => Object.keys(await receivedFolder(pc))).toEqual([]);
  });

  for (const mode of ["blob", "stream"] as const) {
    test(`several files download as one zip, no multiple-download prompt (${mode})`, async ({ pc, phone, files, senderBrowser }) => {
      test.skip(mode === "stream" && senderBrowser === "webkit", "download mode is independent of the phone's browser");
      const sent = [files.create("a.heic", 5 * MB + 3), files.create("b.mov", 12 * MB), files.create("empty.txt", 0)];
      await pair(pc, phone, `?save=${mode}`);
      await phone.getByTestId("pick-files").setInputFiles(sent.map((f) => f.path));
      const all: import("@playwright/test").Download[] = [];
      pc.on("download", (d) => all.push(d));
      await pc.getByTestId("accept-download").click();
      const done = pc.getByTestId("transfer-complete");
      await expect(done).toContainText("Saved 3 files");
      await expect(done).toContainText(/Downloads › QRsendr .* \(3 files\)\.zip/);
      await expect.poll(() => all.length).toBe(1); // exactly one download
      expect(all[0]!.suggestedFilename()).toMatch(/^QRsendr .*\(3 files\)\.zip$/);
      const zip = readZip(await all[0]!.path());
      expect([...zip.keys()]).toEqual(sent.map((f) => f.name));
      for (const f of sent) expect(sha256Buffer(zip.get(f.name)!), f.name).toBe(f.sha256);
    });

    test(`a single file downloads as itself (${mode})`, async ({ pc, phone, files, senderBrowser }) => {
      test.skip(mode === "stream" && senderBrowser === "webkit", "download mode is independent of the phone's browser");
      const f = files.create("IMG_0001.HEIC", 3 * MB);
      await pair(pc, phone, `?save=${mode}`);
      await phone.getByTestId("pick-files").setInputFiles([f.path]);
      const download = pc.waitForEvent("download");
      await pc.getByTestId("accept-download").click();
      expect((await download).suggestedFilename()).toBe(f.name);
      await expect(pc.getByTestId("transfer-complete")).toContainText("Downloads");
      expect(await sha256File(await (await download).path())).toBe(f.sha256);
    });
  }
});

test.describe("resilience", () => {
  test("resumes after the phone locks mid-transfer (both connections drop)", async ({ pc, phone, files }) => {
    const video = files.create("IMG_0420.MOV", 150 * MB);
    await pair(pc, phone);
    await phone.getByTestId("pick-files").setInputFiles([video.path]);
    await pc.getByTestId("accept-folder").click();
    await expect(phone.getByTestId("send-sending")).toBeVisible();
    await expect.poll(() => pc.evaluate(() => (window as any).__qrsendr.progress()?.received ?? 0), { timeout: 30_000 }).toBeGreaterThan(30 * MB);

    const before = await pc.evaluate(() => (window as any).__qrsendr.progress().received as number);
    await phone.evaluate(() => (window as any).__qrsendr.simulateDrop());
    await expectPcTransferComplete(pc);
    await expect(phone.getByTestId("send-complete")).toBeVisible();
    expect(before).toBeLessThan(video.size);
    expectFolderMatches(await receivedFolder(pc), [video]);
  });

  test("resumes after the direct link drops on the PC side", async ({ pc, phone, files }) => {
    const video = files.create("clip.mov", 100 * MB);
    await pair(pc, phone);
    await phone.getByTestId("pick-files").setInputFiles([video.path]);
    await pc.getByTestId("accept-folder").click();
    await expect.poll(() => pc.evaluate(() => (window as any).__qrsendr.progress()?.received ?? 0), { timeout: 30_000 }).toBeGreaterThan(20 * MB);
    await pc.evaluate(() => (window as any).__qrsendr.simulateDrop());
    await expectPcTransferComplete(pc);
    expectFolderMatches(await receivedFolder(pc), [video]);
  });

  test("survives repeated drops", async ({ pc, phone, files }) => {
    const video = files.create("long.mov", 120 * MB);
    await pair(pc, phone);
    await phone.getByTestId("pick-files").setInputFiles([video.path]);
    await pc.getByTestId("accept-folder").click();
    for (const threshold of [15, 45, 80]) {
      await expect.poll(() => pc.evaluate(() => (window as any).__qrsendr.progress()?.received ?? 0), { timeout: 30_000 }).toBeGreaterThan(threshold * MB);
      await phone.evaluate(() => (window as any).__qrsendr.simulateDrop());
    }
    await expectPcTransferComplete(pc);
    expectFolderMatches(await receivedFolder(pc), [video]);
  });

  test("the PC shows a clear error when the network blocks direct connections", async ({ pc, phone }) => {
    // Block ICE by handing the phone no usable candidates: drop every candidate signal.
    await phone.addInitScript(() => {
      const Original = window.RTCPeerConnection;
      window.RTCPeerConnection = class extends Original {
        constructor(config?: RTCConfiguration) {
          super(config);
          Object.defineProperty(this, "onicecandidate", { set() {}, get() { return null; } });
        }
        override addIceCandidate(): Promise<void> {
          return Promise.resolve();
        }
      } as typeof RTCPeerConnection;
    });
    await pc.addInitScript(() => {
      const Original = window.RTCPeerConnection;
      window.RTCPeerConnection = class extends Original {
        override addIceCandidate(): Promise<void> {
          return Promise.resolve();
        }
      } as typeof RTCPeerConnection;
    });
    const url = await openReceiver(pc);
    await phone.goto(url);
    await expect(pc.getByTestId("blocked")).toBeVisible({ timeout: 30_000 });
    await expect(pc.getByTestId("blocked")).toContainText("blocking the connection");
    await expect(pc.getByTestId("hotspot-tip")).toContainText("Connect this computer");
    await expect(phone.getByTestId("hotspot-tip")).toContainText("Connect your computer", { timeout: 30_000 });
    // Both have a way out besides "Try again". The phone leaving also resets the PC to a fresh code.
    await expect(pc.getByTestId("start-over")).toBeVisible();
    await phone.getByTestId("cancel-blocked").click();
    await expect(phone.getByTestId("phone-home")).toBeVisible();
    await expect(pc.getByTestId("waiting")).toBeVisible();
  });
});

test.describe("QR code lifetime", () => {
  test("an expired QR code is replaced by a fresh one automatically", async ({ pc, phone, baseURL }) => {
    const shortLived = baseURL!.replace(/:(\d+)$/, (_, port: string) => `:${Number(port) + 1}`);
    await pc.goto(`${shortLived}/`);
    const first = await pc.getByTestId("join-url").textContent();
    await expect(pc.getByTestId("join-url")).not.toHaveText(first!, { timeout: 10_000 });
    const second = await pc.getByTestId("join-url").textContent();
    // The old code no longer works; the new one does.
    await phone.goto(first!);
    await expect(phone.getByTestId("ended")).toBeVisible();
    await phone.goto(second!);
    await expect(phone.getByText("Connected to computer")).toBeVisible();
  });
});

test.describe("pairing lifecycle", () => {
  test("the photo picker opens on the first tap", async ({ pc, phone }) => {
    await pair(pc, phone);
    const chooser = phone.waitForEvent("filechooser", { timeout: 5000 });
    await phone.getByText("Photos & videos").click();
    expect((await chooser).isMultiple()).toBe(true);
  });

  test("reloading the PC page keeps the same pairing", async ({ pc, phone }) => {
    await pair(pc, phone);
    await pc.reload();
    await expect(pc.getByText("Connected to iPhone")).toBeVisible();
    await expect(phone.getByText("Connected to computer")).toBeVisible();
    await expect(pc.getByTestId("waiting")).toHaveCount(0); // no new QR code needed
  });

  test("reloading the phone page keeps the same pairing", async ({ pc, phone, files }) => {
    await pair(pc, phone);
    await phone.reload();
    await expect(phone.getByText("Connected to computer")).toBeVisible();
    await expect(pc.getByText("Connected to iPhone")).toBeVisible();
    const f = files.create("after-reload.jpg", 50_000);
    await phone.getByTestId("pick-files").setInputFiles([f.path]);
    await pc.getByTestId("accept-folder").click();
    await expectPcTransferComplete(pc);
  });

  test("the PC can drop the phone and pair another one", async ({ pc, phone, phoneBrowser }) => {
    await pair(pc, phone);
    const firstUrl = phone.url();
    await pc.getByTestId("pair-new").click();
    await expect(phone.getByTestId("ended")).toContainText("Disconnected by the other device");
    const nextUrl = await pc.getByTestId("join-url").textContent();
    expect(nextUrl).not.toBe(firstUrl);
    const second = await phoneBrowser.newPage();
    await second.goto(nextUrl!);
    await expect(second.getByText("Connected to computer")).toBeVisible();
    // This second page has a desktop user agent: named by its OS (WebKit's says Mac), or "computer".
    await expect(pc.getByText(/Connected to (computer|Mac)/)).toBeVisible();
    await second.close();
  });

  test("the phone can disconnect, and the PC shows a fresh code", async ({ pc, phone }) => {
    await pair(pc, phone);
    const firstUrl = phone.url();
    await phone.getByTestId("disconnect").click();
    await expect(phone.getByTestId("phone-home")).toBeVisible();
    await expect(pc.getByTestId("waiting")).toBeVisible();
    expect(await pc.getByTestId("join-url").textContent()).not.toBe(firstUrl);
  });

  test("if the PC page reloads mid-transfer, the phone says so instead of hanging", async ({ pc, phone, files }) => {
    const big = files.create("big.mov", 300 * MB);
    await pair(pc, phone);
    await phone.getByTestId("pick-files").setInputFiles([big.path]);
    await pc.getByTestId("accept-folder").click();
    await expect(phone.getByTestId("send-sending")).toBeVisible();
    await pc.reload();
    await expect(phone.getByTestId("send-rejected")).toContainText("Send again", { timeout: 30_000 });
    await expect(pc.getByText("Connected to iPhone")).toBeVisible();
    // One tap sends the same files again.
    await phone.getByTestId("send-retry").click();
    await pc.getByTestId("accept-folder").click();
    await expectPcTransferComplete(pc, 60_000);
    expect(Object.keys(await receivedFolder(pc))).toEqual(["big.mov"]);
  });
});
