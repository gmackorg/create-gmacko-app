import type { CapabilityDefinition } from "../capability.js";
import { ANY_ANALYTICS, MOBILE, workspaceDependency } from "./selectors.js";

/**
 * The Expo app's analytics facade. Without analytics `analytics.ts` becomes
 * a no-op with the same `analytics` surface and `analytics-core.ts` (with its
 * test) goes.
 */
export const analyticsNative: CapabilityDefinition = {
  id: "analytics.native",
  version: 1,
  description: "apps/expo's analytics facade over @gmacko/analytics.",
  when: { allOf: [MOBILE, ANY_ANALYTICS] },
  requires: [{ target: "analytics" }, { target: "platform.mobile" }],
  files: [
    "apps/expo/src/lib/analytics.ts",
    "apps/expo/src/lib/analytics-core.ts",
    "apps/expo/src/lib/analytics-core.test.ts",
  ],
  regions: [
    {
      kind: "json",
      file: "apps/expo/package.json",
      pointer: workspaceDependency("analytics"),
    },
  ],
  absent: {
    retainUnlessPruned: true,
    stubs: [
      { path: "apps/expo/src/lib/analytics.ts", stub: "analytics.native.lib" },
    ],
  },
};
