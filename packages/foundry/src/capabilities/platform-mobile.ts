import type { CapabilityDefinition } from "../capability.js";
import { MOBILE } from "./selectors.js";

/**
 * apps/expo, owned path by path (see platform.web) so analytics.native,
 * pairing.native and monitoring.native can own
 * their files and regions inside it.
 *
 * Host files: apps/expo/package.json, apps/expo/app.config.ts,
 * apps/expo/src/app/index.tsx, apps/expo/src/providers.tsx,
 * apps/expo/src/components/error-boundary.tsx (`mobile-app-shell` removes and
 * restores them). The bundle id, display name, slug, scheme and Preflight
 * OTA slug are naming: the engine's renderer writes them (apply/render.ts).
 */
export const platformMobile: CapabilityDefinition = {
  id: "platform.mobile",
  version: 1,
  description:
    "The Expo app (apps/expo) and its Preflight store-build workflow.",
  when: MOBILE,
  files: [
    "apps/expo/.expo-shared",
    "apps/expo/.maestro",
    "apps/expo/README.md",
    "apps/expo/assets",
    "apps/expo/docs",
    "apps/expo/fastlane",
    "apps/expo/index.ts",
    "apps/expo/metro.config.js",
    "apps/expo/nativewind-env.d.ts",
    "apps/expo/plugins",
    "apps/expo/postcss.config.mjs",
    "apps/expo/preflight",
    "apps/expo/scripts",
    "apps/expo/src/app/_layout.tsx",
    "apps/expo/src/app/post",
    "apps/expo/src/app/settings.tsx",
    "apps/expo/src/components/analytics-tracker.tsx",
    "apps/expo/src/components/locale-switcher.tsx",
    "apps/expo/src/config",
    "apps/expo/src/lib/dataflare-native.ts",
    "apps/expo/src/styles.css",
    "apps/expo/src/utils/__tests__",
    "apps/expo/src/utils/api-headers.ts",
    "apps/expo/src/utils/api.ts",
    "apps/expo/src/utils/auth.ts",
    "apps/expo/src/utils/base-url.ts",
    "apps/expo/src/utils/i18n.ts",
    "apps/expo/src/utils/session-store.ts",
    "apps/expo/tsconfig.json",
    "apps/expo/turbo.json",
    "apps/expo/vitest.config.ts",
    ".forgejo/workflows/mobile-production.yml",
  ],
  transforms: ["mobile-app-shell"],
};
