#!/usr/bin/env node
/**
 * Post-deploy smoke test. Run against the real site:
 *
 *   pnpm smoke https://yourdomain          # everything
 *   pnpm smoke https://xyz.trycloudflare.com --dev   # skip production-only checks
 *   pnpm smoke http://127.0.0.1:8787 --local         # a local server (wrangler dev): http, no redirect check
 *
 * Checks the hosting setup (HTTPS, headers, search, origin lock) and then pairs
 * two real browsers through the site and sends files both ways.
 * Exits non-zero if anything fails.
 */
import { chromium, devices } from "@playwright/test";
import { createHash, randomBytes } from "node:crypto";
import { request as httpsRequest } from "node:https";
import { request as httpRequest } from "node:http";
import { mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const args = process.argv.slice(2);
const dev = args.includes("--dev");
const local = args.includes("--local");
const base = args.find((a) => !a.startsWith("--"))?.replace(/\/$/, "");
if (!base?.startsWith("https://") && !(local && base?.startsWith("http://"))) {
  console.error("Usage: pnpm smoke https://yourdomain [--dev] | http://127.0.0.1:8787 --local");
  process.exit(2);
}

let failed = 0;
const results = [];
async function check(name, fn, { prodOnly = false, httpsOnly = false, skipIf = false } = {}) {
  if (skipIf) return void results.push(["SKIP", name, skipIf]);
  if (prodOnly && dev) return void results.push(["SKIP", name, "production only"]);
  if (httpsOnly && local) return void results.push(["SKIP", name, "needs the real HTTPS front end"]);
  try {
    const note = await fn();
    results.push(["PASS", name, note ?? ""]);
  } catch (e) {
    failed++;
    results.push(["FAIL", name, e instanceof Error ? e.message : String(e)]);
  }
  const [s, n, d] = results.at(-1);
  console.log(`${s === "PASS" ? "✓" : s === "FAIL" ? "✗" : "-"} ${n}${d ? `  (${d})` : ""}`);
}
const assert = (ok, msg) => {
  if (!ok) throw new Error(msg);
};
const head = async (path, init) => fetch(base + path, { redirect: "manual", ...init });

// ---- hosting ------------------------------------------------------------
await check("health check", async () => {
  const r = await head("/healthz");
  assert(r.ok && (await r.text()).trim() === "ok", `status ${r.status}`);
});

await check(
  "plain HTTP redirects to HTTPS",
  async () => {
    const r = await fetch(base.replace("https://", "http://") + "/", { redirect: "manual" });
    const to = r.headers.get("location") ?? "";
    assert(r.status >= 300 && r.status < 400 && to.startsWith("https://"), `status ${r.status}, location "${to}"`);
  },
  // *.workers.dev can't force HTTPS (that's a setting on your own domain: "Always Use HTTPS").
  { prodOnly: true, httpsOnly: true, skipIf: new URL(base).hostname.endsWith(".workers.dev") && "workers.dev can't redirect; use a custom domain" },
);

const home = await head("/");
const h = (n) => home.headers.get(n) ?? "";
await check("security headers", () => {
  assert(h("content-security-policy").includes("default-src"), "content-security-policy missing");
  assert(h("x-content-type-options") === "nosniff", "x-content-type-options missing");
  assert(h("referrer-policy") === "no-referrer", "referrer-policy missing");
  assert(h("permissions-policy").includes("camera"), "permissions-policy missing");
  assert(h("x-frame-options") || h("content-security-policy").includes("frame-ancestors"), "framing not blocked");
});
await check("HSTS on", () => assert(h("strict-transport-security").includes("max-age"), "missing: check apps/web/public/_headers is deployed"), { prodOnly: true });

await check("pairing links hidden from search", async () => {
  const r = await head("/r/" + "0".repeat(32));
  assert((r.headers.get("x-robots-tag") ?? "").includes("noindex"), "no x-robots-tag: noindex on /r/");
});
await check("home page indexable", () => assert(!h("x-robots-tag").includes("noindex"), "home page is noindex"));

const html = await home.text();
await check("canonical link uses this site", () => {
  const canon = html.match(/<link rel="canonical" href="([^"]+)"/)?.[1] ?? "";
  assert(canon === base + "/", `canonical is "${canon}": rebuild with QRSENDR_SITE_URL=${base}`);
});
await check("sitemap and robots", async () => {
  const sm = await (await head("/sitemap.xml")).text();
  const urls = [...sm.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
  assert(urls.length >= 5, `sitemap has ${urls.length} URLs`);
  const wrong = urls.filter((u) => !u.startsWith(base + "/"));
  assert(!wrong.length, `sitemap points elsewhere: ${wrong[0]}`);
  for (const u of urls) {
    const r = await fetch(u);
    assert(r.ok, `${u} → ${r.status}`);
  }
  const robots = await (await head("/robots.txt")).text();
  assert(robots.includes("Disallow: /r/") && robots.includes(`Sitemap: ${base}/sitemap.xml`), "robots.txt incomplete");
  return `${urls.length} pages`;
});
await check("social preview image", async () => {
  const r = await head("/og.png");
  assert(r.ok && (r.headers.get("content-type") ?? "").includes("image/png"), `og.png → ${r.status}`);
});
await check("assets cached long-term", async () => {
  const asset = html.match(/\/assets\/[^"]+\.js/)?.[0];
  assert(asset, "no /assets/*.js in the page");
  const r = await head(asset);
  assert((r.headers.get("cache-control") ?? "").includes("immutable"), `cache-control: ${r.headers.get("cache-control")}`);
});

/** Raw WebSocket upgrade with a chosen Origin; resolves with the HTTP status (101 = accepted). */
function upgradeStatus(origin) {
  return new Promise((resolve, reject) => {
    const req = (base.startsWith("https://") ? httpsRequest : httpRequest)(base + "/ws", {
      headers: {
        Connection: "Upgrade",
        Upgrade: "websocket",
        "Sec-WebSocket-Version": "13",
        "Sec-WebSocket-Key": randomBytes(16).toString("base64"),
        Origin: origin,
      },
    });
    req.on("upgrade", (res, socket) => {
      socket.destroy();
      resolve(res.statusCode);
    });
    req.on("response", (res) => {
      res.resume();
      resolve(res.statusCode);
    });
    req.on("error", reject);
    req.setTimeout(10_000, () => req.destroy(new Error("timeout")));
    req.end();
  });
}
await check("signaling accepts this site", async () => assert((await upgradeStatus(base)) === 101, "own origin refused"));
await check(
  "signaling refuses other sites",
  async () => {
    const s = await upgradeStatus("https://evil.example");
    assert(s !== 101, "accepted a foreign Origin: set ALLOWED_ORIGINS on the Worker");
  },
  { prodOnly: true },
);

// ---- real transfer through the site ----------------------------------------
const dir = mkdtempSync(join(tmpdir(), "qrsendr-smoke-"));
const sha = (buf) => createHash("sha256").update(buf).digest("hex");
const make = (name, size) => {
  const path = join(dir, name);
  writeFileSync(path, randomBytes(size));
  return path;
};
// Without mDNS (CI runners have none), local candidates must be plain IPs to connect.
const browser = await chromium.launch({ args: ["--disable-features=WebRtcHideLocalIpsWithMdns"] });
try {
  const pcCtx = await browser.newContext({ acceptDownloads: true });
  const phoneCtx = await browser.newContext({ ...devices["iPhone 15"], acceptDownloads: true });
  const pc = await pcCtx.newPage();
  const phone = await phoneCtx.newPage();
  const errors = [];
  for (const p of [pc, phone]) p.on("console", (m) => m.type() === "error" && /Content Security Policy|Refused/.test(m.text()) && errors.push(m.text()));

  await check("phone and PC pair", async () => {
    await pc.goto(base + "/");
    await pc.getByTestId("qr").locator("svg").waitFor({ timeout: 15_000 });
    let url = await pc.getByTestId("join-url").textContent();
    // Locally the QR code may carry another address for this machine (e.g. its LAN IP);
    // the test's "phone" uses the same address as the PC.
    if (local) url = url?.replace(/^https?:\/\/[^/]+/, base) ?? null;
    assert(url?.startsWith(base + "/r/"), `QR code points to ${url}`);
    const t = Date.now();
    await phone.goto(url);
    await pc.getByTestId("status").filter({ hasText: "Connected" }).waitFor({ timeout: 20_000 });
    await phone.getByTestId("pick-files").waitFor({ timeout: 10_000 });
    return `${((Date.now() - t) / 1000).toFixed(1)} s`;
  });

  await check("phone → PC: 2 files arrive intact (zip)", async () => {
    const files = [make("IMG_0001.HEIC", 3_000_000), make("IMG_0002.MOV", 20_000_000)];
    await phone.getByTestId("pick-files").setInputFiles(files);
    const dl = pc.waitForEvent("download", { timeout: 60_000 });
    await pc.getByTestId("accept-download").click();
    const d = await dl;
    const zip = readFileSync(await d.path());
    // Stored (uncompressed) zip: each file's bytes appear verbatim.
    for (const f of files) assert(zip.includes(readFileSync(f)), `${f} missing or changed in the zip`);
    await pc.getByTestId("transfer-complete").waitFor({ timeout: 30_000 });
  });

  await check("PC → phone: a file arrives intact", async () => {
    const f = make("report.pdf", 2_000_000);
    await pc.getByTestId("pc-pick").setInputFiles([f]);
    await phone.getByTestId("phone-accept").click({ timeout: 30_000 });
    await phone.getByTestId("phone-recv-complete").waitFor({ timeout: 60_000 });
    const dl = phone.waitForEvent("download", { timeout: 30_000 });
    await phone.getByTestId("phone-save").click();
    assert(sha(readFileSync(await (await dl).path())) === sha(readFileSync(f)), "hash mismatch");
  });

  await check("no CSP violations", () => assert(!errors.length, errors[0]));
} finally {
  await browser.close();
}

console.log(`\n${failed ? `${failed} failed` : "All good"}: ${results.filter((r) => r[0] === "PASS").length} passed, ${results.filter((r) => r[0] === "SKIP").length} skipped`);
process.exit(failed ? 1 : 0);
