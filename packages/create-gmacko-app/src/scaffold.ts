import { execSync } from "node:child_process";
import path from "node:path";
import * as p from "@clack/prompts";
import {
  type AppSpec,
  applyPlan,
  InstallError,
  KNOWN_TRANSFORMS,
  localDevName,
  reconcile,
  registrySource,
  resolve,
  STUBS,
  transformTable,
  validateRegistry,
} from "@gmacko/foundry";
import fs from "fs-extra";
import pc from "picocolors";
import {
  FORGEGRAPH_PLACEHOLDERS,
  formatJson,
  type RunOptions,
  serializeSpec,
} from "./app-spec.js";
import { REALTIME_WARNING } from "./prompts.js";
import { runProvisioning, workerName } from "./provision.js";
import { CLI_VERSION, resolveTemplate } from "./template-source.js";
import { integrationFlags } from "./types.js";

/** The generated app's desired-state file (an AppSpec). */
export const APP_SPEC_FILE = "app.spec.json";

/**
 * Creates the app through the foundry engine: the registry resolves the
 * spec to capabilities, `reconcile` plans a create, and `applyPlan` copies
 * the template, removes what the spec does not select (packages only with
 * `--prune`), runs the capabilities' transforms and the rename phase, then
 * (`beforeInstall`) this writes the spec files and initialises the
 * repository, the engine installs, and the lock (`app.lock.json`) is
 * written last.
 */
export async function scaffold(spec: AppSpec, run: RunOptions): Promise<void> {
  const targetDir = path.resolve(process.cwd(), spec.name);

  if (fs.existsSync(targetDir)) {
    const files = fs.readdirSync(targetDir);
    if (files.length > 0) {
      p.log.error(
        `Directory ${pc.cyan(spec.name)} already exists and is not empty.`,
      );
      process.exit(1);
    }
  }

  const spinner = p.spinner();
  spinner.start("Creating project from the template...");

  const registry = validateRegistry(registrySource, KNOWN_TRANSFORMS);
  const desired = resolve(spec, registry);
  const plan = reconcile(desired, null, { files: {}, regions: {} });

  try {
    const { source, templateRef } = resolveTemplate(run.template);
    applyPlan({
      root: targetDir,
      mode: "create",
      spec,
      desired,
      plan,
      lock: null,
      registry,
      transforms: transformTable,
      stubs: STUBS,
      source,
      templateRef,
      cliVersion: CLI_VERSION,
      install: run.install,
      prune: run.prune,
      beforeInstall: () => {
        writeSpecFiles(targetDir, spec);
        spinner.stop("Project configured");
        if (integrationFlags(spec).realtime.enabled) {
          p.log.warn(REALTIME_WARNING);
        }
        if (run.git) {
          spinner.start("Initializing repository...");
          initializeRepository(targetDir, spinner);
        }
        if (run.install) spinner.start("Installing dependencies...");
      },
    });
    if (run.install) spinner.stop("Dependencies installed");
  } catch (cause) {
    if (cause instanceof InstallError && cause.lockWritten) {
      spinner.stop("Failed to install dependencies");
      // Surface why: a swallowed install failure otherwise only shows up
      // later as confusing "turbo: not found" errors.
      if (cause.outputTail.trim()) {
        p.log.error(cause.outputTail.trim().split("\n").slice(-25).join("\n"));
      }
      p.log.warn("Run 'pnpm install' manually to complete setup");
    } else {
      spinner.stop("Failed to create the project");
      p.log.error(cause instanceof Error ? cause.message : String(cause));
      process.exit(1);
    }
  }

  p.outro(pc.green("Scaffolding complete!"));

  // Skip provisioning prompt in CI or non-interactive environments
  const isInteractive = process.stdout.isTTY && !process.env.CI;

  if (isInteractive) {
    const shouldProvision = await p.confirm({
      message: "Would you like to set up cloud services now?",
      initialValue: true,
    });

    if (!p.isCancel(shouldProvision) && shouldProvision) {
      await runProvisioning({
        projectPath: targetDir,
        appName: spec.name,
        displayName: spec.displayName,
        packageScope: spec.packageScope,
        productionDomain:
          spec.forgegraph.productionDomain ??
          FORGEGRAPH_PLACEHOLDERS.productionDomain,
        platforms: {
          web: spec.platforms.web,
          mobile: spec.platforms.mobile,
        },
      });
    }
  }

  console.log(buildNextSteps(spec));
}

/**
 * `app.spec.json` is the app's desired state: the validated spec, sorted
 * keys, no timestamps, so two scaffolds of the same choices write the same
 * bytes. `gmacko.integrations.json` is the older summary, derived from the
 * spec; `scaffoldedAt` lives only there.
 */
function writeSpecFiles(targetDir: string, spec: AppSpec): void {
  fs.writeFileSync(path.join(targetDir, APP_SPEC_FILE), serializeSpec(spec));

  const manifest = {
    preset: spec.preset,
    integrations: integrationFlags(spec),
    analytics: spec.analytics,
    platforms: spec.platforms,
    scaffoldedAt: new Date().toISOString(),
    packageScope: spec.packageScope,
  };

  fs.writeFileSync(
    path.join(targetDir, "gmacko.integrations.json"),
    formatJson(manifest),
  );
}

function buildNextSteps(spec: AppSpec): string {
  const worker = workerName(spec.name);
  const scope = spec.packageScope;
  const lines = [
    "",
    `  ${pc.bold("Next steps:")}`,
    "",
    `  ${pc.cyan("cd")} ${spec.name}`,
    `  ${pc.cyan("pnpm")} bootstrap:local   ${pc.dim("# doctor, .env, auth + db generate, local D1 migrate + seed, check:fast")}`,
  ];
  if (spec.platforms.web) {
    lines.push(
      `  ${pc.cyan("pnpm")} dev               ${pc.dim(`# emulate + apps/web at https://${localDevName(spec.name)}.localhost (local D1, no DATABASE_URL)`)}`,
      "",
      `  ${pc.dim("# Schema changes: edit packages/db/src/schema.ts, then")}`,
      `  ${pc.cyan("pnpm")} db:generate && ${pc.cyan("pnpm")} db:migrate:local`,
      "",
      `  ${pc.dim("# Deploys (once per stage): create the D1 databases, paste the ids into apps/web/wrangler.jsonc")}`,
      `  ${pc.cyan("pnpm")} -F ${scope}/web exec wrangler d1 create ${worker}-staging`,
      `  ${pc.cyan("pnpm")} -F ${scope}/web exec wrangler d1 create ${worker}`,
      spec.forgegraph.enabled
        ? `  ${pc.dim("# Update .forgegraph.yaml (server, domains), then: pnpm forge:doctor && pnpm deploy:staging")}`
        : `  ${pc.dim("# Then: pnpm secrets:push --stage staging && pnpm deploy:staging")}`,
      "",
      `  ${pc.dim("# Agent feedback (provide_feedback -> Kanbanger, triaged by Bob); see docs/FEEDBACK.md")}`,
      `  ${pc.cyan("forge")} secret set KANBANGER_PROJECT_ID ${spec.kanbanger?.project ?? "<project-uuid>"} --stage production`,
      `  ${pc.cyan("forge")} secret set KANBANGER_API_KEY <kanbanger-api-key> --stage production`,
    );
  } else {
    lines.push(
      `  ${pc.cyan("pnpm")} --filter ${scope}/expo dev:client   ${pc.dim("# point EXPO_PUBLIC_API_URL at your hosted API")}`,
    );
  }
  if (spec.platforms.mobile && spec.platforms.web) {
    lines.push(
      `  ${pc.cyan("pnpm")} --filter ${scope}/expo dev:client   ${pc.dim("# the Expo dev client against the web app's API")}`,
    );
  }
  lines.push("");
  return lines.join("\n");
}

function initializeRepository(
  targetDir: string,
  spinner: ReturnType<typeof p.spinner>,
): void {
  try {
    execSync("jj git init .", { cwd: targetDir, stdio: "pipe" });
    spinner.stop("Repository initialized with jj");
    return;
  } catch {
    p.log.warn("jj was unavailable; falling back to a plain Git repo.");
  }

  try {
    execSync("git init", { cwd: targetDir, stdio: "pipe" });
    spinner.stop("Repository initialized with git");
  } catch {
    spinner.stop("Failed to initialize repository");
  }
}
