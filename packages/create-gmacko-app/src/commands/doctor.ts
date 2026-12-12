/**
 * `doctor`: read-only health of a managed app. Per capability:
 * - `ok`: installed and byte-equal to what the lock recorded;
 * - `drifted`: an owned file or region differs from the lock or is gone;
 * - `missing`: the spec selects it but the lock does not have it;
 * - `unconfigured`: installed and intact, but its env is not set (Dataflare;
 *   rule in env.ts);
 * - `retained`: an optional integration a create without `--prune` left in
 *   place, unselected and inert; `add` claims it. Edits to it are listed
 *   but never make the app unhealthy;
 * - `unknown`: in the lock, but the spec no longer selects it or the
 *   registry no longer knows it.
 * Exit 1 when anything is drifted or missing, else 0.
 */
import pc from "picocolors";
import {
  appRoot,
  type CommandContext,
  canonicalPretty,
  loadApp,
  registryOf,
} from "./context.js";
import { appEnv, dataflareMissing } from "./env.js";
import { EXIT } from "./exit.js";
import { planUpdate } from "./plan.js";

export type CapabilityStatus =
  | "ok"
  | "drifted"
  | "missing"
  | "unconfigured"
  | "retained"
  | "unknown";

export interface DoctorEntry {
  readonly path: string;
  readonly state: "changed" | "missing";
}

export interface DoctorCapability {
  readonly id: string;
  readonly status: CapabilityStatus;
  readonly ownership: "verified" | "unverified" | null;
  readonly lockVersion: number | null;
  readonly registryVersion: number | null;
  readonly templateRef: string | null;
  readonly entries?: readonly DoctorEntry[];
  readonly missingEnv?: readonly string[];
  readonly note?: string;
}

export interface DoctorReport {
  readonly app: string;
  readonly healthy: boolean;
  readonly install: "done" | "pending";
  readonly cli: string;
  readonly templateRefs: readonly string[];
  readonly capabilities: readonly DoctorCapability[];
}

export interface DoctorOptions {
  readonly json?: boolean;
  readonly cwd?: string;
}

export function diagnose(context: CommandContext, root: string): DoctorReport {
  const app = loadApp(context, root);
  const registry = registryOf(context.toolkit);
  const { desired, plan } = planUpdate(
    context,
    registry,
    root,
    app.spec,
    app.lock,
  );
  const env = appEnv(root);
  const desiredById = new Map(desired.capabilities.map((c) => [c.id, c]));
  const registryById = new Map(registry.capabilities.map((c) => [c.id, c]));
  const driftById = new Map(plan.drift.map((d) => [d.capability, d]));
  const ids = [
    ...new Set([...desiredById.keys(), ...Object.keys(app.lock.capabilities)]),
  ].sort();

  const capabilities = ids.map((id): DoctorCapability => {
    const record = app.lock.capabilities[id];
    const base = {
      id,
      ownership: record?.ownership ?? null,
      lockVersion: record?.version ?? null,
      registryVersion: registryById.get(id)?.version ?? null,
      templateRef: record?.templateRef ?? null,
    };
    if (record === undefined) return { ...base, status: "missing" };
    const drift = driftById.get(id);
    if (record.retained === true && !desiredById.has(id)) {
      const retained: DoctorCapability = {
        ...base,
        status: "retained",
        note:
          drift === undefined
            ? "left in place unselected (create without --prune); `add` turns it on"
            : "left in place unselected, and edited since create",
      };
      if (drift === undefined) return retained;
      return {
        ...retained,
        entries: drift.entries.map((e) => ({
          path: e.path,
          state: e.actual === null ? "missing" : "changed",
        })),
      };
    }
    if (drift !== undefined) {
      return {
        ...base,
        status: "drifted",
        entries: drift.entries.map((e) => ({
          path: e.path,
          state: e.actual === null ? "missing" : "changed",
        })),
      };
    }
    if (!desiredById.has(id)) {
      return {
        ...base,
        status: "unknown",
        note: registryById.has(id)
          ? "installed, but app.spec.json no longer selects it"
          : "installed, but this CLI's registry has no such capability",
      };
    }
    const missingEnv = dataflareMissing(id, env);
    if (missingEnv !== null) {
      return { ...base, status: "unconfigured", missingEnv };
    }
    return { ...base, status: "ok" };
  });

  return {
    app: app.spec.name,
    healthy: !capabilities.some(
      (c) => c.status === "drifted" || c.status === "missing",
    ),
    install: app.lock.install,
    cli: app.lock.cli,
    templateRefs: [
      ...new Set(
        Object.values(app.lock.capabilities).map((r) => r.templateRef),
      ),
    ].sort(),
    capabilities,
  };
}

const STATUS_COLOR: Record<CapabilityStatus, (text: string) => string> = {
  ok: pc.green,
  drifted: pc.red,
  missing: pc.red,
  unconfigured: pc.yellow,
  retained: pc.dim,
  unknown: pc.yellow,
};

export function doctorText(report: DoctorReport): string {
  const lines = [pc.bold(`doctor: ${report.app}`)];
  for (const c of report.capabilities) {
    const color = STATUS_COLOR[c.status];
    const flags = [
      c.ownership === "unverified" ? "ownership unverified" : null,
      c.lockVersion !== null &&
      c.registryVersion !== null &&
      c.registryVersion > c.lockVersion
        ? `upgrade available v${c.lockVersion} -> v${c.registryVersion}`
        : null,
    ].filter((f) => f !== null);
    lines.push(
      `  ${color(c.status.padEnd(12))} ${c.id}${flags.length > 0 ? pc.dim(` (${flags.join("; ")})`) : ""}`,
    );
    for (const entry of c.entries ?? []) {
      lines.push(`      ${entry.state.padEnd(8)} ${entry.path}`);
    }
    if (c.missingEnv !== undefined) {
      lines.push(`      env not set: ${c.missingEnv.join(", ")}`);
    }
    if (c.note !== undefined) lines.push(pc.dim(`      ${c.note}`));
  }
  lines.push(
    `  install: ${report.install === "pending" ? pc.yellow("pending (run pnpm install)") : "done"}`,
  );
  lines.push(`  template: ${report.templateRefs.join(", ") || "-"}`);
  lines.push(
    report.healthy
      ? pc.green("healthy")
      : pc.red("drifted or missing capabilities found"),
  );
  return `${lines.join("\n")}\n`;
}

export function runDoctor(
  context: CommandContext,
  options: DoctorOptions,
): number {
  const report = diagnose(context, appRoot(context, options.cwd));
  context.io.stdout(
    options.json ? canonicalPretty(report) : doctorText(report),
  );
  return report.healthy ? EXIT.ok : EXIT.unhealthy;
}
