/**
 * `upgrade`: move the app to this CLI's template ref (`template-v<version>`,
 * or `CREATE_GMACKO_APP_TEMPLATE_REF`). Per capability and atomic: the
 * reconcile plan skips capabilities with edits (and, closed over
 * dependencies, what needs them); each skipped one is shown with a unified
 * diff of its edits against the template it was installed from.
 */
import fs from "node:fs";
import path from "node:path";
import {
  type AppSpec,
  applyPlan,
  type CapabilityDecision,
  type DriftReport,
  fetchTemplate,
  jsonLocation,
  type Lock,
  namesFromSpec,
  readJsonRegion,
  readMarkerBody,
  regionFromId,
  regionId,
  renderFile,
  restampable,
  type TemplateSource,
  templateRegion,
} from "@gmacko/foundry";
import pc from "picocolors";
import {
  appRoot,
  type CommandContext,
  confirmOrExit,
  loadApp,
  registryOf,
  targetTemplateRef,
  templateSource,
} from "./context.js";
import { unifiedDiff } from "./diff.js";
import { EXIT } from "./exit.js";
import { planChanges, planUpdate, printPlan } from "./plan.js";
import { printApplied } from "./report.js";

export interface UpgradeOptions {
  readonly plan?: boolean;
  readonly json?: boolean;
  readonly yes?: boolean;
  readonly force?: boolean;
  readonly install?: boolean;
  readonly cwd?: string;
}

export function upgradeTargetRef(context: CommandContext): string {
  return targetTemplateRef(context);
}

/** Drift entries are repo paths or `json:` / `marker:` region ids. */
const isRegionId = (entry: string) => /^(json|marker):/.test(entry);

function readOrNull(abs: string): string | null {
  return fs.existsSync(abs) ? fs.readFileSync(abs, "utf8") : null;
}

/** One drift entry's baseline and current text; `null` when absent. */
interface EntryTexts {
  readonly label: string;
  readonly before: string | null;
  readonly after: string | null;
}

/** The current and baseline text of one drift entry, both rendered. */
function entryTexts(
  entry: string,
  root: string,
  template: string,
  spec: AppSpec,
): EntryTexts {
  const names = namesFromSpec(spec);
  const region = isRegionId(entry) ? regionFromId(entry) : null;
  if (region === null) {
    const base = readOrNull(path.join(template, ...entry.split("/")));
    return {
      label: entry,
      before: base === null ? null : renderFile(entry, base, names),
      after: readOrNull(path.join(root, ...entry.split("/"))),
    };
  }
  const label = `${region.file} (${regionId(region)})`;
  const baseText = readOrNull(path.join(template, ...region.file.split("/")));
  const appText = readOrNull(path.join(root, ...region.file.split("/")));
  const safely = (read: () => string | null) => {
    try {
      return read();
    } catch {
      return null;
    }
  };
  const before =
    baseText === null
      ? null
      : safely(() => {
          const content = templateRegion(baseText, region, names);
          return content.kind === "marker" ? content.body : content.hit.raw;
        });
  const after =
    appText === null
      ? null
      : safely(() =>
          region.kind === "marker"
            ? readMarkerBody(appText, region.file, region.id)
            : (readJsonRegion(
                appText,
                region.file,
                regionId(region),
                jsonLocation(region, names),
              )?.raw ?? null),
        );
  return { label, before, after };
}

/**
 * Unified diffs of every drifted capability the plan skips, against the
 * template ref its lock record came from. A baseline that cannot be fetched
 * is reported instead of a diff; it never fails the upgrade.
 */
export function driftDiffs(
  context: CommandContext,
  root: string,
  spec: AppSpec,
  lock: Lock,
  drift: readonly DriftReport[],
  skipped: readonly CapabilityDecision[],
  source: TemplateSource,
): string {
  const skippedIds = new Set(skipped.map((d) => d.capability));
  const out: string[] = [];
  for (const report of drift) {
    if (!skippedIds.has(report.capability)) continue;
    const record = lock.capabilities[report.capability];
    if (record === undefined) continue;
    out.push(
      pc.yellow(
        `${report.capability} has local edits and was not upgraded (baseline ${record.templateRef}):`,
      ),
    );
    const paths = [
      ...new Set(
        report.entries.map((e) => {
          const region = isRegionId(e.path) ? regionFromId(e.path) : null;
          return region === null ? e.path : region.file;
        }),
      ),
    ].sort();
    let fetched: ReturnType<typeof fetchTemplate> | null = null;
    try {
      fetched = fetchTemplate({
        source,
        ref: record.templateRef,
        paths,
        exec: context.io.exec,
      });
      for (const entry of report.entries) {
        const { label, before, after } = entryTexts(
          entry.path,
          root,
          fetched.dir,
          spec,
        );
        const diff = unifiedDiff(label, before, after);
        out.push(diff === "" ? `  ${label}: changed` : diff.trimEnd());
      }
    } catch (error) {
      out.push(
        `  (baseline unavailable: ${error instanceof Error ? error.message.split("\n")[0] : "error"})`,
      );
      for (const entry of report.entries) {
        out.push(
          `  ${entry.actual === null ? "missing" : "changed"} ${entry.path}`,
        );
      }
    } finally {
      fetched?.dispose();
    }
  }
  return out.length === 0 ? "" : `${out.join("\n")}\n`;
}

export async function runUpgrade(
  context: CommandContext,
  options: UpgradeOptions,
): Promise<number> {
  const root = appRoot(context, options.cwd);
  const app = loadApp(context, root);
  const registry = registryOf(context.toolkit);
  const templateRef = upgradeTargetRef(context);
  const source = templateSource(context.io.env);
  const planned = planUpdate(context, registry, root, app.spec, app.lock);
  const restamp = restampable({
    plan: planned.plan,
    lock: app.lock,
    templateRef,
  });
  const report = {
    command: "upgrade",
    templateRef,
    plan: planned.plan,
    install: app.lock.install,
    restamp,
  };
  const skipped = planned.plan.decisions.filter((d) => d.op === "skip");

  if (options.plan && options.json) {
    printPlan(context, report, true);
    return EXIT.ok;
  }
  printPlan(context, report, false);
  context.io.stdout(
    driftDiffs(
      context,
      root,
      app.spec,
      app.lock,
      planned.plan.drift,
      skipped,
      source,
    ),
  );
  if (options.plan) return EXIT.ok;

  if (
    !planChanges(planned.plan) &&
    restamp.length === 0 &&
    !(app.lock.install === "pending" && options.install !== false)
  ) {
    context.io.stdout(
      skipped.length === 0
        ? `Already up to date with ${templateRef}.\n`
        : "Nothing else to upgrade.\n",
    );
    return EXIT.ok;
  }

  await confirmOrExit(context, options.yes, `Upgrade to ${templateRef}?`);
  const result = applyPlan({
    root,
    mode: "upgrade",
    spec: app.spec,
    desired: planned.desired,
    plan: planned.plan,
    lock: app.lock,
    registry,
    transforms: context.toolkit.transforms,
    stubs: context.toolkit.stubs,
    source,
    templateRef,
    cliVersion: context.version,
    install: options.install !== false,
    force: options.force === true,
    exec: context.io.exec,
    log: (message) => context.io.stderr(`${pc.dim(message)}\n`),
  });
  printApplied(context, result);
  return EXIT.ok;
}
