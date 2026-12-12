import type { CapabilityDefinition } from "../capability.js";
import { ANY_ANALYTICS, WEB, workspaceDependency } from "./selectors.js";

/**
 * The web app's two importers of `@gmacko/analytics`. Without analytics they
 * become a pass-through provider and a no-op module with the same exports,
 * so call sites (and the server code importing `ServerEvent`) still compile.
 */
export const analyticsWeb: CapabilityDefinition = {
  id: "analytics.web",
  version: 1,
  description:
    "apps/web's analytics facade and browser providers over @gmacko/analytics.",
  when: { allOf: [WEB, ANY_ANALYTICS] },
  requires: [{ target: "analytics" }, { target: "platform.web" }],
  files: ["apps/web/src/lib/analytics.ts", "apps/web/src/providers.tsx"],
  regions: [
    {
      kind: "json",
      file: "apps/web/package.json",
      pointer: workspaceDependency("analytics"),
    },
  ],
  absent: {
    retainUnlessPruned: true,
    stubs: [
      { path: "apps/web/src/lib/analytics.ts", stub: "analytics.web.lib" },
      { path: "apps/web/src/providers.tsx", stub: "analytics.web.providers" },
    ],
  },
};
