import type { CapabilityDefinition } from "../capability.js";
import { WEB } from "./selectors.js";

/**
 * `@gmacko/operator-core`: the tool set the web app's remote `/mcp` endpoint
 * serves (apps/web depends on it) and the operator lane wraps. Kept whenever
 * either exists.
 */
export const operatorCore: CapabilityDefinition = {
  id: "operator-core",
  version: 1,
  description:
    "The operator tool set (@gmacko/operator-core) behind the web app's /mcp endpoint and the operator lane.",
  when: { anyOf: [WEB, { path: "operatorLane", equals: true }] },
  packages: ["packages/operator-core"],
};
