import { defineConfig } from "vitest/config";

/**
 * Node suite: the vendored Preflight client, the registration body and the
 * Expo-facing registration flow (expo-* and react-native are mocked).
 */
export default defineConfig({
  test: {
    include: ["src/**/*.test.ts"],
    exclude: ["**/node_modules/**", "**/dist/**"],
  },
});
