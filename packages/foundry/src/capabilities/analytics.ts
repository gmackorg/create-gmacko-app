import type { CapabilityDefinition } from "../capability.js";
import { ANY_ANALYTICS } from "./selectors.js";

/**
 * `@gmacko/analytics` carries the Dataflare sinks, flags and the facade the
 * apps call, so it stays while Dataflare is on, on either platform.
 */
export const analytics: CapabilityDefinition = {
  id: "analytics",
  version: 1,
  description:
    "The @gmacko/analytics package (Dataflare events and flags behind one facade).",
  when: ANY_ANALYTICS,
  packages: ["packages/analytics"],
  absent: { retainUnlessPruned: true },
};
