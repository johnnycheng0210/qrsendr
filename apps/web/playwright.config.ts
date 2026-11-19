import { defineConfig } from "@playwright/test";
import type { TestFixtures, WorkerFixtures } from "./e2e/fixtures.ts";

const PORT = Number(process.env.PCDROP_E2E_PORT ?? 8788);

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
      // Production build served by the real Rust server, no STUN (everything is local).
      command: "vite build --logLevel warn && cargo run --release -q -p pcdrop-signal",
      url: `http://127.0.0.1:${PORT}/healthz`,
      // Always build and serve the current code (a reused server could be stale).
      reuseExistingServer: false,
      timeout: 300_000,
      env: {
        VITE_TEST_HOOKS: "1",
        // The suite creates far more codes per minute from one address than any person.
        PCDROP_ROOMS_PER_IP_PER_MINUTE: "100000",
        PCDROP_MAX_CONNECTIONS_PER_IP: "1000",
        PCDROP_ADDR: `127.0.0.1:${PORT}`,
        PCDROP_STATIC_DIR: "dist",
        PCDROP_ICE_SERVERS: "[]",
        // Keep QR links on loopback (the server would otherwise advertise its LAN IP).
        PCDROP_PUBLIC_ORIGIN: `http://127.0.0.1:${PORT}`,
        RUST_LOG: "warn",
      },
    },
    {
      // Same build, but QR codes expire after 2 s (for the auto-renew test).
      // Starts once the main server is up, so the site has finished building.
      command: `sh -c 'until curl -sf http://127.0.0.1:${PORT}/healthz >/dev/null; do sleep 0.3; done; exec cargo run --release -q -p pcdrop-signal'`,
      url: `http://127.0.0.1:${PORT + 1}/healthz`,
      reuseExistingServer: false,
      timeout: 300_000,
      env: {
        PCDROP_ADDR: `127.0.0.1:${PORT + 1}`,
        PCDROP_STATIC_DIR: "dist",
        PCDROP_ICE_SERVERS: "[]",
        PCDROP_PUBLIC_ORIGIN: `http://127.0.0.1:${PORT + 1}`,
        PCDROP_ROOM_TTL_SECS: "2",
        PCDROP_ROOMS_PER_IP_PER_MINUTE: "100000",
        PCDROP_MAX_CONNECTIONS_PER_IP: "1000",
        RUST_LOG: "warn",
      },
    },
  ],
});
