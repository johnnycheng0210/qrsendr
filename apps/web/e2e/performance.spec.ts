import { readdirSync, readFileSync } from "node:fs";
import type { Browser, CDPSession, Page } from "@playwright/test";
import { expect, pair, receivedFolder, test } from "./fixtures.ts";

const MB = 1024 * 1024;
/** PCDROP_PERF_MB=2048 runs the milestone's 2 GB check; the default keeps CI quick. */
const SIZE_MB = Number(process.env.PCDROP_PERF_MB ?? 256);

/** Resident memory of a browser and all its child processes (Linux /proc), in bytes. */
function browserRss(browser: Browser): number {
  const root = (browser as unknown as { process?: () => { pid?: number } | null }).process?.()?.pid;
  if (!root) return Number.NaN;
  const children = new Map<number, number[]>();
  const rss = new Map<number, number>();
  for (const entry of readdirSync("/proc")) {
    if (!/^\d+$/.test(entry)) continue;
    try {
      const status = readFileSync(`/proc/${entry}/status`, "utf8");
      const ppid = Number(/PPid:\s+(\d+)/.exec(status)?.[1]);
      const kb = Number(/VmRSS:\s+(\d+)/.exec(status)?.[1] ?? 0);
      rss.set(Number(entry), kb * 1024);
      children.set(ppid, [...(children.get(ppid) ?? []), Number(entry)]);
    } catch {
      /* process exited */
    }
  }
  let total = 0;
  const stack = [root];
  while (stack.length) {
    const pid = stack.pop()!;
    total += rss.get(pid) ?? 0;
    stack.push(...(children.get(pid) ?? []));
  }
  return total;
}

function rssSampler(browser: Browser): { stop(): { base: number; peak: number } } {
  const base = browserRss(browser);
  let peak = base;
  const timer = setInterval(() => (peak = Math.max(peak, browserRss(browser))), 200);
  return {
    stop() {
      clearInterval(timer);
      return { base, peak };
    },
  };
}

/** Samples a Chromium page's JS heap via CDP while a transfer runs. */
async function heapSampler(page: Page): Promise<{ stop(): Promise<number> }> {
  const cdp: CDPSession = await page.context().newCDPSession(page);
  await cdp.send("Performance.enable");
  let peak = 0;
  let running = true;
  const loop = (async () => {
    while (running) {
      const { metrics } = await cdp.send("Performance.getMetrics");
      const used = metrics.find((m) => m.name === "JSHeapUsedSize")?.value ?? 0;
      peak = Math.max(peak, used);
      await new Promise((r) => setTimeout(r, 100));
    }
  })();
  return {
    async stop() {
      running = false;
      await loop;
      await cdp.detach();
      return peak;
    },
  };
}

test(`throughput and flat memory for a ${SIZE_MB} MB video`, async ({ pc, phone, files, senderBrowser, pcBrowser, phoneBrowser }) => {
  test.setTimeout(Math.max(120_000, SIZE_MB * 400));
  const video = files.create("IMG_9999.MOV", SIZE_MB * MB);
  await pair(pc, phone);
  await phone.getByTestId("pick-files").setInputFiles([video.path]);
  await expect(pc.getByTestId("accept-folder")).toBeVisible();

  const pcRss = rssSampler(pcBrowser);
  const phoneRss = rssSampler(phoneBrowser);
  const pcHeap = await heapSampler(pc);
  const phoneHeap = senderBrowser === "chromium" ? await heapSampler(phone) : null;
  const started = Date.now();
  await pc.getByTestId("accept-folder").click();
  await expect(pc.getByTestId("transfer-complete")).toBeVisible({ timeout: SIZE_MB * 400 });
  const seconds = (Date.now() - started) / 1000;
  const pcPeak = await pcHeap.stop();
  const phonePeak = (await phoneHeap?.stop()) ?? Number.NaN;
  const pcMem = pcRss.stop();
  const phoneMem = phoneRss.stop();
  const growth = (m: { base: number; peak: number }) => `${((m.peak - m.base) / MB).toFixed(0)} MB`;

  const mbps = SIZE_MB / seconds;
  console.log(
    `  ${SIZE_MB} MB in ${seconds.toFixed(1)} s = ${mbps.toFixed(0)} MB/s (${((mbps * 8 * 1.048576)).toFixed(0)} Mbit/s); ` +
      `peak JS heap: PC ${(pcPeak / MB).toFixed(0)} MB, phone ${Number.isNaN(phonePeak) ? "n/a (WebKit)" : `${(phonePeak / MB).toFixed(0)} MB`}; ` +
      `browser RSS growth: PC ${growth(pcMem)}, phone ${growth(phoneMem)}`,
  );
  // Memory must not scale with file size: well under the file size, and bounded.
  expect(pcPeak).toBeLessThan(96 * MB);
  if (!Number.isNaN(phonePeak)) expect(phonePeak).toBeLessThan(96 * MB);
  // Whole-browser memory (includes ArrayBuffers and network buffers) must not grow with the file.
  if (!Number.isNaN(pcMem.base)) expect(pcMem.peak - pcMem.base).toBeLessThan(Math.min(256 * MB, video.size / 2));
  if (!Number.isNaN(phoneMem.base)) expect(phoneMem.peak - phoneMem.base).toBeLessThan(Math.min(256 * MB, video.size / 2));
  // A local loopback link must comfortably beat the home Wi-Fi target (90 MB in < 10 s).
  expect(mbps).toBeGreaterThan(9);

  expect(await receivedFolder(pc)).toEqual({ [video.name]: { size: video.size, sha256: video.sha256 } });
});
