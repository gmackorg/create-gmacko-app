import path from "node:path";
import { PathEscapeError } from "./errors.js";

/**
 * Why a repo-relative path is refused, or `null` when it is acceptable.
 * Paths in specs, locks and capabilities are POSIX, relative to the repo
 * root, already normalised, and never leave the root.
 */
export function repoPathProblem(relPath: string): string | null {
  if (relPath.length === 0) return "path is empty";
  if (relPath.includes("\0")) return "path contains a NUL byte";
  if (relPath.includes("\\")) return "path must use forward slashes";
  if (relPath.startsWith("/") || /^[A-Za-z]:/.test(relPath)) {
    return "path must be relative to the repo root";
  }
  const segments = relPath.split("/");
  if (segments.includes("..")) return "path escapes the repo root";
  if (segments.some((segment) => segment === "" || segment === ".")) {
    return "path is not normalised (empty or '.' segment)";
  }
  return null;
}

/**
 * Resolves `relPath` against the absolute `root` and returns the normalised
 * repo-relative POSIX path, or throws `PathEscapeError` when the result is
 * the root itself or lies outside it. Purely lexical: the engine must also
 * refuse symlinks that point outside the root when it touches the disk.
 */
export function assertInside(root: string, relPath: string): string {
  const problem = repoPathProblem(relPath);
  if (problem !== null) {
    throw new PathEscapeError({
      path: relPath,
      rule: "path-escape",
      message: problem,
    });
  }
  if (!path.isAbsolute(root)) {
    throw new PathEscapeError({
      path: root,
      rule: "root-not-absolute",
      message: "repo root must be an absolute path",
    });
  }
  const resolved = path.resolve(root, relPath);
  const relative = path.relative(root, resolved);
  if (
    relative === "" ||
    relative === ".." ||
    relative.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relative)
  ) {
    throw new PathEscapeError({
      path: relPath,
      rule: "path-escape",
      message: `resolves outside ${root}`,
    });
  }
  return relative.split(path.sep).join("/");
}

/** True when `inner` is `outer` or lies beneath it (segment-wise). */
export function isSameOrBelow(outer: string, inner: string): boolean {
  return inner === outer || inner.startsWith(`${outer}/`);
}
