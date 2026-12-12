import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    globals: true,
    globalSetup: ["src/__tests__/global-setup.ts"],
    include: ["src/__tests__/**/*.test.ts"],
    exclude: ["**/node_modules/**", "**/dist/**"],
    testTimeout: 30000,
    hookTimeout: 30000,
    // E2E tests have their own longer timeouts
    typecheck: {
      enabled: true,
    },
  },
});
