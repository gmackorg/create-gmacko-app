import type { CapabilityDefinition } from "../capability.js";

/** `scripts/provision.sh` (`--no-provision` drops it). */
export const provisionScript: CapabilityDefinition = {
  id: "provision-script",
  version: 1,
  description: "The cloud provisioning helper script.",
  when: { path: "provisionScript", equals: true },
  files: ["scripts/provision.sh"],
};
