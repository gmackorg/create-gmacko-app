import type { CapabilityDefinition } from "../capability.js";

/** Push notifications: `@gmacko/notifications`. */
export const notifications: CapabilityDefinition = {
  id: "notifications",
  version: 1,
  description: "Push notifications (the @gmacko/notifications package).",
  when: { path: "integrations.notifications", equals: true },
  packages: ["packages/notifications"],
  absent: { retainUnlessPruned: true },
};
