import type { CapabilityDefinition } from "../capability.js";

/** Cloudflare R2 object storage: `@gmacko/storage`. */
export const storage: CapabilityDefinition = {
  id: "storage",
  version: 1,
  description: "Cloudflare R2 file storage (the @gmacko/storage package).",
  when: { path: "integrations.storage.provider", equals: "r2" },
  packages: ["packages/storage"],
  absent: { retainUnlessPruned: true },
};
