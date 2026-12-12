import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["src/**/*.test.ts"],
    exclude: ["**/node_modules/**", "**/dist/**"],
    // These tests build and diff whole template trees on disk; on a loaded CI
    // host one took 6.6s against vitest's 5s default (main run 994).
    testTimeout: 30_000,
  },
});
