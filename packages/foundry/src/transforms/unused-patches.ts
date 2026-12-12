import * as z from "zod/mini";
import type { TransformDefinition, TransformFs } from "../transform.js";

const WORKSPACE_FILE = "pnpm-workspace.yaml";
const PATCHES_DIR = "patches";

const DependencyManifestSchema = z.looseObject({
  dependencies: z.optional(z.record(z.string(), z.string())),
  devDependencies: z.optional(z.record(z.string(), z.string())),
  optionalDependencies: z.optional(z.record(z.string(), z.string())),
  peerDependencies: z.optional(z.record(z.string(), z.string())),
});

/** Workspace manifests: the root plus the `pnpm-workspace.yaml` globs. */
function workspaceManifestPaths(app: TransformFs): string[] {
  const paths = ["package.json"];
  if (!app.exists(WORKSPACE_FILE)) return paths;
  const block = /^packages:\n((?:[ \t]+-[^\n]*\n)+)/m.exec(
    app.readText(WORKSPACE_FILE),
  );
  for (const line of (block?.[1] ?? "").split("\n")) {
    const glob = line
      .replace(/^\s*-\s*/, "")
      .replace(/["']/g, "")
      .trim();
    if (!glob) continue;
    if (!glob.endsWith("/*")) {
      paths.push(`${glob}/package.json`);
      continue;
    }
    const base = glob.slice(0, -2);
    if (!app.exists(base)) continue;
    const children = new Set(
      app
        .list(base)
        .map((file) => file.slice(base.length + 1).split("/")[0] ?? ""),
    );
    for (const entry of [...children].sort()) {
      paths.push(`${base}/${entry}/package.json`);
    }
  }
  return paths.filter((file) => app.exists(file));
}

/**
 * Drops each `pnpm-workspace.yaml` `patchedDependencies` entry whose package
 * no workspace manifest depends on any more, with its patch file (CREA-8
 * item 7: the drizzle-orm patch once packages/db and its dependents are
 * gone). pnpm fails the install on an unused patch.
 */
export function pruneUnusedPatches(app: TransformFs): void {
  if (!app.exists(WORKSPACE_FILE)) return;
  const workspace = app.readText(WORKSPACE_FILE);
  const block = /^patchedDependencies:\n((?:[ \t]+[^\n]*(?:\n|$))+)/m.exec(
    workspace,
  );
  if (!block?.[1]) return;

  const installed = new Set<string>();
  for (const file of workspaceManifestPaths(app)) {
    const manifest = DependencyManifestSchema.parse(
      JSON.parse(app.readText(file)),
    );
    for (const deps of [
      manifest.dependencies,
      manifest.devDependencies,
      manifest.optionalDependencies,
      manifest.peerDependencies,
    ]) {
      for (const name of Object.keys(deps ?? {})) installed.add(name);
    }
  }

  const kept: string[] = [];
  for (const line of block[1].split("\n")) {
    const entry =
      /^\s+["']?([^"':\s][^"']*?)["']?:\s*["']?([^"'\s]+)["']?\s*$/.exec(line);
    if (!entry?.[1] || !entry[2]) {
      if (line.trim()) kept.push(line);
      continue;
    }
    const at = entry[1].lastIndexOf("@");
    const name = at > 0 ? entry[1].slice(0, at) : entry[1];
    if (installed.has(name)) {
      kept.push(line);
    } else {
      app.remove(entry[2]);
    }
  }
  const replacement =
    kept.length > 0 ? `patchedDependencies:\n${kept.join("\n")}\n` : "";
  if (block[0] === replacement) return;
  app.writeText(WORKSPACE_FILE, workspace.replace(block[0], replacement));

  if (app.exists(PATCHES_DIR) && app.list(PATCHES_DIR).length === 0) {
    app.remove(PATCHES_DIR);
  }
}

/**
 * Runs after everything else at create (the renames phase), once every
 * capability that deletes a package has done so.
 */
export const unusedPatches: TransformDefinition = {
  name: "unused-patches",
  phase: "renames",
  run(ctx) {
    pruneUnusedPatches(ctx.app);
  },
};
