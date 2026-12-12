import type { TransformDefinition } from "../transform.js";
import { parsePackageJson, writeJson } from "./shared.js";

/**
 * Template-repo tooling that a generated app must not carry: the scaffolder
 * itself and @gmacko/foundry, the private desired-state core it bundles.
 * foundry is a `workspace:*` devDependency of the CLI package, so the two go
 * together; the CLI-only workflow goes with them.
 */
export const SCAFFOLDER_ONLY_PATHS = [
  "packages/create-gmacko-app",
  "packages/foundry",
  ".forgejo/workflows/cli-e2e.yml",
] as const;

/** Root scripts that drive the scaffolder package. */
export const SCAFFOLDER_ROOT_SCRIPTS = [
  "e2e:cli:full",
  "release:cli:dry-run",
  "check:release",
] as const;

/** release.yml steps that build, test, pack and tag the scaffolder package. */
export const SCAFFOLDER_RELEASE_STEPS = [
  "Run CLI tests",
  "Build CLI package",
  "Verify CLI publish tarball",
  "Check whether the CLI version is unpublished",
  "Tag the CLI's template",
] as const;

const RELEASE_WORKFLOW = ".forgejo/workflows/release.yml";
const CHANGESET_DIR = ".changeset";

/**
 * Drops the named `- name:` steps from a workflow. A step runs from its
 * `- name:` line up to the next line at the same or a lower indent.
 */
export function removeWorkflowSteps(
  workflow: string,
  stepNames: readonly string[],
): string {
  const lines = workflow.split("\n");
  const out: string[] = [];
  let skipIndent: number | null = null;
  for (const line of lines) {
    const indent = line.length - line.trimStart().length;
    if (skipIndent !== null) {
      if (line.trim() === "" || indent > skipIndent) continue;
      skipIndent = null;
    }
    const step = /^(\s*)- name: (.+?)\s*$/.exec(line);
    if (step?.[2] && stepNames.includes(step[2])) {
      skipIndent = step[1]?.length ?? 0;
      continue;
    }
    out.push(line);
  }
  return out.join("\n");
}

/**
 * Removes the scaffolder's own packages and everything that points at them,
 * so the generated workspace installs, typechecks and releases without them:
 * the packages, the CLI E2E workflow, the root scripts, the release.yml CLI
 * steps, and the template's pending changesets' `create-gmacko-app` bumps.
 * Create only: the template is the template repo, an app never has these.
 */
export const scaffolderTooling: TransformDefinition = {
  name: "scaffolder-tooling",
  phase: "structure",
  run(ctx) {
    if (ctx.mode !== "create") return;
    for (const relPath of SCAFFOLDER_ONLY_PATHS) ctx.app.remove(relPath);

    if (ctx.app.exists("package.json")) {
      const root = parsePackageJson(ctx.app.readText("package.json"));
      for (const script of SCAFFOLDER_ROOT_SCRIPTS)
        delete root.scripts?.[script];
      writeJson(ctx, "package.json", root);
    }

    if (ctx.app.exists(RELEASE_WORKFLOW)) {
      ctx.app.writeText(
        RELEASE_WORKFLOW,
        removeWorkflowSteps(
          ctx.app.readText(RELEASE_WORKFLOW),
          SCAFFOLDER_RELEASE_STEPS,
        ),
      );
    }

    if (ctx.app.exists(CHANGESET_DIR)) {
      for (const file of ctx.app.list(CHANGESET_DIR)) {
        if (!file.endsWith(".md") || file === `${CHANGESET_DIR}/README.md`) {
          continue;
        }
        // Only the directory's own changesets, as the scaffolder read them.
        if (file.slice(CHANGESET_DIR.length + 1).includes("/")) continue;
        const content = ctx.app.readText(file);
        const pruned = content.replace(/^"create-gmacko-app": \w+\n/m, "");
        if (pruned !== content) ctx.app.writeText(file, pruned);
      }
    }
  },
};
