export {
  type ApplyMode,
  type ApplyOptions,
  type ApplyResult,
  applyPlan,
  LOCK_FILE,
  type PlanSnapshotOptions,
  regionFromId,
  restampable,
  serializeLock,
  snapshotForPlan,
} from "./engine.js";
export {
  ApplyError,
  ApplyLockedError,
  DirtyTreeError,
  InstallError,
  MixedTemplateError,
  RegionConflictError,
  RegionNotFoundError,
  type RegionProblem,
  TemplateFetchError,
} from "./errors.js";
export { defaultExec, type Exec, type ExecOptions } from "./exec.js";
export {
  type FetchedTemplate,
  type FetchTemplateOptions,
  fetchTemplate,
  gitRefOf,
  shouldCopyTemplatePath,
  TEMPLATE_SKIPPED_DIRS,
  type TemplateSource,
  templateDigest,
} from "./fetch.js";
export {
  APPLY_LOCK_FILE,
  acquireApplyLock,
  assertCleanTree,
} from "./gates.js";
export {
  decodePointer,
  dropEmptyDependencyMap,
  hashJsonValue,
  type JsonHit,
  type JsonLocation,
  type JsonSelect,
  readJsonRegion,
  removeJsonRegion,
  setJsonRegion,
} from "./json.js";
export {
  findMarker,
  hashMarkerBody,
  type MarkerSpan,
  markerStyles,
  readMarkerBody,
  replaceMarkerBody,
} from "./markers.js";
export {
  assertRegionFillable,
  clearRegion,
  jsonLocation,
  type RegionContent,
  regionHash,
  templateRegion,
  writeRegion,
} from "./regions.js";
export {
  DEV_HOST_FILES,
  isNamedPath,
  isRenderedPath,
  localDevName,
  namesFromSpec,
  type RenderNames,
  renderFile,
  renderText,
  TEMPLATE_DEV_NAME,
  TEMPLATE_ROOT_NAME,
  TEMPLATE_SCOPE,
  TEMPLATE_WORKER_NAME,
  TEXT_EXTENSIONS,
  workerNameFor,
} from "./render.js";
export { type SnapshotOptions, snapshotTree } from "./snapshot.js";
export { appFs } from "./tree.js";
