import type { TransformDefinition, TransformTable } from "../transform.js";
import { bootstrapPlaybook } from "./bootstrap-playbook.js";
import { claudeBootstrapBlock } from "./claude-bootstrap-block.js";
import { expoErrorBoundary } from "./expo-error-boundary.js";
import { expoProviders } from "./expo-providers.js";
import { forgegraphConfig } from "./forgegraph-config.js";
import { integrationsConfig } from "./integrations-config.js";
import { mobileAppShell } from "./mobile-app-shell.js";
import { operatorMcpEntry } from "./operator-mcp-entry.js";
import { readmeProfile } from "./readme-profile.js";
import { scaffolderTooling } from "./scaffolder-tooling.js";
import { storageWebBindings } from "./storage-web-bindings.js";
import { unusedPatches } from "./unused-patches.js";
import { webAppShell } from "./web-app-shell.js";

/** Every transform the registry's capabilities name, sorted by name. */
export const TRANSFORMS: readonly TransformDefinition[] = [
  bootstrapPlaybook,
  claudeBootstrapBlock,
  expoErrorBoundary,
  expoProviders,
  forgegraphConfig,
  integrationsConfig,
  mobileAppShell,
  operatorMcpEntry,
  readmeProfile,
  scaffolderTooling,
  storageWebBindings,
  unusedPatches,
  webAppShell,
];

/** The engine's transform table; its keys equal `KNOWN_TRANSFORMS`. */
export const transformTable: TransformTable = new Map(
  TRANSFORMS.map((transform) => [transform.name, transform]),
);

export { stripExpoErrorBoundary } from "./expo-error-boundary.js";
export { settleExpoProviderImports } from "./expo-providers.js";
export { renderForgeGraphConfig } from "./forgegraph-config.js";
export { renderIntegrationsConfig } from "./integrations-config.js";
export { applyReadmeProfile } from "./readme-profile.js";
export {
  removeWorkflowSteps,
  SCAFFOLDER_ONLY_PATHS,
  SCAFFOLDER_RELEASE_STEPS,
} from "./scaffolder-tooling.js";
export { integrationFlags, legacyOptions } from "./shared.js";
export { pruneUnusedPatches } from "./unused-patches.js";
