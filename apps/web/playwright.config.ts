import { defineConfig } from "@playwright/test";
import type { TestFixtures, WorkerFixtures } from "./e2e/fixtures.ts";

const PORT = Number(process.env.QRSENDR_E2E_PORT ?? 8788);

/**
 * Each test drives two browsers: the PC (receiver, always Chromium, like Chrome/Edge
 * on Windows) and the phone (sender). The project picks the phone's engine:
 * WebKit stands in for iPhone Safari.
 */
export default defineConfig<TestFixtures, WorkerFixtures>({
  testDir: "e2e",
  timeout: 120_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  reporter: [["list"]],
  use: { baseURL: `http://127.0.0.1:${PORT}`, trace: "retain-on-failure" },
  projects: [
    { name: "chromium→chromium", use: { senderBrowser: "chromium" } },
    { name: "webkit→chromium", use: { senderBrowser: "webkit" } },
  ],
  webServer: [
    {
      // Production build served by the real Worker in Cloudflare's local runtime (workerd),
      // with rooms as Durable Objects. No STUN (everything is local); no rate limits
      // (the suite opens far more codes per minute from one address than any person).
      command: `vite build --logLevel warn && ${wrangler(PORT, { RATE_LIMITS: "off", ICE_SERVERS: "[]" })}`,
      url: `http://127.0.0.1:${PORT}/healthz`,
      // Always build and serve the current code (a reused server could be stale).
      reuseExistingServer: false,
      timeout: 300_000,
      env: { VITE_TEST_HOOKS: "1", WRANGLER_SEND_METRICS: "false" },
    },
    {
      // Same build, but QR codes expire after 2 s (for the auto-renew test).
      // Starts once the main server is up, so the site has finished building.
      command: `sh -c 'until curl -sf http://127.0.0.1:${PORT}/healthz >/dev/null; do sleep 0.3; done; exec ${wrangler(PORT + 1, { RATE_LIMITS: "off", ICE_SERVERS: "[]", ROOM_TTL_MS: "2000" })}'`,
      url: `http://127.0.0.1:${PORT + 1}/healthz`,
      reuseExistingServer: false,
      timeout: 300_000,
      env: { WRANGLER_SEND_METRICS: "false" },
    },
  ],
});

/** `wrangler dev` for apps/signal on `port`, with fresh local storage and the given vars. */
function wrangler(port: number, vars: Record<string, string>): string {
  const flags = Object.entries(vars).map(([k, v]) => `--var ${k}:${v}`);
  return [
    "pnpm -C ../signal exec wrangler dev",
    `--port ${port} --ip 127.0.0.1 --inspector-port ${port + 1000}`,
    `--persist-to .wrangler/e2e-${port}-${process.pid}`,
    "--show-interactive-dev-session=false --log-level error",
    ...flags,
  ].join(" ");
}
