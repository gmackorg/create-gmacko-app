import type { CapabilityDefinition } from "../capability.js";

/**
 * Redis + BullMQ: `@gmacko/realtime`. Node-only; the web app on Workers
 * cannot use it (the CLI warns), so it is kept for a Node service.
 */
export const realtime: CapabilityDefinition = {
  id: "realtime",
  version: 1,
  description:
    "Realtime pub/sub and jobs over Redis + BullMQ (the @gmacko/realtime package, Node services only).",
  when: { path: "integrations.realtime.provider", equals: "redis" },
  packages: ["packages/realtime"],
  secrets: ["REDIS_URL"],
  absent: { retainUnlessPruned: true },
};
