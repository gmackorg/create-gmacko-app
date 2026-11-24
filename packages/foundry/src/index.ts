/**
 * @gmacko/foundry: the desired-state core of create-gmacko-app.
 *
 * Private workspace package, bundled into the published CLI (tsup
 * `noExternal`); it is never published and never copied into generated apps.
 */
export * from "./apply/index.js";

export {
  CAPABILITIES,
  KNOWN_TRANSFORMS,
  registrySource,
  STUBS,
} from "./capabilities/index.js";
export {
  type Capability,
  type CapabilityDefinition,
  evaluateSelector,
  type JsonRegion,
  type MarkerRegion,
  type Region,
  regionId,
  regionIdFile,
  type Selector,
  type SelectorScalar,
} from "./capability.js";
export {
  compareStrings,
  FoundryError,
  type FoundryErrorKind,
  type FoundryIssue,
  LockValidationError,
  PathEscapeError,
  RegistryValidationError,
  ResolveError,
  SpecValidationError,
} from "./errors.js";
export { canonicalJson, digest, type JsonValue, sha256 } from "./hash.js";
export {
  FOUNDRY_LOCK_VERSION,
  type Lock,
  type LockedCapability,
  parseLock,
} from "./lock.js";
export { assertInside, repoPathProblem } from "./paths.js";
export {
  APP_SCOPE,
  type CapabilityDecision,
  type DriftEntry,
  type DriftReport,
  type OpKind,
  PHASES,
  type Phase,
  type Plan,
  type PlanOp,
  reconcile,
  type SkipReason,
  type TreeSnapshot,
} from "./reconcile.js";
export {
  CapabilityRegistry,
  type RegistrySource,
  validateRegistry,
} from "./registry.js";
export {
  type DesiredCapability,
  type DesiredRegion,
  type DesiredRequirement,
  type DesiredState,
  resolve,
} from "./resolve.js";
export {
  ANALYTICS_PROVIDERS,
  type AnalyticsProvider,
  type AppSpec,
  FOUNDRY_SPEC_VERSION,
  parseSpec,
  SPEC_SELECTOR_PATHS,
  type SpecSelectorPath,
} from "./spec.js";
export type {
  TransformContext,
  TransformDefinition,
  TransformFs,
  TransformMode,
  TransformPhase,
  TransformTable,
} from "./transform.js";
export {
  applyReadmeProfile,
  integrationFlags,
  legacyOptions,
  pruneUnusedPatches,
  removeWorkflowSteps,
  renderForgeGraphConfig,
  renderIntegrationsConfig,
  SCAFFOLDER_ONLY_PATHS,
  SCAFFOLDER_RELEASE_STEPS,
  settleExpoProviderImports,
  stripExpoErrorBoundary,
  TRANSFORMS,
  transformTable,
} from "./transforms/index.js";
