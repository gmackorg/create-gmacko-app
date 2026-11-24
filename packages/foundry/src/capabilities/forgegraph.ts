import type { CapabilityDefinition } from "../capability.js";

/** The root ForgeGraph scripts (`forge:api` is the Forge product API, not ForgeGraph). */
const FORGE_SCRIPTS = [
  "forge:init",
  "forge:doctor",
  "forge:status",
  "forge:diff",
  "forge:apply",
  "forge:pull",
  "forge:stages",
  "forge:deploy:staging",
  "forge:deploy:production",
] as const;

/**
 * ForgeGraph delivery (opt-in): the `.forgegraph.yaml` repo contract,
 * generated from the spec by `forgegraph-config`, the `forge:*` scripts and
 * the README lines about them.
 */
export const forgegraph: CapabilityDefinition = {
  id: "forgegraph",
  version: 1,
  description:
    "ForgeGraph delivery: the .forgegraph.yaml repo contract and the forge:* root scripts.",
  when: { path: "forgegraph.enabled", equals: true },
  files: [".forgegraph.yaml"],
  regions: [
    ...FORGE_SCRIPTS.map((script) => ({
      kind: "json" as const,
      file: "package.json",
      pointer: `/scripts/${script}`,
    })),
    // The README lines that point at .forgegraph.yaml and the forge:* scripts.
    ...["readme-scaffold", "readme-sync", "readme-deploy"].map((id) => ({
      kind: "marker" as const,
      file: "README.md",
      id: `forgegraph.${id}`,
    })),
  ],
  transforms: ["forgegraph-config"],
};
