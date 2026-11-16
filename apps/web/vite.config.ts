import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// In development the Rust signaling server runs separately (`pnpm dev:server`, port 8787);
// Vite proxies the WebSocket and config endpoint to it so the page stays same-origin.
const signal = process.env.PCDROP_SIGNAL_URL ?? "http://127.0.0.1:8787";

export default defineConfig({
  plugins: [react()],
  server: {
    host: true,
    proxy: {
      "/ws": { target: signal, ws: true },
      "/api": signal,
    },
  },
  build: { target: "es2022", sourcemap: true },
});
