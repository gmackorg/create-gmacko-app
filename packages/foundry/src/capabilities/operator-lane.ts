import type { CapabilityDefinition } from "../capability.js";

/**
 * The operator lane: CLI and stdio MCP wrappers over the app's HTTP API, the
 * root scripts that run them, and (with the AI pack) the `.mcp.json` entry,
 * which `operator-mcp-entry` writes because the template's `.mcp.json`
 * ships empty.
 */
export const operatorLane: CapabilityDefinition = {
  id: "operator-lane",
  version: 1,
  description:
    "Operator CLI (@gmacko/api-cli) and stdio MCP server (@gmacko/mcp-server) over the HTTP API.",
  when: { path: "operatorLane", equals: true },
  requires: [{ target: "operator-core" }],
  packages: ["packages/api-cli", "packages/mcp-server"],
  regions: [
    { kind: "json", file: "package.json", pointer: "/scripts/api:ops" },
    { kind: "json", file: "package.json", pointer: "/scripts/mcp:app" },
  ],
  transforms: ["operator-mcp-entry"],
  transformInputs: [".mcp.json"],
};
