/**
 * The lifecycle subcommands (`add`, `doctor`, `upgrade`, `adopt`) and
 * `create --plan`, shared by both bins (`create-gmacko-app`, `gmacko`).
 */
import type { AppSpec } from "@gmacko/foundry";
import type { Command } from "commander";
import pc from "picocolors";
import { type AddOptions, runAdd } from "./add.js";
import { type AdoptOptions, runAdopt } from "./adopt.js";
import {
  type CommandContext,
  registryOf,
  targetTemplateRef,
} from "./context.js";
import { type DoctorOptions, runDoctor } from "./doctor.js";
import { describeFailure, EXIT } from "./exit.js";
import { FEATURE_NAMES } from "./features.js";
import { planCreate, printPlan } from "./plan.js";
import { runUpgrade, type UpgradeOptions } from "./upgrade.js";

export { type CommandContext, DEFAULT_TOOLKIT, processIO } from "./context.js";
export { describeFailure, EXIT } from "./exit.js";

/** The subcommand names; an app cannot be created with one of these names. */
export const SUBCOMMANDS = ["add", "adopt", "doctor", "upgrade"] as const;

/**
 * Runs a command and turns expected failures into a message on stderr and
 * an exit code. Unexpected errors propagate (a bug: let it show).
 */
export async function execute(
  context: CommandContext,
  run: () => Promise<number> | number,
): Promise<number> {
  try {
    return await run();
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    const failure = describeFailure(error, context.bin);
    if (failure === null) throw error;
    context.io.stderr(`${pc.red(failure.message)}\n`);
    return failure.code;
  }
}

/** `create --plan`: the reconcile plan of a new app; writes nothing. */
export function runCreatePlan(
  context: CommandContext,
  spec: AppSpec,
  json: boolean | undefined,
): number {
  const { plan } = planCreate(registryOf(context.toolkit), spec);
  printPlan(
    context,
    {
      command: "create",
      templateRef: targetTemplateRef(context),
      plan,
    },
    json,
  );
  return EXIT.ok;
}

type Run = (
  work: (context: CommandContext) => Promise<number> | number,
) => Promise<void>;

/** Registers the subcommands on `program`; `run` supplies the context. */
export function registerCommands(program: Command, run: Run): void {
  program
    .command("add")
    .description(
      `Add a capability or feature to this app (${FEATURE_NAMES.join(", ")})`,
    )
    .argument("<name>", "Capability or feature to add")
    .option("--plan", "Print the plan and exit without writing")
    .option("--json", "With --plan: print canonical JSON")
    .option("-y, --yes", "Apply without asking for confirmation")
    .option("--force", "Apply even if the git working tree is dirty")
    .option(
      "--no-install",
      "Skip pnpm install (the lock records install: pending)",
    )
    .option("--cwd <dir>", "App root (default: the current directory)")
    .action((name: string, options: AddOptions) =>
      run((context) => runAdd(context, name, options)),
    );

  program
    .command("doctor")
    .description(
      "Check every capability against app.lock.json (read-only); exit 1 on drift or missing",
    )
    .option("--json", "Print canonical JSON")
    .option("--cwd <dir>", "App root (default: the current directory)")
    .action((options: DoctorOptions) =>
      run((context) => runDoctor(context, options)),
    );

  program
    .command("upgrade")
    .description(
      "Upgrade capabilities to this CLI's template; edited capabilities are skipped with a diff",
    )
    .option("--plan", "Print the plan (and diffs) and exit without writing")
    .option("--json", "With --plan: print canonical JSON")
    .option("-y, --yes", "Apply without asking for confirmation")
    .option("--force", "Apply even if the git working tree is dirty")
    .option(
      "--no-install",
      "Skip pnpm install (the lock records install: pending)",
    )
    .option("--cwd <dir>", "App root (default: the current directory)")
    .action((options: UpgradeOptions) =>
      run((context) => runUpgrade(context, options)),
    );

  program
    .command("adopt")
    .description(
      "Start managing an app scaffolded before app.spec.json: infer a spec and write an unverified lock",
    )
    .option(
      "--baseline <template-ref>",
      "Claim files and regions byte-equal to the template at this ref",
    )
    .option("-y, --yes", "Write without asking for confirmation")
    .option("--cwd <dir>", "App root (default: the current directory)")
    .action((options: AdoptOptions) =>
      run((context) => runAdopt(context, options)),
    );
}
