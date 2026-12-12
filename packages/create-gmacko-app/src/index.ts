import { createRequire } from "node:module";
import path from "node:path";
import {
  type AppSpec,
  FOUNDRY_LOCK_VERSION,
  FOUNDRY_SPEC_VERSION,
  SpecValidationError,
} from "@gmacko/foundry";
import { Command, Option } from "commander";
import pc from "picocolors";
import validateNpmPackageName from "validate-npm-package-name";
import { type RunOptions, templateFromEnv, toSpec } from "./app-spec.js";
import {
  type CommandContext,
  DEFAULT_TOOLKIT,
  execute,
  processIO,
  registerCommands,
  runCreatePlan,
} from "./commands/index.js";
import {
  type CliFlags,
  flagsToRunInput,
  flagsToSpecInput,
  INTEGRATION_TOKENS,
  resolveRunOptions,
} from "./flags.js";
import { runPrompts } from "./prompts.js";
import { scaffold } from "./scaffold.js";

// dist/index.js sits one level below package.json; the CLI reports the version
// changesets publish rather than a hand-maintained string.
// SAFETY: `../package.json` resolves to this package's own manifest, which is
// checked into the repo and republished by changesets; npm rejects a package
// whose manifest has no `version`, so the field is always a string here.
const { version } = createRequire(import.meta.url)("../package.json") as {
  version: string;
};

// Two bins run this file: `create-gmacko-app` and its alias `gmacko`.
const bin =
  path.basename(process.argv[1] ?? "").replace(/\.js$/, "") === "gmacko"
    ? "gmacko"
    : "create-gmacko-app";

const context = (): CommandContext => ({
  bin,
  version,
  io: processIO(),
  toolkit: DEFAULT_TOOLKIT,
});

/** Runs a lifecycle command and sets the exit code it returns. */
async function runCommand(
  work: (context: CommandContext) => Promise<number> | number,
): Promise<void> {
  const ctx = context();
  process.exitCode = await execute(ctx, () => work(ctx));
}

const program = new Command();

program
  .name(bin)
  // Subcommand options stay with their subcommand (`add x --json`).
  .enablePositionalOptions()
  .description(
    "Create a new Gmacko app. Partners integrate through a Forge API. The web app is TanStack Start on Cloudflare Workers with D1, plus Expo.",
  )
  .version(version)
  // Hidden: prints the CLI version and the desired-state schema versions it
  // reads and writes, as JSON. Used by the pack smoke check and by tooling
  // that needs to know which AppSpec/lock versions this CLI understands.
  .addOption(new Option("--foundry-info").hideHelp())
  .on("option:foundry-info", () => {
    console.log(
      JSON.stringify({
        cli: version,
        specVersion: FOUNDRY_SPEC_VERSION,
        lockVersion: FOUNDRY_LOCK_VERSION,
      }),
    );
    process.exit(0);
  })
  .argument("<app-name>", "Name of the app to create")
  .option("--yes, -y", "Accept all defaults without prompting")
  .option(
    "--plan",
    "Print the reconcile plan for these flags (defaults as with --yes) and exit without writing",
  )
  .option("--json", "With --plan: print canonical JSON")
  .option("--prune", "Remove unused integration packages")
  .option("--no-install", "Skip pnpm install")
  .option("--no-git", "Skip repository init (jj/git)")
  .option("--no-ai", "Exclude AI workflow system")
  .option("--no-provision", "Exclude provisioning script")
  .option(
    "--web",
    "Include the web app: TanStack Start + Effect on Cloudflare Workers with D1 (default: true)",
  )
  .option("--no-web", "Exclude the web app (mobile-only scaffold)")
  .option("--mobile", "Include Expo mobile app (default: true)")
  .option("--no-mobile", "Exclude Expo mobile app")
  .option("--saas-collaboration", "Add collaboration layers to the SaaS app")
  .option("--saas-billing", "Add billing and plans to the SaaS app")
  .option("--saas-metering", "Add metering and usage rollups to the SaaS app")
  .option("--saas-support", "Add support surfaces to the SaaS app")
  .option("--saas-launch", "Add launch controls to the SaaS app")
  .option("--saas-referrals", "Add referral growth tools to the SaaS app")
  .option(
    "--saas-operator-apis",
    "Add operator APIs (CLI + MCP wrappers) to the SaaS app",
  )
  .option(
    "--saas-bootstrap",
    "Add optional Claude SaaS bootstrap skills and post-setup playbook",
  )
  .option(
    "--operator-lane",
    "Add the optional operator lane: CLI + MCP wrappers over the app's HTTP API (admin-scoped API keys)",
  )
  .option(
    "--integrations <list>",
    `Comma-separated list of integrations (${INTEGRATION_TOKENS.join(",")}); dataflare applies to every platform`,
  )
  .option("--email-provider <provider>", "Email provider (resend, sendgrid)")
  .option(
    "--forgegraph",
    "Enable ForgeGraph deployment: write .forgegraph.yaml and the forge:* scripts (default: off)",
  )
  .option("--storage-provider <provider>", "Storage provider (r2)")
  .option("--package-scope <scope>", "Package scope (default: @gmacko)")
  .option(
    "--forgegraph-server <url>",
    "ForgeGraph server URL to write into .forgegraph.yaml (implies --forgegraph)",
  )
  .option(
    "--forgegraph-preview-domain <domain>",
    "ForgeGraph preview domain to write into .forgegraph.yaml (implies --forgegraph)",
  )
  .option(
    "--forgegraph-production-domain <domain>",
    "ForgeGraph production domain to write into .forgegraph.yaml (implies --forgegraph)",
  )
  .option(
    "--kanbanger-project <uuid>",
    "Kanbanger project the provide_feedback MCP tool files agent feedback in (recorded in app.spec.json; its key is a ForgeGraph secret)",
  )
  .action(async (appName: string, opts: CliFlags) => {
    const validation = validateNpmPackageName(appName);
    if (!validation.validForNewPackages) {
      console.error(pc.red(`Invalid package name: ${appName}`));
      if (validation.errors) {
        validation.errors.forEach((err) => console.error(pc.red(`  - ${err}`)));
      }
      process.exit(1);
    }

    const specInput = flagsToSpecInput(opts);
    const runInput = flagsToRunInput(opts);
    const template = templateFromEnv();

    if (opts.web === false && opts.mobile === false) {
      nothingToScaffold();
    }

    if (opts.plan) {
      await runCommand((ctx) =>
        runCreatePlan(ctx, toSpec(appName, specInput), opts.json),
      );
      return;
    }

    let spec: AppSpec;
    let run: RunOptions;
    try {
      if (opts.yes || opts.y) {
        spec = toSpec(appName, specInput);
        run = resolveRunOptions(runInput, template);
      } else {
        const answers = await runPrompts(appName, specInput, runInput);
        spec = toSpec(appName, answers.spec);
        run = { ...answers.run, template };
      }
    } catch (cause) {
      if (cause instanceof SpecValidationError) {
        if (cause.issues.some((i) => i.path === "platforms")) {
          nothingToScaffold();
        }
        console.error(pc.red("Invalid app settings:"));
        for (const issue of cause.issues) {
          console.error(
            pc.red(`  - ${issue.path || "(root)"}: ${issue.message}`),
          );
        }
        process.exit(1);
      }
      throw cause;
    }

    await scaffold(spec, run);
  });

registerCommands(program, runCommand);

function nothingToScaffold(): never {
  console.error(
    pc.red("Nothing to scaffold: pass at most one of --no-web / --no-mobile."),
  );
  process.exit(1);
}

await program.parseAsync();
