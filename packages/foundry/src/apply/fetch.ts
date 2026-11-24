import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { compareStrings } from "../errors.js";
import { repoPathProblem } from "../paths.js";
import { TemplateFetchError } from "./errors.js";
import { defaultExec, type Exec, outputTail, redactUrl } from "./exec.js";
import { IGNORED_DIRS } from "./fs.js";

/**
 * Where template content comes from:
 * - `local`: a directory (the packed CLI's template, tests, development);
 * - `git`: a repository URL, cloned at the template ref.
 */
export type TemplateSource =
  | { readonly kind: "local"; readonly dir: string }
  | { readonly kind: "git"; readonly repo: string };

export interface FetchTemplateOptions {
  readonly source: TemplateSource;
  /**
   * The template ref (e.g. `template-v0.3.0`, or `git:<branch>`): cloned
   * for git sources (`gitRefOf`), only recorded for local ones.
   */
  readonly ref: string;
  /**
   * Repo paths (files or directories) the apply needs: owned files, package
   * dirs and region files. `undefined` fetches the whole template (create).
   */
  readonly paths?: readonly string[] | undefined;
  /** Extra repo paths transforms read. */
  readonly transformInputs?: readonly string[] | undefined;
  /** Parent for the temporary checkout; defaults to the OS temp dir. */
  readonly tmpRoot?: string | undefined;
  readonly exec?: Exec | undefined;
  readonly log?: ((message: string) => void) | undefined;
}

export interface FetchedTemplate {
  /** Absolute directory holding the template (or the needed part of it). */
  readonly dir: string;
  /** True when only `paths` were materialised. */
  readonly partial: boolean;
  /** True when a partial clone was refused and a full shallow clone was used. */
  readonly fellBack: boolean;
  /** Deletes the temporary checkout. */
  dispose(): void;
}

function describe(source: TemplateSource): string {
  return source.kind === "local" ? source.dir : redactUrl(source.repo);
}

/**
 * Skipped when copying a local template: VCS state, installs, build and
 * dev-server output (a clone has none of them). CI's pnpm store lives at
 * `.pnpm-store` inside the checkout; copying it once per scaffold both
 * fills the runner disk and spends the unit-test job's time budget.
 */
export const TEMPLATE_SKIPPED_DIRS: ReadonlySet<string> = new Set([
  ...IGNORED_DIRS,
  ".jj",
  ".pnpm-store",
  ".cache",
  ".wrangler",
  ".tanstack",
  ".artifacts",
  ".expo",
  "coverage",
  "playwright-report",
  "test-results",
  "storybook-static",
]);

/** True when a local template copy includes this path. */
export function shouldCopyTemplatePath(src: string): boolean {
  return !TEMPLATE_SKIPPED_DIRS.has(path.basename(src));
}

/** Repo-relative paths a local template copy includes, sorted. */
function localTemplateFiles(dir: string): string[] {
  const out: string[] = [];
  const visit = (abs: string, rel: string) => {
    for (const entry of fs.readdirSync(abs, { withFileTypes: true })) {
      if (!shouldCopyTemplatePath(entry.name)) continue;
      const childRel = rel === "" ? entry.name : `${rel}/${entry.name}`;
      if (entry.isDirectory()) visit(path.join(abs, entry.name), childRel);
      else out.push(childRel);
    }
  };
  visit(dir, "");
  return out.sort(compareStrings);
}

/**
 * sha256 over a local template's content: every copied file's path and
 * bytes (a symlink as its target), in path order. Two directories with the
 * same digest scaffold the same app; it pins a local or npm-packaged
 * template in the lock (`npm:create-gmacko-app@<v>+sha256:<digest>`).
 */
export function templateDigest(dir: string): string {
  const hash = createHash("sha256");
  for (const relPath of localTemplateFiles(dir)) {
    const abs = path.join(dir, ...relPath.split("/"));
    const stat = fs.lstatSync(abs);
    hash.update(`${relPath}\0`);
    hash.update(
      stat.isSymbolicLink()
        ? `symlink:${fs.readlinkSync(abs)}`
        : fs.readFileSync(abs),
    );
    hash.update("\0");
  }
  return hash.digest("hex");
}

function copyTree(from: string, to: string): void {
  const stat = fs.lstatSync(from);
  if (stat.isDirectory()) {
    fs.mkdirSync(to, { recursive: true });
    for (const entry of fs.readdirSync(from).sort(compareStrings)) {
      if (!shouldCopyTemplatePath(entry)) continue;
      copyTree(path.join(from, entry), path.join(to, entry));
    }
    return;
  }
  fs.mkdirSync(path.dirname(to), { recursive: true });
  if (stat.isSymbolicLink()) {
    fs.symlinkSync(fs.readlinkSync(from), to);
  } else {
    fs.copyFileSync(from, to);
  }
}

/**
 * Fetches the template into a fresh temporary directory. Nothing in the
 * app is touched; any failure (offline, unknown ref, missing directory) is
 * a `TemplateFetchError` and the temporary directory is removed.
 *
 * Git: `git clone --depth 1 --filter=blob:none --sparse --branch <ref>`
 * then `git sparse-checkout set --no-cone` with anchored patterns; when the
 * partial clone fails (a server without filter support), one full shallow
 * clone is tried instead and that is logged once.
 */
/**
 * The git ref a lock `templateRef` names: `git:<ref>` is that ref, a
 * template tag is itself.
 */
export function gitRefOf(templateRef: string): string {
  return templateRef.startsWith("git:") ? templateRef.slice(4) : templateRef;
}

export function fetchTemplate(options: FetchTemplateOptions): FetchedTemplate {
  const { source } = options;
  const ref = gitRefOf(options.ref);
  const exec = options.exec ?? defaultExec;
  const log = options.log ?? (() => {});
  const wanted =
    options.paths === undefined
      ? undefined
      : [
          ...new Set([...options.paths, ...(options.transformInputs ?? [])]),
        ].sort(compareStrings);
  for (const relPath of wanted ?? []) {
    const problem = repoPathProblem(relPath);
    if (problem !== null) {
      throw new TemplateFetchError(
        describe(source),
        ref,
        `${relPath}: ${problem}`,
      );
    }
  }

  const tmp = fs.mkdtempSync(
    path.join(options.tmpRoot ?? os.tmpdir(), "gmacko-template-"),
  );
  const dispose = () => fs.rmSync(tmp, { recursive: true, force: true });
  const dir = path.join(tmp, "template");
  let fellBack = false;
  try {
    if (source.kind === "local") {
      if (
        !fs.existsSync(source.dir) ||
        !fs.statSync(source.dir).isDirectory()
      ) {
        throw new TemplateFetchError(describe(source), ref, "not a directory");
      }
      fs.mkdirSync(dir);
      for (const relPath of wanted ?? [""]) {
        const from = path.join(source.dir, ...relPath.split("/"));
        if (!fs.existsSync(from)) continue;
        copyTree(from, path.join(dir, ...relPath.split("/")));
      }
    } else if (wanted === undefined) {
      runGit(exec, source, ref, [
        "clone",
        "--depth",
        "1",
        "--branch",
        ref,
        source.repo,
        dir,
      ]);
    } else {
      try {
        exec("git", [
          "clone",
          "--depth",
          "1",
          "--filter=blob:none",
          "--sparse",
          "--branch",
          ref,
          source.repo,
          dir,
        ]);
      } catch (partialError) {
        fs.rmSync(dir, { recursive: true, force: true });
        log(
          `partial clone of ${describe(source)} failed (${partialError instanceof Error ? outputTail(partialError, 1) : "error"}); falling back to a full shallow clone`,
        );
        fellBack = true;
        runGit(exec, source, ref, [
          "clone",
          "--depth",
          "1",
          "--branch",
          ref,
          source.repo,
          dir,
        ]);
      }
      if (!fellBack) {
        runGit(exec, source, ref, [
          "-C",
          dir,
          "sparse-checkout",
          "set",
          "--no-cone",
          ...wanted.map((relPath) => `/${relPath}`),
        ]);
      }
    }
  } catch (error) {
    dispose();
    if (error instanceof TemplateFetchError) throw error;
    throw new TemplateFetchError(
      describe(source),
      ref,
      error instanceof Error ? error.message : "unknown error",
    );
  }
  return { dir, partial: wanted !== undefined, fellBack, dispose };
}

function runGit(
  exec: Exec,
  source: TemplateSource,
  ref: string,
  args: readonly string[],
): void {
  try {
    exec("git", args);
  } catch (error) {
    throw new TemplateFetchError(
      describe(source),
      ref,
      error instanceof Error ? outputTail(error, 5) : "git failed",
    );
  }
}
