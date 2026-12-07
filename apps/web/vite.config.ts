import react from "@vitejs/plugin-react";
import { resolve } from "node:path";
import { defineConfig, type Plugin } from "vite";
import { generateSeo } from "./seo/build.ts";

/** After a production build: landing pages, sitemap, robots, and the site URL in index.html. */
function seo(): Plugin {
  let outDir = resolve(import.meta.dirname, "dist");
  return {
    name: "qrsendr-seo",
    apply: "build",
    configResolved(config) {
      // Honour --outDir (e.g. the tour build), instead of always writing into dist/.
      outDir = resolve(config.root, config.build.outDir);
    },
    closeBundle() {
      const site = process.env.QRSENDR_SITE_URL;
      if (!site) this.warn("QRSENDR_SITE_URL is not set: canonical links and the sitemap use http://localhost:8787");
      generateSeo(outDir, site ?? "http://localhost:8787");
    },
  };
}

// In development the Worker runs separately (`pnpm dev:server`: wrangler dev on port 8787);
// Vite proxies the WebSocket and config endpoint to it so the page stays same-origin.
const signal = process.env.QRSENDR_SIGNAL_URL ?? "http://127.0.0.1:8787";

export default defineConfig({
  plugins: [react(), seo()],
  server: {
    host: true,
    proxy: {
      "/ws": { target: signal, ws: true },
      "/api": signal,
    },
  },
  build: { target: "es2022", sourcemap: true },
});
