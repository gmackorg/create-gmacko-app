import type { CapabilityDefinition } from "../capability.js";

/** Sentry error reporting: turns `integrations.sentry` on. */
export const sentry: CapabilityDefinition = {
  id: "sentry",
  version: 1,
  description: "Sentry error reporting for the Worker, the browser and Expo.",
  when: { path: "integrations.sentry", equals: true },
  requires: [{ target: "monitoring" }],
  secrets: ["EXPO_PUBLIC_SENTRY_DSN", "SENTRY_DSN", "VITE_SENTRY_DSN"],
  absent: { retainUnlessPruned: true },
};
