import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    testTimeout: 20_000,
    hookTimeout: 90_000,
    // The integration file runs real `wrangler dev` servers: one file at a time.
    fileParallelism: false,
  },
});
