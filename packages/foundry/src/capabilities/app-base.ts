import type { CapabilityDefinition } from "../capability.js";

/**
 * Always selected. Projects the spec into files every app has: the README
 * scaffold profile block and `packages/config/src/integrations.ts` (the
 * integration and SaaS-layer flags the code reads at runtime). At create it
 * also strips the template repo's own tooling (`scaffolder-tooling`) and,
 * last, drops pnpm patches no remaining package installs
 * (`unused-patches`).
 */
export const appBase: CapabilityDefinition = {
  id: "app.base",
  version: 1,
  description:
    "Spec projections every app carries: the README scaffold profile and the integrations config module.",
  regions: [
    { kind: "marker", file: "README.md", id: "app.base.readme-profile" },
  ],
  transforms: [
    "readme-profile",
    "integrations-config",
    "scaffolder-tooling",
    "unused-patches",
  ],
  transformInputs: ["README.md", "packages/config/src/integrations.ts"],
};
