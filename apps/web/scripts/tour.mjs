#!/usr/bin/env node
/**
 * Visual tour: walks a PC and a phone through every screen and saves a screenshot
 * of each, for design review. Needs a test-hooks build served locally:
 *
 *   VITE_TEST_HOOKS=1 pnpm build                   (in apps/web: the test hook is needed)
 *   pnpm -C ../signal exec wrangler dev --port 8791 --var RATE_LIMITS:off
 *   node scripts/tour.mjs http://127.0.0.1:8791 out-dir [dark]
 *
 * Some states (blocked, offline, ended…) are forced through the test hook so the
 * tour doesn't have to break a real network; the cards rendered are the real ones.
 */
import { chromium, devices } from "@playwright/test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const [base, out, scheme = "light"] = process.argv.slice(2);
mkdirSync(out, { recursive: true });
const tmp = join(tmpdir(), "qrsendr-tour");
mkdirSync(tmp, { recursive: true });
const file = (name, size) => {
  const p = join(tmp, name);
  writeFileSync(p, Buffer.alloc(size, 1));
  return p;
};

const browser = await chromium.launch({
  args: ["--disable-features=WebRtcHideLocalIpsWithMdns", "--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream"],
});
const pcCtx = await browser.newContext({ viewport: { width: 1100, height: 860 }, colorScheme: scheme, acceptDownloads: true });
const phoneCtx = await browser.newContext({ ...devices["iPhone 15"], colorScheme: scheme, acceptDownloads: true });
const pc = await pcCtx.newPage();
const phone = await phoneCtx.newPage();
let n = 0;
const settle = (p) => p.waitForTimeout(450);
async function shot(page, name) {
  await settle(page);
  const path = join(out, `${String(++n).padStart(2, "0")}-${name}.png`);
  await page.screenshot({ path, fullPage: true });
  console.log(path);
}
const force = (page, patch) => page.evaluate((p) => window.__qrsendr.set(p), patch);

// ---- pairing --------------------------------------------------------------
await pc.goto(base + "/");
await pc.getByTestId("qr").locator("svg").waitFor();
await shot(pc, "pc-waiting");
await pc.getByRole("button", { name: "FAQ" }).click();
await pc.locator("#faq summary").first().click();
await shot(pc, "pc-waiting-faq-open");
await pc.getByRole("button", { name: "FAQ" }).click();

await phone.goto(base + "/");
await shot(phone, "phone-home");
await phone.getByRole("button", { name: /Scan QR code/ }).click().catch(() => {});
await shot(phone, "phone-scanner");
await phone.goto(base + "/privacy");
await shot(phone, "phone-privacy");
await phone.goto(base + "/r/not-a-room");
await shot(phone, "phone-bad-link");

const url = (await pc.getByTestId("join-url").textContent()).replace(/^https?:\/\/[^/]+/, base);
await phone.goto(url);
await phone.getByTestId("pick-files").waitFor({ state: "attached" });
await pc.getByTestId("idle").waitFor();
await shot(pc, "pc-connected");
await shot(phone, "phone-connected-picker");
await pc.getByTestId("show-qr").click();
await shot(pc, "pc-rescan-qr");
await pc.getByRole("button", { name: "Hide" }).click();

// ---- phone → PC -----------------------------------------------------------
await phone.getByTestId("pick-files").setInputFiles([file("IMG_0001.HEIC", 2_400_000), file("IMG_0002.HEIC", 3_100_000), file("Video_2026-11-18.mov", 48_000_000), file("Notes.pdf", 220_000), file("IMG_0003.JPG", 1_800_000)]);
await pc.getByTestId("incoming").waitFor();
await shot(pc, "pc-incoming");
await shot(phone, "phone-awaiting-accept");
await pc.getByTestId("accept-download").click();
await pc.getByTestId("transfer-complete").waitFor({ timeout: 60_000 });
await shot(pc, "pc-saved");
await phone.getByTestId("send-complete").waitFor();
await shot(phone, "phone-sent");
await pc.getByTestId("dismiss").click();
await phone.getByTestId("send-dismiss").click();

// Big file: catch progress mid-way.
await phone.getByTestId("pick-files").setInputFiles([file("IMG_0420.MOV", 900_000_000)]);
await pc.getByTestId("accept-download").click();
await pc.getByTestId("transfer-receiving").waitFor();
await pc.waitForTimeout(1500);
await shot(pc, "pc-receiving");
await shot(phone, "phone-sending");
await phone.getByTestId("send-cancel").click();
await pc.getByTestId("transfer-rejected").waitFor();
await shot(pc, "pc-cancelled-on-phone");
await shot(phone, "phone-after-own-cancel");
await pc.getByTestId("dismiss").click();

// Declined.
await phone.getByTestId("pick-files").setInputFiles([file("IMG_0005.HEIC", 1_000_000)]);
await pc.getByTestId("decline").click();
await phone.getByTestId("send-rejected").waitFor();
await shot(pc, "pc-after-own-decline");
await shot(phone, "phone-declined");
await phone.getByTestId("send-dismiss").click();

// ---- PC → phone -----------------------------------------------------------
await pc.getByTestId("pc-pick").setInputFiles([file("Presentation.pdf", 4_000_000), file("Holiday.jpg", 2_000_000)]);
await phone.getByTestId("phone-incoming").waitFor();
await shot(phone, "phone-incoming");
await shot(pc, "pc-awaiting-accept");
await phone.getByTestId("phone-accept").click();
await phone.getByTestId("phone-recv-complete").waitFor();
await shot(phone, "phone-received");
await pc.getByTestId("pc-send-complete").waitFor();
await shot(pc, "pc-sent");
await phone.getByTestId("phone-recv-done").click();
await pc.getByTestId("pc-send-dismiss").click();

// PC cancels a send mid-way: the phone hears about it calmly.
await pc.getByTestId("pc-pick").setInputFiles([file("Big.mov", 900_000_000)]);
await phone.getByTestId("phone-accept").click();
await phone.getByTestId("phone-recv-receiving").waitFor();
await pc.waitForTimeout(800);
await shot(phone, "phone-receiving");
await shot(pc, "pc-sending");
await pc.getByTestId("pc-send-cancel").click();
await phone.getByTestId("phone-recv-rejected").waitFor();
await shot(phone, "phone-cancelled-on-pc");
await shot(pc, "pc-after-own-cancel");
await phone.getByRole("button", { name: "OK" }).click();

// ---- connection problems (forced) ----------------------------------------
await force(phone, { phase: "reconnecting", offline: true });
await shot(phone, "phone-offline");
await force(phone, { phase: "reconnecting", offline: false });
await shot(phone, "phone-reconnecting");
await force(pc, { phase: "reconnecting" });
await shot(pc, "pc-phone-disconnected");
await force(pc, { phase: "reconnecting", rescan: true });
await shot(pc, "pc-phone-disconnected-qr");
await force(pc, { phase: "connecting", rescan: false });
await shot(pc, "pc-connecting");
await force(phone, { phase: "blocked" });
await shot(phone, "phone-blocked");
await force(pc, { phase: "blocked" });
await shot(pc, "pc-blocked");
await force(phone, { phase: "ended", error: "Disconnected by the PC" });
await shot(phone, "phone-ended-by-pc");
await force(phone, { phase: "ended", error: "That code was already used" });
await shot(phone, "phone-ended-code-used");
await force(pc, { phase: "ended", error: "This session has ended" });
await shot(pc, "pc-ended");
await force(phone, { phase: "connecting", offline: false, error: null });
await phone.waitForTimeout(15_500);
await shot(phone, "phone-cant-reach-pc");

// Unsupported browser.
const old = await phoneCtx.newPage();
await old.addInitScript(() => delete window.RTCPeerConnection);
await old.goto(base + "/");
await shot(old, "phone-unsupported");

await browser.close();
