import fs from "node:fs";
import path from "node:path";
import { type Region, regionId } from "../capability.js";
import { compareStrings, PathEscapeError } from "../errors.js";
import { sha256 } from "../hash.js";
import { type Lock, type LockedCapability, parseLock } from "../lock.js";
import { isSameOrBelow } from "../paths.js";
import {
  APP_SCOPE,
  type CapabilityDecision,
  type Plan,
  reconcile,
  type TreeSnapshot,
} from "../reconcile.js";
import type { CapabilityRegistry } from "../registry.js";
import type { DesiredState } from "../resolve.js";
import type { AppSpec } from "../spec.js";
import type {
  TransformContext,
  TransformDefinition,
  TransformMode,
  TransformPhase,
  TransformTable,
} from "../transform.js";
import {
  ApplyError,
  DirtyTreeError,
  InstallError,
  MixedTemplateError,
  RegionNotFoundError,
  TemplateFetchError,
} from "./errors.js";
import { defaultExec, type Exec, outputTail } from "./exec.js";
import {
  type FetchedTemplate,
  fetchTemplate,
  type TemplateSource,
} from "./fetch.js";
import { hashFile, safePath } from "./fs.js";
import { acquireApplyLock, assertCleanTree } from "./gates.js";
import { findMarker } from "./markers.js";
import {
  assertRegionFillable,
  clearRegion,
  regionHash,
  templateRegion,
  writeRegion,
} from "./regions.js";
import {
  isNamedPath,
  namesFromSpec,
  type RenderNames,
  renderFile,
  renderText,
} from "./render.js";
import { snapshotTree } from "./snapshot.js";
import { AppTree, TemplateTree, WriteRecorder } from "./tree.js";

/** The lock file, relative to the app root. */
export const LOCK_FILE = "app.lock.json";

/** The CLI verb being applied. */
export type ApplyMode = "create" | "add" | "upgrade" | "remove";

export interface ApplyOptions {
  /** Absolute app root. `create` needs it missing or empty. */
  readonly root: string;
  readonly mode: ApplyMode;
  readonly spec: AppSpec;
  readonly desired: DesiredState;
  /** `reconcile(desired, lock, snapshotTree(root, …))`. */
  readonly plan: Plan;
  /** The app's lock; `null` only for `create`. */
  readonly lock: Lock | null;
  readonly registry: CapabilityRegistry;
  readonly transforms: TransformTable;
  /** Stub contents by stub id (the registry source's `stubs`). */
  readonly stubs: Readonly<Record<string, string>>;
  readonly source: TemplateSource;
  /** The executing template ref, recorded for added/upgraded capabilities. */
  readonly templateRef: string;
  /** The CLI version recorded in the lock. */
  readonly cliVersion: string;
  /** Run `pnpm install`; `false` records `install: "pending"`. */
  readonly install: boolean;
  /**
   * `create` only: remove the unselected capabilities marked
   * `absent.retainUnlessPruned` (optional integrations). `false` leaves
   * them as the template has them; they are not recorded in the lock.
   * Default `true`.
   */
  readonly prune?: boolean;
  /**
   * Runs once every file is written, before install (`create` initialises
   * the repository here, so install-time hooks find it).
   */
  readonly beforeInstall?: () => void;
  /** Apply on a dirty working tree. */
  readonly force?: boolean;
  readonly exec?: Exec;
  readonly log?: (message: string) => void;
  /** Parent directory for the template checkout. */
  readonly tmpRoot?: string;
}

export interface ApplyResult {
  /** The lock now on disk (unchanged when the plan changed nothing). */
  readonly lock: Lock;
  /** Paths created or changed, sorted. */
  readonly written: readonly string[];
  /** Paths deleted, sorted. */
  readonly removed: readonly string[];
  /** Capabilities the plan skipped, with reasons. */
  readonly skipped: readonly CapabilityDecision[];
}

/**
 * `retain`: an unselected optional integration a non-pruning create leaves
 * in place; recorded in the lock (`retained`), never written or
 * transformed. `sync`: an always-selected capability (a spec projection,
 * like app.base) whose transforms re-run on an update so the files it
 * derives from the spec follow it; it is re-recorded, not re-copied.
 */
type WorkOp = "create" | "add" | "upgrade" | "remove" | "retain" | "sync";

/** One capability's part of the apply. */
interface Work {
  readonly id: string;
  readonly op: WorkOp;
  readonly version: number;
  readonly transformMode: TransformMode;
  readonly packages: readonly string[];
  readonly files: readonly string[];
  /** Regions to fill (create/add/upgrade) or to clear (remove). */
  readonly regions: readonly Region[];
  /** Upgrade: regions in the lock the new version no longer owns. */
  readonly dropRegions: readonly Region[];
  /** Region ids the lock records (they must be present to clear). */
  readonly lockedRegions: ReadonlySet<string>;
  readonly lockedFiles: readonly string[];
  readonly stubs: readonly { readonly path: string; readonly text: string }[];
  readonly transforms: readonly TransformDefinition[];
  readonly transformInputs: readonly string[];
}

const PHASES_WRITING: readonly TransformPhase[] = [
  "structure",
  "content",
  "renames",
];

const sortedUnique = (values: Iterable<string>) =>
  [...new Set(values)].sort(compareStrings);

/** Rebuilds a region from its lock id (for regions the registry dropped). */
export function regionFromId(id: string): Region | null {
  const match = /^(json|marker):([^#]+)#(.+)$/.exec(id);
  if (match === null) return null;
  const [, kind, file = "", rest = ""] = match;
  if (kind === "marker") return { kind: "marker", file, id: rest };
  const bar = rest.lastIndexOf("|");
  const tail = bar === -1 ? "" : rest.slice(bar + 1);
  const eq = tail.indexOf("=");
  if (bar > 0 && eq > 0) {
    return {
      kind: "json",
      file,
      pointer: rest.slice(0, bar),
      select: {
        key: tail.slice(0, eq),
        value: decodeURIComponent(tail.slice(eq + 1)),
      },
    };
  }
  return { kind: "json", file, pointer: rest };
}

function preWriteError(message: string): ApplyError {
  return new ApplyError(message, [], "nothing was written");
}

/**
 * Applies a reconcile plan to an app. Phases, in order: fetch → structure
 * → content → renames (create only) → install → lock; within a phase, the
 * engine's own work for every capability by id, then their transforms by
 * capability id, then paths. Every check runs before the first write;
 * the lock is written last, so any failure leaves `app.lock.json` as it
 * was. `add`/`upgrade`/`remove` refuse a dirty git tree (unless `force`)
 * and hold `.foundry/apply.lock` for their whole run.
 */
export function applyPlan(options: ApplyOptions): ApplyResult {
  const log = options.log ?? (() => {});
  const exec = options.exec ?? defaultExec;
  const root = path.resolve(options.root);
  const create = options.mode === "create";

  if (
    create !== (options.lock === null) ||
    create !== (options.plan.mode === "create")
  ) {
    throw preWriteError(
      create
        ? "create needs an app without a lock and a create plan"
        : `${options.mode} needs the app's lock and an update plan`,
    );
  }
  if (create) assertEmptyTarget(root);

  const names = namesFromSpec(options.spec);
  let release: (() => void) | null = null;
  try {
    if (!create) {
      release = acquireApplyLock(root);
      assertCleanTree(root, exec, options.force === true, log);
      assertVerbMatchesPlan(options.mode, options.plan);
      if (options.mode === "add" && options.lock !== null) {
        assertSingleTemplate(options.lock, options.templateRef);
      }
      assertPlanCurrent(options, root);
    }
    const held = heldCapabilities(options);
    const works = planWork(options, held, retainedIds(options));
    const fetchPaths = create ? undefined : neededPaths(works);
    const fetched: FetchedTemplate | null =
      fetchPaths === undefined || fetchPaths.length > 0
        ? fetchTemplate({
            source: options.source,
            ref: options.templateRef,
            paths: fetchPaths,
            tmpRoot: options.tmpRoot,
            exec,
            log,
          })
        : null;
    try {
      const template = new TemplateTree(fetched?.dir ?? null);
      validate(options, root, works, template, names);
      return execute(options, root, works, template, names, exec, log, held);
    } finally {
      fetched?.dispose();
    }
  } finally {
    release?.();
  }
}

function assertEmptyTarget(root: string): void {
  if (!fs.existsSync(root)) return;
  if (!fs.statSync(root).isDirectory()) {
    throw new DirtyTreeError(`${root} exists and is not a directory`, []);
  }
  const entries = fs.readdirSync(root).sort(compareStrings);
  if (entries.length > 0) {
    throw new DirtyTreeError(
      `create needs an empty target; ${root} is not empty`,
      entries.slice(0, 10),
    );
  }
}

/**
 * A verb never does another verb's work: `add` performs no upgrades and
 * `remove` adds and upgrades nothing. `upgrade` may carry the adds and
 * removes a changed spec implies.
 */
function assertVerbMatchesPlan(mode: ApplyMode, plan: Plan): void {
  const refused: readonly string[] =
    mode === "add" ? ["upgrade"] : mode === "remove" ? ["add", "upgrade"] : [];
  const extra = plan.decisions.filter((d) => refused.includes(d.op));
  if (extra.length > 0) {
    throw preWriteError(
      `${mode} would also ${extra.map((d) => `${d.op} ${d.capability}`).join(", ")}; run upgrade for that`,
    );
  }
}

/** Approved rule OV-E2: no `add` into an app on mixed template refs. */
function assertSingleTemplate(lock: Lock, templateRef: string): void {
  const laggards = Object.entries(lock.capabilities)
    .filter(([, record]) => record.templateRef !== templateRef)
    .map(([id, record]) => `${id}@${record.templateRef}`)
    .sort(compareStrings);
  if (laggards.length > 0) throw new MixedTemplateError(templateRef, laggards);
}

function lockRegions(lock: Lock | null): Region[] {
  return Object.values(lock?.capabilities ?? {}).flatMap((record) =>
    Object.keys(record.regions).flatMap((id) => {
      const region = regionFromId(id);
      return region === null ? [] : [region];
    }),
  );
}

/**
 * The plan must still describe the tree: reconcile again against a fresh
 * snapshot and refuse when any decision differs (an edit since planning
 * could otherwise turn a skip into an overwrite).
 */
function assertPlanCurrent(options: ApplyOptions, root: string): void {
  const fresh = reconcile(
    options.desired,
    options.lock,
    snapshotForPlan({
      root,
      spec: options.spec,
      registry: options.registry,
      stubs: options.stubs,
      lock: options.lock,
    }),
  );
  if (
    JSON.stringify(fresh.decisions) !== JSON.stringify(options.plan.decisions)
  ) {
    throw preWriteError(
      "the plan is stale: the app changed since it was planned; plan again",
    );
  }
}

export interface PlanSnapshotOptions {
  readonly root: string;
  readonly spec: AppSpec;
  readonly registry: CapabilityRegistry;
  readonly stubs: Readonly<Record<string, string>>;
  readonly lock: Lock | null;
}

/**
 * The snapshot to reconcile an existing app against: every file, plus every
 * region the registry or the lock names, in the app's names. A file that is
 * exactly the rendered stub of a capability the lock does not hold is left
 * out, so adding that capability does not see its own stub as an unowned
 * collision; an edited stub stays in and blocks the add.
 */
export function snapshotForPlan(options: PlanSnapshotOptions): TreeSnapshot {
  const names = namesFromSpec(options.spec);
  const regions = [
    ...options.registry.capabilities.flatMap((c) => c.regions),
    ...lockRegions(options.lock),
  ];
  const snapshot = snapshotTree(options.root, { regions, names });
  const files = { ...snapshot.files };
  for (const capability of options.registry.capabilities) {
    if (options.lock?.capabilities[capability.id] !== undefined) continue;
    for (const entry of capability.absent.stubs) {
      const text = options.stubs[entry.stub];
      if (text === undefined) continue;
      if (files[entry.path] === sha256(renderFile(entry.path, text, names))) {
        delete files[entry.path];
      }
    }
  }
  return { files, regions: snapshot.regions };
}

function resolveTransforms(
  table: TransformTable,
  id: string,
  names: readonly string[],
): TransformDefinition[] {
  return [...names].sort(compareStrings).map((name) => {
    const definition = table.get(name);
    if (definition === undefined) {
      throw preWriteError(
        `capability ${id} needs transform "${name}", which is not registered`,
      );
    }
    return definition;
  });
}

/**
 * What the app holds once the apply is done: the desired capabilities and
 * their `provides` tokens, plus the retained ones (see `retainedIds`).
 */
function heldCapabilities(options: ApplyOptions): ReadonlySet<string> {
  const ids = new Set([
    ...options.desired.capabilities.map((c) => c.id),
    ...retainedIds(options),
  ]);
  const held = new Set<string>(ids);
  for (const capability of options.registry.capabilities) {
    if (!ids.has(capability.id)) continue;
    for (const token of capability.provides) held.add(token);
  }
  return held;
}

/**
 * Unselected capabilities that stay in the app:
 * - at a create that does not prune, every `retainUnlessPruned` one whose
 *   requirements all stay too (stripe.web goes with apps/web);
 * - on an update, those the lock records as `retained`.
 */
function retainedIds(options: ApplyOptions): ReadonlySet<string> {
  const desired = new Set(options.desired.capabilities.map((c) => c.id));
  if (options.mode !== "create") {
    return new Set(
      Object.entries(options.lock?.capabilities ?? {})
        .filter(([id, record]) => record.retained === true && !desired.has(id))
        .map(([id]) => id),
    );
  }
  if (options.prune !== false) return new Set();
  const byId = new Map(options.registry.capabilities.map((c) => [c.id, c]));
  const retained = new Set(
    options.registry.capabilities
      .filter((c) => !desired.has(c.id) && c.absent.retainUnlessPruned)
      .map((c) => c.id),
  );
  const stays = (target: string) =>
    desired.has(target) ||
    retained.has(target) ||
    options.desired.capabilities.some((c) => c.provides.includes(target));
  let changed = true;
  while (changed) {
    changed = false;
    for (const id of retained) {
      if (byId.get(id)?.requires.some((r) => !stays(r.target))) {
        retained.delete(id);
        changed = true;
      }
    }
  }
  return retained;
}

/** A repo path's workspace directory: its first two segments (`apps/web`). */
const workspaceDir = (repoPath: string) =>
  repoPath.split("/").slice(0, 2).join("/");

/**
 * The stubs a removed capability leaves. A stub keeps its host compiling
 * (apps/web without @gmacko/analytics), so it is written only while the
 * host stays: a required capability that owns paths in the stub's
 * workspace directory (platform.web for an apps/web stub) and is gone
 * takes the stub with it.
 */
function resolveStubs(
  options: ApplyOptions,
  id: string,
  held: ReadonlySet<string>,
): { path: string; text: string }[] {
  const byId = new Map(options.registry.capabilities.map((c) => [c.id, c]));
  const capability = byId.get(id);
  const hostGone = (stubPath: string) =>
    (capability?.requires ?? []).some((requirement) => {
      if (held.has(requirement.target)) return false;
      const host = byId.get(requirement.target);
      return [...(host?.packages ?? []), ...(host?.files ?? [])].some(
        (owned) => workspaceDir(owned) === workspaceDir(stubPath),
      );
    });
  return [...(capability?.absent.stubs ?? [])]
    .filter((entry) => !hostGone(entry.path))
    .sort((a, b) => compareStrings(a.path, b.path))
    .map((entry) => {
      if (!Object.hasOwn(options.stubs, entry.stub)) {
        throw preWriteError(
          `capability ${id} names stub "${entry.stub}", which is not in the stub table`,
        );
      }
      return { path: entry.path, text: options.stubs[entry.stub] ?? "" };
    });
}

function dedupeRegions(regions: readonly Region[]): Region[] {
  const byId = new Map<string, Region>();
  for (const region of regions) byId.set(regionId(region), region);
  return [...byId.entries()]
    .sort(([a], [b]) => compareStrings(a, b))
    .map(([, region]) => region);
}

/** Turns plan decisions into per-capability work, sorted by capability id. */
function planWork(
  options: ApplyOptions,
  held: ReadonlySet<string>,
  retained: ReadonlySet<string>,
): Work[] {
  const { registry, desired, plan, transforms } = options;
  const desiredById = new Map(desired.capabilities.map((c) => [c.id, c]));
  const registryById = new Map(registry.capabilities.map((c) => [c.id, c]));
  const works: Work[] = [];

  if (options.mode === "create") {
    const blocked = plan.decisions.filter((d) => d.op !== "add");
    if (blocked.length > 0) {
      throw preWriteError(
        `create cannot leave capabilities out of the plan: ${blocked.map((d) => `${d.capability} (${d.op}${d.reason === undefined ? "" : `: ${d.reason}`})`).join(", ")}`,
      );
    }
    for (const capability of registry.capabilities) {
      const want = desiredById.get(capability.id);
      const keep = want === undefined && retained.has(capability.id);
      works.push({
        id: capability.id,
        op: keep ? "retain" : want === undefined ? "remove" : "create",
        version: capability.version,
        transformMode: want === undefined ? "remove" : "create",
        packages: sortedUnique(capability.packages),
        files: sortedUnique(capability.files),
        regions: dedupeRegions(capability.regions),
        dropRegions: [],
        lockedRegions: new Set(),
        lockedFiles: [],
        stubs:
          want === undefined && !keep
            ? resolveStubs(options, capability.id, held)
            : [],
        transforms: keep
          ? []
          : resolveTransforms(transforms, capability.id, capability.transforms),
        transformInputs: sortedUnique(capability.transformInputs),
      });
    }
    return works.sort((a, b) => compareStrings(a.id, b.id));
  }

  const lock = options.lock;
  for (const decision of plan.decisions) {
    const { capability: id, op } = decision;
    if (op !== "add" && op !== "upgrade" && op !== "remove") continue;
    const record = lock?.capabilities[id];
    const lockedRegionIds = new Set(Object.keys(record?.regions ?? {}));
    const lockedFiles = sortedUnique(Object.keys(record?.files ?? {}));
    if (op === "remove") {
      const capability = registryById.get(id);
      const fromLock = [...lockedRegionIds].flatMap((rid) => {
        const region = regionFromId(rid);
        return region === null ? [] : [region];
      });
      works.push({
        id,
        op,
        version: record?.version ?? 0,
        transformMode: "remove",
        packages: sortedUnique(capability?.packages ?? []),
        files: sortedUnique(capability?.files ?? []),
        regions: dedupeRegions([...(capability?.regions ?? []), ...fromLock]),
        dropRegions: [],
        lockedRegions: lockedRegionIds,
        lockedFiles,
        stubs: resolveStubs(options, id, held),
        transforms: resolveTransforms(
          transforms,
          id,
          capability?.transforms ?? [],
        ),
        transformInputs: sortedUnique(capability?.transformInputs ?? []),
      });
      continue;
    }
    const want = desiredById.get(id);
    if (want === undefined) {
      throw preWriteError(
        `plan ${op}s ${id}, which the desired state does not select`,
      );
    }
    const wantRegions = new Set(want.regions.map((r) => r.id));
    works.push({
      id,
      op,
      version: want.version,
      transformMode: op,
      packages: want.packages,
      files: want.files,
      regions: dedupeRegions(want.regions.map((r) => r.region)),
      dropRegions:
        op === "upgrade"
          ? dedupeRegions(
              [...lockedRegionIds]
                .filter((rid) => !wantRegions.has(rid))
                .flatMap((rid) => {
                  const region = regionFromId(rid);
                  return region === null ? [] : [region];
                }),
            )
          : [],
      lockedRegions: lockedRegionIds,
      lockedFiles: op === "upgrade" ? lockedFiles : [],
      stubs: op === "add" ? resolveStubs(options, id, held) : [],
      transforms: resolveTransforms(transforms, id, want.transforms),
      transformInputs: want.transformInputs,
    });
  }
  // Spec projections follow the spec on every update: always-selected
  // capabilities that are unchanged and intact re-run their transforms.
  const drifted = new Set(plan.drift.map((d) => d.capability));
  for (const decision of plan.decisions) {
    const capability = registryById.get(decision.capability);
    const want = desiredById.get(decision.capability);
    const record = lock?.capabilities[decision.capability];
    if (
      decision.op !== "noop" ||
      capability === undefined ||
      capability.when !== undefined ||
      want === undefined ||
      record === undefined ||
      record.ownership !== "verified" ||
      drifted.has(decision.capability) ||
      want.transforms.length === 0
    ) {
      continue;
    }
    works.push({
      id: decision.capability,
      op: "sync",
      version: want.version,
      transformMode: "upgrade",
      packages: want.packages,
      files: want.files,
      regions: dedupeRegions(want.regions.map((r) => r.region)),
      dropRegions: [],
      lockedRegions: new Set(Object.keys(record.regions)),
      lockedFiles: [],
      stubs: [],
      transforms: resolveTransforms(
        transforms,
        decision.capability,
        want.transforms,
      ),
      transformInputs: want.transformInputs,
    });
  }
  return works.sort((a, b) => compareStrings(a.id, b.id));
}

/** Template paths an update needs: what add/upgrade copies or reads. */
function neededPaths(works: readonly Work[]): string[] {
  return sortedUnique(
    works.flatMap((work) => [
      ...work.transformInputs,
      ...(work.op === "remove" || work.op === "sync" || work.op === "retain"
        ? []
        : [
            ...work.packages,
            ...work.files,
            ...work.regions.map((r) => r.file),
          ]),
    ]),
  );
}

/** Owned template files of a capability (package dirs expanded), sorted. */
function ownedTemplateFiles(work: Work, template: TemplateTree): string[] {
  return sortedUnique(
    [...work.packages, ...work.files].flatMap((owned) => template.list(owned)),
  );
}

function appRegionNames(
  create: boolean,
  names: RenderNames,
): RenderNames | null {
  return create ? null : names;
}

/** Every check that can fail, before the first write. */
function validate(
  options: ApplyOptions,
  root: string,
  works: readonly Work[],
  template: TemplateTree,
  names: RenderNames,
): void {
  const create = options.mode === "create";
  const ref = options.templateRef;
  const sourceLabel =
    options.source.kind === "local" ? options.source.dir : options.source.repo;
  // Paths: lexical confinement and no symlink escaping the root.
  safePath(root, LOCK_FILE);
  for (const work of works) {
    for (const p of [
      ...work.packages,
      ...work.files,
      ...work.lockedFiles,
      ...work.stubs.map((s) => s.path),
      ...work.regions.map((r) => r.file),
      ...work.dropRegions.map((r) => r.file),
    ]) {
      safePath(root, p);
    }
  }

  // At create the template is the app-to-be: confine its symlinks too.
  const templateRoot = template.dir;
  const checkTemplateSymlinks = (files: readonly string[]) => {
    if (templateRoot === null) return;
    for (const file of files) {
      if (!template.stat(file).isSymbolicLink()) continue;
      const target = path.resolve(
        path.dirname(path.join(templateRoot, ...file.split("/"))),
        template.readLink(file),
      );
      const relative = path.relative(templateRoot, target);
      if (relative.startsWith("..") || path.isAbsolute(relative)) {
        throw new PathEscapeError({
          path: file,
          rule: "symlink-escape",
          message: `template symlink points outside the app (${template.readLink(file)})`,
        });
      }
    }
  };
  if (create) checkTemplateSymlinks(template.list(""));

  const app = new AppTree(root, new WriteRecorder(root));
  const regionNames = appRegionNames(create, names);
  for (const work of works) {
    if (work.op === "sync") {
      // Nothing comes from the template; its regions must be in the app.
      for (const region of work.regions) {
        const text = app.exists(region.file) ? app.readText(region.file) : "";
        if (regionHash(text, region, regionNames) === null) {
          throw new RegionNotFoundError(
            region.file,
            regionId(region),
            "missing",
          );
        }
      }
      continue;
    }
    if (work.op !== "remove") {
      for (const owned of [...work.packages, ...work.files]) {
        if (!template.exists(owned)) {
          throw new TemplateFetchError(
            sourceLabel,
            ref,
            `template has no ${owned} (owned by ${work.id})`,
          );
        }
      }
      checkTemplateSymlinks(ownedTemplateFiles(work, template));
    }
    for (const region of work.regions) {
      const label = regionId(region);
      if (create) {
        if (!template.exists(region.file)) {
          throw new RegionNotFoundError(
            region.file,
            label,
            "missing",
            "file not in template",
          );
        }
        templateRegion(template.readText(region.file), region, null);
        continue;
      }
      if (work.op === "remove") {
        if (!app.exists(region.file)) {
          if (work.lockedRegions.has(label)) {
            throw new RegionNotFoundError(
              region.file,
              label,
              "missing",
              "file is gone",
            );
          }
          continue;
        }
        const text = app.readText(region.file);
        if (region.kind === "marker") findMarker(text, region.file, region.id);
        else if (
          work.lockedRegions.has(label) &&
          regionHash(text, region, regionNames) === null
        ) {
          throw new RegionNotFoundError(region.file, label, "missing");
        }
        continue;
      }
      if (!template.exists(region.file)) {
        throw new RegionNotFoundError(
          region.file,
          label,
          "missing",
          "file not in template",
        );
      }
      const content = templateRegion(
        template.readText(region.file),
        region,
        names,
      );
      if (!app.exists(region.file)) {
        throw new RegionNotFoundError(
          region.file,
          label,
          "missing",
          "file not in app",
        );
      }
      const text = app.readText(region.file);
      if (work.op === "add") {
        assertRegionFillable(text, region, regionNames, content);
      } else if (region.kind === "marker") {
        findMarker(text, region.file, region.id);
      } else if (
        work.lockedRegions.has(label) &&
        regionHash(text, region, regionNames) === null
      ) {
        throw new RegionNotFoundError(region.file, label, "missing");
      }
    }
    for (const region of work.dropRegions) {
      if (!app.exists(region.file)) {
        throw new RegionNotFoundError(
          region.file,
          regionId(region),
          "missing",
          "file is gone",
        );
      }
      const text = app.readText(region.file);
      if (regionHash(text, region, regionNames) === null) {
        throw new RegionNotFoundError(region.file, regionId(region), "missing");
      }
    }
  }
}

function execute(
  options: ApplyOptions,
  root: string,
  works: readonly Work[],
  template: TemplateTree,
  names: RenderNames,
  exec: Exec,
  log: (message: string) => void,
  held: ReadonlySet<string>,
): ApplyResult {
  const create = options.mode === "create";
  const recorder = new WriteRecorder(root);
  const app = new AppTree(root, recorder);
  // Names content is rendered with before it lands, and the names the
  // app's existing text is in. Create renders everything at the end.
  const incomingNames = create ? null : names;
  const regionNames = appRegionNames(create, names);
  const fail = (step: string, error: Error): ApplyError =>
    new ApplyError(
      `apply failed at ${step}: ${error.message}`,
      recorder.paths(),
      recorder.restoreHint(create),
      { cause: error },
    );

  let step = "structure";
  try {
    if (create) {
      fs.mkdirSync(root, { recursive: true });
      for (const file of template.list(""))
        copyFromTemplate(app, template, file, null);
    }
    for (const phase of PHASES_WRITING) {
      // Renames exist only at create: add/upgrade render incoming content
      // before it lands and never rewrite existing files.
      if (phase === "renames" && !create) continue;
      if (phase === "renames") {
        step = `renames/${APP_SCOPE}`;
        renameTree(app, names);
      }
      // The engine's own work for every capability first, then the
      // transforms: a transform that rewrites a file several capabilities
      // share (apps/expo/src/providers.tsx) sees every region settled, and
      // no region is looked for in a file a transform already regenerated.
      for (const work of works) {
        step = `${phase}/${work.id}`;
        if (phase === "structure")
          structure(work, app, template, incomingNames);
        if (phase === "content")
          content(work, app, template, incomingNames, regionNames);
      }
      for (const work of works) {
        const context: TransformContext = {
          spec: options.spec,
          mode: work.transformMode,
          capabilityId: work.id,
          holds: (id) => held.has(id),
          app,
          template,
          render: create ? (text) => text : (text) => renderText(text, names),
        };
        for (const transform of work.transforms) {
          if (transform.phase !== phase) continue;
          step = `${phase}/${work.id}/${transform.name}`;
          transform.run(context);
          // Regions are filled in the content phase; an add has none of
          // its own before then.
          if (create || phase !== "structure") {
            assertRegionsIntact(
              works,
              app,
              create && phase !== "renames" ? null : names,
              transform.name,
            );
          }
        }
      }
    }
  } catch (error) {
    if (error instanceof Error) throw fail(step, error);
    throw error;
  }

  if (options.beforeInstall !== undefined) {
    step = "before-install";
    try {
      options.beforeInstall();
    } catch (error) {
      if (error instanceof Error) throw fail(step, error);
      throw error;
    }
  }

  // Install. `--no-frozen-lockfile`: the apply changed package.json files
  // without regenerating the lockfile, and pnpm implies a frozen lockfile
  // under CI. The offline frozen run then proves the lockfile agrees.
  const installOp = options.plan.ops.some((op) => op.phase === "install");
  let install: Lock["install"] = options.lock?.install ?? "pending";
  if (installOp) {
    if (options.install) {
      for (const args of [
        ["install", "--no-frozen-lockfile"],
        ["install", "--frozen-lockfile", "--offline"],
      ]) {
        const command = `pnpm ${args.join(" ")}`;
        log(command);
        try {
          exec("pnpm", args, { cwd: root });
        } catch (error) {
          if (!(error instanceof Error)) throw error;
          // A new app is complete without its dependencies: record it with
          // install pending, then report the failure.
          if (create) {
            app.writeText(
              LOCK_FILE,
              // Create never re-stamps: every capability is new.
              serializeLock(
                buildLock(options, app, works, names, "pending", []),
              ),
            );
          }
          throw new InstallError(
            command,
            outputTail(error),
            recorder.paths(),
            recorder.restoreHint(create),
            create,
          );
        }
      }
      install = "done";
    } else {
      install = "pending";
    }
  }

  // Lock, last.
  const lockOp = options.plan.ops.some(
    (op) => op.phase === "lock" && op.capability === APP_SCOPE,
  );
  const skipped = options.plan.decisions.filter((d) => d.op === "skip");
  const restamp = options.mode === "upgrade" ? restampable(options) : [];
  if (
    !lockOp &&
    restamp.length === 0 &&
    options.lock !== null &&
    install === options.lock.install
  ) {
    return {
      lock: options.lock,
      written: recorder.written(),
      removed: recorder.removed(),
      skipped,
    };
  }
  step = `lock/${APP_SCOPE}`;
  try {
    const lock = buildLock(options, app, works, names, install, restamp);
    app.writeText(LOCK_FILE, serializeLock(lock));
    return {
      lock,
      written: recorder.written(),
      removed: recorder.removed(),
      skipped,
    };
  } catch (error) {
    if (error instanceof Error) throw fail(step, error);
    throw error;
  }
}

/**
 * Every region of every capability the apply keeps must still be findable
 * after each transform: a transform that rewrites a host file it shares
 * (apps/expo/src/providers.tsx) has to keep the begin/end markers of the
 * other capabilities' regions in it, filled or empty. Failing here names
 * the transform, instead of the lock step failing later on a missing
 * region.
 */
function assertRegionsIntact(
  works: readonly Work[],
  app: AppTree,
  names: RenderNames | null,
  transformName: string,
): void {
  for (const work of works) {
    if (work.op === "remove") continue;
    for (const region of work.regions) {
      const label = regionId(region);
      let found = false;
      if (app.exists(region.file)) {
        try {
          found = regionHash(app.readText(region.file), region, names) !== null;
        } catch (error) {
          if (!(error instanceof RegionNotFoundError)) throw error;
        }
      }
      if (!found) {
        throw new RegionNotFoundError(
          region.file,
          label,
          "missing",
          `${work.id} is kept, but transform ${transformName} left ${app.exists(region.file) ? "the file without this region" : "no such file"}; a transform that rewrites a shared file must keep every region's markers`,
        );
      }
    }
  }
}

function copyFromTemplate(
  app: AppTree,
  template: TemplateTree,
  file: string,
  names: RenderNames | null,
): void {
  const stat = template.stat(file);
  if (stat.isSymbolicLink()) {
    app.writeSymlink(file, template.readLink(file));
    return;
  }
  const bytes = template.readBytes(file);
  const data =
    names !== null && isNamedPath(file)
      ? renderFile(file, bytes.toString("utf8"), names)
      : bytes;
  app.writeBytes(file, data, stat.mode & 0o777);
}

function structure(
  work: Work,
  app: AppTree,
  template: TemplateTree,
  names: RenderNames | null,
): void {
  if (work.op === "create" || work.op === "retain" || work.op === "sync") {
    return;
  }
  if (work.op === "remove") {
    for (const owned of sortedUnique([
      ...work.packages,
      ...work.files,
      ...work.lockedFiles,
    ])) {
      app.remove(owned);
    }
    for (const stub of work.stubs) {
      app.writeText(stub.path, renderFile(stub.path, stub.text, names));
    }
    return;
  }
  const owned = ownedTemplateFiles(work, template);
  const ownedSet = new Set(owned);
  const covered = (p: string) =>
    ownedSet.has(p) ||
    [...work.packages, ...work.files].some((root) => isSameOrBelow(root, p));
  for (const stub of work.stubs) {
    if (!covered(stub.path)) app.remove(stub.path);
  }
  for (const file of work.lockedFiles) {
    if (!ownedSet.has(file)) app.remove(file);
  }
  for (const file of owned) copyFromTemplate(app, template, file, names);
}

function content(
  work: Work,
  app: AppTree,
  template: TemplateTree,
  incomingNames: RenderNames | null,
  regionNames: RenderNames | null,
): void {
  if (work.op === "create" || work.op === "retain" || work.op === "sync") {
    return;
  }
  const update = (file: string, edit: (text: string) => string) => {
    const before = app.readText(file);
    const after = edit(before);
    if (after !== before) app.writeText(file, after);
  };
  if (work.op === "remove") {
    const create = incomingNames === null;
    for (const region of work.regions) {
      // At create the template held every region (validated), so a missing
      // file was removed with another capability (apps/web goes with
      // platform.web). Later, a region the lock never recorded may
      // legitimately be absent already.
      const allowMissing = !create && !work.lockedRegions.has(regionId(region));
      if (!app.exists(region.file) && (create || allowMissing)) continue;
      update(region.file, (text) =>
        clearRegion(text, region, regionNames, allowMissing),
      );
    }
    return;
  }
  for (const region of work.dropRegions) {
    update(region.file, (text) => clearRegion(text, region, regionNames));
  }
  for (const region of work.regions) {
    const incoming = templateRegion(
      template.readText(region.file),
      region,
      incomingNames,
    );
    update(region.file, (text) =>
      writeRegion(text, region, regionNames, incoming),
    );
  }
}

/** The create-only global rename over every named file of the new app. */
function renameTree(app: AppTree, names: RenderNames): void {
  for (const file of app.list("")) {
    if (!isNamedPath(file)) continue;
    if (fs.lstatSync(app.abs(file)).isSymbolicLink()) continue;
    const before = app.readText(file);
    const after = renderFile(file, before, names);
    if (after !== before) app.writeText(file, after);
  }
}

function recordFor(
  work: Work,
  app: AppTree,
  names: RenderNames,
  templateRef: string,
): LockedCapability {
  const files: Record<string, string> = {};
  for (const owned of [...work.packages, ...work.files]) {
    for (const file of app.list(owned)) {
      files[file] = hashFile(app.abs(file));
    }
  }
  const regions: Record<string, string> = {};
  for (const region of work.regions) {
    const hash = regionHash(app.readText(region.file), region, names);
    if (hash === null) {
      throw new RegionNotFoundError(
        region.file,
        regionId(region),
        "missing",
        "after apply",
      );
    }
    regions[regionId(region)] = hash;
  }
  return {
    version: work.version,
    templateRef,
    files: sortRecord(files),
    regions: sortRecord(regions),
    ownership: "verified",
  };
}

function sortRecord(record: Record<string, string>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(record).sort(([a], [b]) => compareStrings(a, b)),
  );
}

function buildLock(
  options: ApplyOptions,
  app: AppTree,
  works: readonly Work[],
  names: RenderNames,
  install: Lock["install"],
  restamp: readonly string[],
): Lock {
  const restamped = new Set(restamp);
  const workById = new Map(works.map((w) => [w.id, w]));
  const capabilities: Record<string, LockedCapability> = {};
  // A non-pruning create's retained capabilities: owned, flagged.
  for (const work of works) {
    if (work.op !== "retain") continue;
    capabilities[work.id] = {
      ...recordFor(work, app, names, options.templateRef),
      retained: true,
    };
  }
  for (const decision of options.plan.decisions) {
    const work = workById.get(decision.capability);
    if (decision.op === "remove") continue;
    if (
      (decision.op === "add" || decision.op === "upgrade") &&
      work !== undefined
    ) {
      capabilities[decision.capability] = recordFor(
        work,
        app,
        names,
        options.templateRef,
      );
      continue;
    }
    const previous = options.lock?.capabilities[decision.capability];
    if (previous === undefined) continue;
    // A synced projection is re-hashed; its content still comes from the
    // template ref it was recorded at.
    const current =
      work?.op === "sync"
        ? recordFor(work, app, names, previous.templateRef)
        : previous;
    const record = restamped.has(decision.capability)
      ? { ...current, templateRef: options.templateRef }
      : current;
    // Selected again: a retained capability is claimed.
    const claimed =
      record.retained === true &&
      options.desired.capabilities.some((c) => c.id === decision.capability);
    if (claimed) {
      const { retained: _retained, ...rest } = record;
      capabilities[decision.capability] = rest;
    } else {
      capabilities[decision.capability] = record;
    }
  }
  const lock: Lock = {
    version: 1,
    cli: options.cliVersion,
    install,
    capabilities: Object.fromEntries(
      Object.entries(capabilities).sort(([a], [b]) => compareStrings(a, b)),
    ),
  };
  // Round-trip through the schema: never write a lock parseLock refuses.
  return parseLock(serializeLock(lock));
}

/**
 * Capabilities an `upgrade` re-records at its template ref without writing
 * them: unchanged version (noop), verified, no drift, recorded from another
 * ref. A capability's content is a function of its version, so its bytes at
 * the new ref are the bytes it has; moving the ref lets `add` (which refuses
 * an app on mixed refs) work again after an upgrade.
 */
export function restampable(
  options: Pick<ApplyOptions, "plan" | "lock" | "templateRef">,
): string[] {
  const drifted = new Set(options.plan.drift.map((d) => d.capability));
  return options.plan.decisions
    .filter((decision) => {
      const record = options.lock?.capabilities[decision.capability];
      return (
        decision.op === "noop" &&
        record !== undefined &&
        record.ownership === "verified" &&
        record.templateRef !== options.templateRef &&
        !drifted.has(decision.capability)
      );
    })
    .map((decision) => decision.capability)
    .sort(compareStrings);
}

/** Stable lock text: keys in schema order, records sorted, trailing newline. */
export function serializeLock(lock: Lock): string {
  return `${JSON.stringify(lock, null, 2)}\n`;
}
