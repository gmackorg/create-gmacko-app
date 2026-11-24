import type { CapabilityDefinition } from "../capability.js";

/** RevenueCat in-app purchases: `@gmacko/purchases`. */
export const revenuecat: CapabilityDefinition = {
  id: "revenuecat",
  version: 1,
  description: "RevenueCat in-app purchases (the @gmacko/purchases package).",
  when: { path: "integrations.revenuecat", equals: true },
  packages: ["packages/purchases"],
  absent: { retainUnlessPruned: true },
};
