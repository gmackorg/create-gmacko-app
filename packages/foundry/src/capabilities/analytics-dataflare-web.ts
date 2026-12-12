import type { CapabilityDefinition } from "../capability.js";

/**
 * Dataflare (observe.gmac.io) in the browser and the Worker. Cookieless;
 * captures nothing until its env is set.
 */
export const analyticsDataflareWeb: CapabilityDefinition = {
  id: "analytics.dataflare-web",
  version: 1,
  description: "Dataflare analytics in the web app and its Worker.",
  when: { path: "analytics.web", contains: "dataflare" },
  requires: [{ target: "analytics.web" }],
  secrets: [
    "DATAFLARE_HOST",
    "DATAFLARE_PROJECT",
    "VITE_DATAFLARE_HOST",
    "VITE_DATAFLARE_PROJECT",
  ],
  absent: { retainUnlessPruned: true },
};
