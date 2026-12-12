import type { CapabilityDefinition } from "../capability.js";

/** Dataflare in the Expo app. */
export const analyticsDataflareNative: CapabilityDefinition = {
  id: "analytics.dataflare-native",
  version: 1,
  description: "Dataflare analytics in the Expo app.",
  when: { path: "analytics.native", contains: "dataflare" },
  requires: [{ target: "analytics.native" }],
  secrets: ["EXPO_PUBLIC_DATAFLARE_PROJECT"],
  absent: { retainUnlessPruned: true },
};
