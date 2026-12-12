/**
 * `add <name>`: edit the spec, plan the change against the lock and the
 * tree, confirm, apply with the engine from the lock's template ref, then
 * write the new app.spec.json (the engine writes app.lock.json).
 */
import fs from "node:fs";
import path from "node:path";
import { applyPlan, type Lock } from "@gmacko/foundry";
import pc from "picocolors";
import {
  appRoot,
  type CommandContext,
  confirmOrExit,
  loadApp,
  registryOf,
  SPEC_FILE,
  specText,
  templateSource,
  validSpec,
} from "./context.js";
import { CommandError, EXIT } from "./exit.js";
import { assertFeature, specWithFeature } from "./features.js";
import { planChanges, planUpdate, printPlan, specChanges } from "./plan.js";
import { printApplied } from "./report.js";

export interface AddOptions {
  readonly plan?: boolean;
  readonly json?: boolean;
  readonly yes?: boolean;
  readonly force?: boolean;
  readonly install?: boolean;
  readonly cwd?: string;
}

/**
 * The template ref `add` copies from: the one ref every installed
 * capability came from. With several (a partly upgraded app) it is the
 * most common one, and the engine refuses the add with a suggestion to
 * upgrade first.
 */
export function lockTemplateRef(lock: Lock, fallback: string): string {
  const counts = new Map<string, number>();
  for (const record of Object.values(lock.capabilities)) {
    counts.set(record.templateRef, (counts.get(record.templateRef) ?? 0) + 1);
  }
  const ranked = [...counts.entries()].sort(
    ([a, x], [b, y]) => y - x || (a < b ? -1 : a > b ? 1 : 0),
  );
  return ranked[0]?.[0] ?? fallback;
}

export async function runAdd(
  context: CommandContext,
  name: string,
  options: AddOptions,
): Promise<number> {
  assertFeature(name);
  const root = appRoot(context, options.cwd);
  const app = loadApp(context, root);
  const registry = registryOf(context.toolkit);
  const spec = validSpec(specWithFeature(app.spec, name));
  const templateRef = lockTemplateRef(app.lock, `template-v${context.version}`);
  const planned = planUpdate(context, registry, root, spec, app.lock);
  const changes = specChanges(app.spec, spec);
  const report = {
    command: "add",
    templateRef,
    plan: planned.plan,
    specChanges: changes,
    install: app.lock.install,
  };

  if (options.plan) {
    printPlan(context, report, options.json);
    return EXIT.ok;
  }

  if (changes.length === 0 && !planChanges(planned.plan)) {
    context.io.stdout(`${name} is already part of this app; nothing to do.\n`);
    return EXIT.ok;
  }

  const upgrades = planned.plan.decisions.filter((d) => d.op === "upgrade");
  if (upgrades.length > 0) {
    throw new CommandError(
      EXIT.refused,
      `add would also upgrade ${upgrades.map((d) => d.capability).join(", ")}; run \`${context.bin} upgrade\` first, then add again.`,
    );
  }
  // A capability the edited spec selects but the plan skips would leave
  // the spec claiming something that is not installed.
  const blocked = planned.plan.decisions.filter(
    (d) => d.op === "skip" && app.lock.capabilities[d.capability] === undefined,
  );
  if (blocked.length > 0) {
    throw new CommandError(
      EXIT.refused,
      `Cannot add ${name}; nothing was written:\n${blocked
        .map(
          (d) =>
            `  - ${d.capability}: ${d.reason}${d.detail === undefined ? "" : ` (${d.detail})`}`,
        )
        .join("\n")}`,
    );
  }

  printPlan(context, report, false);
  await confirmOrExit(context, options.yes, `Add ${name}?`);

  const result = applyPlan({
    root,
    mode: "add",
    spec,
    desired: planned.desired,
    plan: planned.plan,
    lock: app.lock,
    registry,
    transforms: context.toolkit.transforms,
    stubs: context.toolkit.stubs,
    source: templateSource(context.io.env),
    templateRef,
    cliVersion: context.version,
    install: options.install !== false,
    force: options.force === true,
    exec: context.io.exec,
    log: (message) => context.io.stderr(`${pc.dim(message)}\n`),
  });
  fs.writeFileSync(path.join(root, SPEC_FILE), specText(spec));
  printApplied(context, result, [SPEC_FILE]);
  return EXIT.ok;
}
