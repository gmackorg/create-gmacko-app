import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { compareStrings, PathEscapeError } from "../errors.js";
import { assertInside } from "../paths.js";

/** Directory names never walked, hashed, copied or renamed. */
export const IGNORED_DIRS: ReadonlySet<string> = new Set([
  "node_modules",
  ".git",
  ".turbo",
  "dist",
  ".foundry",
]);

function isMissing(error: Error): boolean {
  return "code" in error && error.code === "ENOENT";
}

function lstatOrNull(abs: string): fs.Stats | null {
  try {
    return fs.lstatSync(abs);
  } catch (error) {
    if (error instanceof Error && isMissing(error)) return null;
    throw error;
  }
}

export function existsNoFollow(abs: string): boolean {
  return lstatOrNull(abs) !== null;
}

function isWithin(outer: string, inner: string): boolean {
  const relative = path.relative(outer, inner);
  return (
    relative === "" ||
    (!relative.startsWith(`..${path.sep}`) &&
      relative !== ".." &&
      !path.isAbsolute(relative))
  );
}

/**
 * Resolves a repo path under `root` (lexically, via `assertInside`) and
 * refuses it when any existing component is a symlink that resolves outside
 * the root. Returns the absolute path.
 */
export function safePath(root: string, relPath: string): string {
  const rel = assertInside(root, relPath);
  const realRoot = fs.existsSync(root) ? fs.realpathSync(root) : root;
  let current = root;
  for (const segment of rel.split("/")) {
    current = path.join(current, segment);
    const stat = lstatOrNull(current);
    if (stat === null) break;
    if (!stat.isSymbolicLink()) continue;
    const target = path.resolve(
      path.dirname(current),
      fs.readlinkSync(current),
    );
    const resolved = fs.existsSync(target) ? fs.realpathSync(target) : target;
    if (!isWithin(realRoot, resolved) && !isWithin(root, resolved)) {
      throw new PathEscapeError({
        path: relPath,
        rule: "symlink-escape",
        message: `${path.relative(root, current)} is a symlink to ${resolved}, outside ${root}`,
      });
    }
  }
  return path.join(root, ...rel.split("/"));
}

/**
 * Sorted repo-relative paths of every file (and symlink) below `relDir`
 * (`""` = the root), skipping `IGNORED_DIRS`. Symlinks are listed, not
 * followed.
 */
export function walkFiles(root: string, relDir = ""): string[] {
  const out: string[] = [];
  const start = relDir === "" ? root : path.join(root, ...relDir.split("/"));
  const stat = lstatOrNull(start);
  if (stat === null) return out;
  if (!stat.isDirectory()) return relDir === "" ? out : [relDir];
  const visit = (abs: string, rel: string) => {
    for (const entry of fs.readdirSync(abs, { withFileTypes: true })) {
      const childRel = rel === "" ? entry.name : `${rel}/${entry.name}`;
      const childAbs = path.join(abs, entry.name);
      if (entry.isDirectory()) {
        if (!IGNORED_DIRS.has(entry.name)) visit(childAbs, childRel);
      } else {
        out.push(childRel);
      }
    }
  };
  visit(start, relDir);
  return out.sort(compareStrings);
}

/** sha256 of a file's bytes; a symlink hashes as its link text. */
export function hashFile(abs: string): string {
  const stat = fs.lstatSync(abs);
  const hash = createHash("sha256");
  if (stat.isSymbolicLink()) {
    hash.update(`symlink:${fs.readlinkSync(abs)}`, "utf8");
  } else {
    hash.update(fs.readFileSync(abs));
  }
  return hash.digest("hex");
}

/** Single-quotes a path for a shell when it needs it. */
export function shellQuote(value: string): string {
  return /^[A-Za-z0-9_./@+:=-]+$/.test(value)
    ? value
    : `'${value.replaceAll("'", `'\\''`)}'`;
}
