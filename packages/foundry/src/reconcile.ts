import { compareStrings } from "./errors.js";
import type { Lock, LockedCapability } from "./lock.js";
import { isSameOrBelow } from "./paths.js";
import type { DesiredCapability, DesiredState } from "./resolve.js";

/**
 * Apply phases, in order. `renames` exists only when creating an app (the
 * fetched template is renamed in place); add and upgrade render content
 * with final names before inserting it, so they never need it.
 */
export const PHASES = [
  "fetch",
  "structure",
  "content",
  "renames",
  "install",
  "lock",
] as const;
export type Phase = (typeof PHASES)[number];

/** Pseudo capability id for app-wide steps (renames, install, lock write). */
export const APP_SCOPE = "$app";

export type SkipReason =
  /** The tree no longer matches the lock hashes for this capability. */
  | "drifted"
  /** Lock ownership is `unverified`: report only, never replace. */
  | "ownership-unverified"
  /** A capability this one needs at its new version is itself skipped. */
  | "dependency-skipped"
  /** The registry offers an older version than the lock records. */
  | "downgrade-refused"
  /** Paths this capability would create already exist and nobody owns them. */
  | "unowned-collision";

export type OpKind = "add" | "remove" | "upgrade" | "skip" | "noop";

export interface PlanOp {
  readonly op: OpKind;
  readonly phase: Phase;
  readonly capability: string;
  /** Repo path, region id, or `""` for a capability- or app-level step. */
  readonly path: string;
  readonly reason?: SkipReason;
  /** Human-readable detail: versions, the skipped dependency, the colliding path. */
  readonly detail?: string;
}

export interface DriftEntry {
  /** Repo path or region id. */
  readonly path: string;
  readonly expected: string;
  /** Current hash, or `null` when the file or region is gone. */
  readonly actual: string | null;
}

export interface DriftReport {
  readonly capability: string;
  readonly ownership: LockedCapability["ownership"];
  readonly entries: readonly DriftEntry[];
}

export interface Plan {
  /** `create` when there is no lock yet, otherwise `update`. */
  readonly mode: "create" | "update";
  /** Sorted by phase, then capability id, then path, then op. */
  readonly ops: readonly PlanOp[];
  /** Per-capability drift between the lock and the tree, sorted by capability. */
  readonly drift: readonly DriftReport[];
  /** The decision per capability, sorted by capability. */
  readonly decisions: readonly CapabilityDecision[];
}

export interface CapabilityDecision {
  readonly capability: string;
  readonly op: OpKind;
  readonly from: number | null;
  readonly to: number | null;
  readonly reason?: SkipReason;
  readonly detail?: string;
}

/**
 * The current hashes of what the lock and desired state talk about, as the
 * engine read them from disk. Absent key: the file or region does not exist.
 */
export interface TreeSnapshot {
  readonly files: Readonly<Record<string, string>>;
  readonly regions: Readonly<Record<string, string>>;
}

type Decision = {
  op: OpKind;
  from: number | null;
  to: number | null;
  reason?: SkipReason;
  detail?: string;
};

/**
 * Desired state + lock + tree → plan. Pure and deterministic.
 *
 * Per capability: absent from the lock → add; same version → noop; newer →
 * upgrade; in the lock but no longer desired → remove. Upgrades and removals
 * are atomic per capability and are skipped (with a reason) when the
 * capability drifted or its ownership is unverified. Skipping is closed over
 * dependencies: an add or upgrade whose requirement will not be met at the
 * needed version, because the provider was skipped, is skipped too.
 */
export function reconcile(
  desired: DesiredState,
  lock: Lock | null,
  tree: TreeSnapshot,
): Plan {
  const locked = lock?.capabilities ?? {};
  const lockedIds = Object.keys(locked).sort(compareStrings);
  const desiredById = new Map(desired.capabilities.map((c) => [c.id, c]));

  const drift = lockedIds.flatMap((id): DriftReport[] => {
    const record = locked[id];
    if (!record) return [];
    const entries = driftEntries(record, tree);
    return entries.length === 0
      ? []
      : [{ capability: id, ownership: record.ownership, entries }];
  });
  const drifted = new Set(drift.map((d) => d.capability));

  const ownedByLock = new Set(
    lockedIds.flatMap((id) => Object.keys(locked[id]?.files ?? {})),
  );
  const decisions = new Map<string, Decision>();
  /** Retained capabilities the spec now selects: the lock drops the flag. */
  const claimed: string[] = [];

  for (const capability of desired.capabilities) {
    const record = locked[capability.id];
    if (!record) {
      const collision = collidingPath(capability, tree, ownedByLock);
      decisions.set(
        capability.id,
        collision === null
          ? { op: "add", from: null, to: capability.version }
          : {
              op: "skip",
              from: null,
              to: capability.version,
              reason: "unowned-collision",
              detail: collision,
            },
      );
      continue;
    }
    const base = { from: record.version, to: capability.version };
    if (record.retained === true) claimed.push(capability.id);
    if (record.version === capability.version) {
      decisions.set(
        capability.id,
        record.retained === true
          ? { op: "noop", ...base, detail: "claims retained" }
          : { op: "noop", ...base },
      );
    } else if (capability.version < record.version) {
      decisions.set(capability.id, {
        op: "skip",
        ...base,
        reason: "downgrade-refused",
        detail: `lock ${record.version} > registry ${capability.version}`,
      });
    } else if (record.ownership === "unverified") {
      decisions.set(capability.id, {
        op: "skip",
        ...base,
        reason: "ownership-unverified",
      });
    } else if (drifted.has(capability.id)) {
      decisions.set(capability.id, { op: "skip", ...base, reason: "drifted" });
    } else {
      decisions.set(capability.id, { op: "upgrade", ...base });
    }
  }

  for (const id of lockedIds) {
    if (desiredById.has(id)) continue;
    const record = locked[id];
    if (!record) continue;
    const base = { from: record.version, to: null };
    if (record.retained === true) {
      // Left in place, unselected: kept as it is until `add` claims it.
      decisions.set(id, {
        op: "noop",
        from: record.version,
        to: record.version,
        detail: "retained",
      });
    } else if (record.ownership === "unverified") {
      decisions.set(id, {
        op: "skip",
        ...base,
        reason: "ownership-unverified",
      });
    } else if (drifted.has(id)) {
      decisions.set(id, { op: "skip", ...base, reason: "drifted" });
    } else {
      decisions.set(id, { op: "remove", ...base });
    }
  }

  closeOverDependencies(desired, locked, decisions);

  const ops: PlanOp[] = [];
  for (const [id, decision] of decisions) {
    ops.push(...capabilityOps(id, decision, desiredById.get(id), locked[id]));
  }

  const changed =
    claimed.length > 0 ||
    [...decisions.values()].some(
      (d) => d.op === "add" || d.op === "upgrade" || d.op === "remove",
    );
  if (lock === null) {
    ops.push({ op: "add", phase: "renames", capability: APP_SCOPE, path: "" });
  }
  if (lock === null || changed || lock.install === "pending") {
    ops.push({ op: "add", phase: "install", capability: APP_SCOPE, path: "" });
  }
  if (lock === null || changed) {
    ops.push({
      op: lock === null ? "add" : "upgrade",
      phase: "lock",
      capability: APP_SCOPE,
      path: "",
    });
  }

  return {
    mode: lock === null ? "create" : "update",
    ops: sortOps(ops),
    drift,
    decisions: [...decisions.entries()]
      .sort(([a], [b]) => compareStrings(a, b))
      .map(([capability, d]) => toDecision(capability, d)),
  };
}

function toDecision(capability: string, d: Decision): CapabilityDecision {
  return { capability, op: d.op, from: d.from, to: d.to, ...why(d) };
}

/** The skip reason and detail of a decision, without absent keys. */
function why(d: Decision): Pick<CapabilityDecision, "reason" | "detail"> {
  if (d.reason === undefined) {
    return d.detail === undefined ? {} : { detail: d.detail };
  }
  return d.detail === undefined
    ? { reason: d.reason }
    : { reason: d.reason, detail: d.detail };
}

function driftEntries(
  record: LockedCapability,
  tree: TreeSnapshot,
): DriftEntry[] {
  const entries: DriftEntry[] = [];
  for (const [path, expected] of Object.entries(record.files)) {
    const actual = tree.files[path] ?? null;
    if (actual !== expected) entries.push({ path, expected, actual });
  }
  for (const [path, expected] of Object.entries(record.regions)) {
    const actual = tree.regions[path] ?? null;
    if (actual !== expected) entries.push({ path, expected, actual });
  }
  return entries.sort((a, b) => compareStrings(a.path, b.path));
}

function collidingPath(
  capability: DesiredCapability,
  tree: TreeSnapshot,
  ownedByLock: ReadonlySet<string>,
): string | null {
  const owned = [...capability.files, ...capability.packages];
  const hits = Object.keys(tree.files)
    .filter(
      (path) =>
        !ownedByLock.has(path) &&
        owned.some((root) => isSameOrBelow(root, path)),
    )
    .sort(compareStrings);
  return hits[0] ?? null;
}

/**
 * Marks adds/upgrades as skipped while any requirement would be unmet after
 * the plan runs. A provider counts when it ends at a high enough version:
 * added/upgraded/noop → desired version; skipped or removed-but-skipped →
 * whatever the lock holds (nothing, when it was never installed).
 */
function closeOverDependencies(
  desired: DesiredState,
  locked: Lock["capabilities"],
  decisions: Map<string, Decision>,
): void {
  const versionAfter = (id: string): number | null => {
    const decision = decisions.get(id);
    if (!decision) return null;
    if (
      decision.op === "add" ||
      decision.op === "upgrade" ||
      decision.op === "noop"
    )
      return decision.to;
    return locked[id]?.version ?? null;
  };
  let changed = true;
  while (changed) {
    changed = false;
    for (const capability of desired.capabilities) {
      const decision = decisions.get(capability.id);
      if (!decision || (decision.op !== "add" && decision.op !== "upgrade"))
        continue;
      for (const requirement of capability.requires) {
        const ok = requirement.satisfiedBy.some((provider) => {
          const version = versionAfter(provider);
          return (
            version !== null &&
            (requirement.minVersion === undefined ||
              version >= requirement.minVersion)
          );
        });
        if (ok) continue;
        const blockers = requirement.satisfiedBy.filter(
          (p) => decisions.get(p)?.op === "skip",
        );
        decisions.set(capability.id, {
          op: "skip",
          from: decision.from,
          to: decision.to,
          reason: "dependency-skipped",
          detail: `needs ${requirement.target}${requirement.minVersion === undefined ? "" : `@${requirement.minVersion}`}; skipped: ${blockers.join(", ") || "none installed"}`,
        });
        changed = true;
        break;
      }
    }
  }
}

function capabilityOps(
  id: string,
  decision: Decision,
  want: DesiredCapability | undefined,
  have: LockedCapability | undefined,
): PlanOp[] {
  const ops: PlanOp[] = [];
  const push = (op: OpKind, phase: Phase, path: string) =>
    ops.push({ op, phase, capability: id, path });

  if (decision.op === "skip" || decision.op === "noop") {
    return [
      {
        op: decision.op,
        phase: "lock",
        capability: id,
        path: "",
        ...why(decision),
      },
    ];
  }

  const wantPaths = new Set([
    ...(want?.packages ?? []),
    ...(want?.files ?? []),
  ]);
  const havePaths = new Set(
    decision.op === "add" ? [] : Object.keys(have?.files ?? {}),
  );
  const wantRegions = new Set((want?.regions ?? []).map((r) => r.id));
  const haveRegions = new Set(
    decision.op === "add" ? [] : Object.keys(have?.regions ?? {}),
  );

  if (decision.op !== "remove") push(decision.op, "fetch", "");

  for (const path of wantPaths) {
    // A package dir is refreshed as a unit; files below it in the lock are
    // covered by it rather than listed again.
    push(
      havePaths.has(path) ||
        (decision.op === "upgrade" && want?.packages.includes(path))
        ? "upgrade"
        : "add",
      "structure",
      path,
    );
  }
  for (const path of havePaths) {
    if (wantPaths.has(path)) continue;
    if (
      decision.op === "upgrade" &&
      [...wantPaths].some((root) => isSameOrBelow(root, path))
    )
      continue;
    push("remove", "structure", path);
  }
  for (const region of wantRegions)
    push(haveRegions.has(region) ? "upgrade" : "add", "content", region);
  for (const region of haveRegions)
    if (!wantRegions.has(region)) push("remove", "content", region);

  ops.push({
    op: decision.op,
    phase: "lock",
    capability: id,
    path: "",
    detail: `${decision.from ?? "-"} -> ${decision.to ?? "-"}`,
  });
  return ops;
}

const PHASE_ORDER = new Map<Phase, number>(
  PHASES.map((phase, index) => [phase, index]),
);

function sortOps(ops: readonly PlanOp[]): PlanOp[] {
  return [...ops].sort(
    (a, b) =>
      (PHASE_ORDER.get(a.phase) ?? 0) - (PHASE_ORDER.get(b.phase) ?? 0) ||
      compareStrings(a.capability, b.capability) ||
      compareStrings(a.path, b.path) ||
      compareStrings(a.op, b.op),
  );
}
