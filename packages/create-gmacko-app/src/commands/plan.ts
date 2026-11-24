/**
 * Computing and printing reconcile plans. `--plan --json` prints canonical
 * JSON (sorted keys, no paths of the machine, no timestamps), so two runs
 * over the same app print the same bytes.
 */
import {
  type AppSpec,
  type CapabilityDecision,
  type CapabilityRegistry,
  type DesiredState,
  type JsonValue,
  type Lock,
  type OpKind,
  type Plan,
  reconcile,
  resolve,
  snapshotForPlan,
} from "@gmacko/foundry";
import pc from "picocolors";
import { type CommandContext, canonicalPretty } from "./context.js";

export interface Planned {
  readonly spec: AppSpec;
  readonly desired: DesiredState;
  readonly plan: Plan;
}

/** resolve → snapshot → reconcile for an existing app. */
export function planUpdate(
  context: CommandContext,
  registry: CapabilityRegistry,
  root: string,
  spec: AppSpec,
  lock: Lock,
): Planned {
  const desired = resolve(spec, registry);
  const snapshot = snapshotForPlan({
    root,
    spec,
    registry,
    stubs: context.toolkit.stubs,
    lock,
  });
  return { spec, desired, plan: reconcile(desired, lock, snapshot) };
}

/** resolve → reconcile against nothing, for `create --plan`. */
export function planCreate(
  registry: CapabilityRegistry,
  spec: AppSpec,
): Planned {
  const desired = resolve(spec, registry);
  return {
    spec,
    desired,
    plan: reconcile(desired, null, { files: {}, regions: {} }),
  };
}

export interface SpecChange {
  readonly path: string;
  readonly from: JsonValue;
  readonly to: JsonValue;
}

type JsonObject = { readonly [key: string]: JsonValue | undefined };

const isJsonObject = (value: JsonValue): value is JsonObject =>
  value !== null && !Array.isArray(value) && value instanceof Object;

/** Leaf-level differences between two specs, sorted by path. */
export function specChanges(before: AppSpec, after: AppSpec): SpecChange[] {
  const out: SpecChange[] = [];
  const members = (value: JsonValue | undefined) =>
    value !== undefined && isJsonObject(value) ? value : null;
  const visit = (
    a: JsonValue | undefined,
    b: JsonValue | undefined,
    at: string,
  ) => {
    const left = members(a);
    const right = members(b);
    if (left !== null || right !== null) {
      const keys = [
        ...new Set([...Object.keys(left ?? {}), ...Object.keys(right ?? {})]),
      ].sort();
      for (const key of keys) {
        visit(left?.[key], right?.[key], at === "" ? key : `${at}.${key}`);
      }
      return;
    }
    if (JSON.stringify(a) !== JSON.stringify(b)) {
      out.push({ path: at, from: a ?? null, to: b ?? null });
    }
  };
  visit(before, after, "");
  return out;
}

export interface PlanReport {
  readonly command: string;
  readonly templateRef: string;
  readonly plan: Plan;
  readonly specChanges?: readonly SpecChange[];
  readonly install?: Lock["install"];
  /** Capabilities whose lock records only move to the new template ref. */
  readonly restamp?: readonly string[];
}

export function planJson(report: PlanReport): string {
  return canonicalPretty(report);
}

const VERB = {
  add: pc.green,
  upgrade: pc.cyan,
  remove: pc.red,
  skip: pc.yellow,
  noop: pc.dim,
} satisfies Record<OpKind, (text: string) => string>;

function decisionLine(d: CapabilityDecision): string {
  const versions =
    d.op === "add"
      ? `v${d.to}`
      : d.op === "remove"
        ? `v${d.from}`
        : `v${d.from ?? "-"} -> v${d.to ?? "-"}`;
  const why =
    d.reason === undefined
      ? ""
      : ` (${d.reason}${d.detail === undefined ? "" : `: ${d.detail}`})`;
  const color = VERB[d.op];
  return `  ${color(d.op.padEnd(7))} ${d.capability} ${pc.dim(versions)}${why}`;
}

/** The human form of a plan. */
export function planText(report: PlanReport): string {
  const lines: string[] = [];
  lines.push(
    pc.bold(`Plan (${report.command}, template ${report.templateRef})`),
  );
  for (const change of report.specChanges ?? []) {
    lines.push(
      `  spec    ${change.path}: ${JSON.stringify(change.from)} -> ${JSON.stringify(change.to)}`,
    );
  }
  const changing = report.plan.decisions.filter((d) => d.op !== "noop");
  const unchanged = report.plan.decisions.length - changing.length;
  for (const decision of changing) lines.push(decisionLine(decision));
  for (const id of report.restamp ?? []) {
    lines.push(
      `  ${pc.cyan("restamp")} ${id} ${pc.dim(`-> ${report.templateRef}`)}`,
    );
  }
  if (changing.length === 0 && (report.restamp ?? []).length === 0) {
    lines.push("  nothing to change");
  }
  if (unchanged > 0)
    lines.push(pc.dim(`  ${unchanged} capabilities unchanged`));
  const writes = report.plan.ops.filter(
    (op) => op.phase === "structure" || op.phase === "content",
  ).length;
  if (writes > 0) lines.push(pc.dim(`  ${writes} file/region operations`));
  if (report.plan.ops.some((op) => op.phase === "install")) {
    lines.push(pc.dim("  then: pnpm install"));
  }
  return `${lines.join("\n")}\n`;
}

export function printPlan(
  context: CommandContext,
  report: PlanReport,
  json: boolean | undefined,
): void {
  context.io.stdout(json ? planJson(report) : planText(report));
}

/** True when the plan writes anything. */
export function planChanges(plan: Plan): boolean {
  return plan.decisions.some(
    (d) => d.op === "add" || d.op === "upgrade" || d.op === "remove",
  );
}
