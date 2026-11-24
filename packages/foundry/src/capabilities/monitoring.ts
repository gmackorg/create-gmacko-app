import type { CapabilityDefinition } from "../capability.js";
import { MONITORING } from "./selectors.js";

/**
 * `@gmacko/monitoring` (Sentry + Preflight crash reporting). Kept whenever
 * apps/web exists, Sentry or not: the web app imports it and the package is
 * inert with `integrations.sentry` off.
 */
export const monitoring: CapabilityDefinition = {
  id: "monitoring",
  version: 1,
  description:
    "The @gmacko/monitoring package (Sentry and Preflight reporting), kept whenever Sentry is on or the web app exists.",
  when: MONITORING,
  packages: ["packages/monitoring"],
  absent: { retainUnlessPruned: true },
};
