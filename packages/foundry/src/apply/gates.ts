import fs from "node:fs";
import path from "node:path";
import { ApplyLockedError, DirtyTreeError } from "./errors.js";
import type { Exec } from "./exec.js";

/** The exclusive per-app apply lock, relative to the app root. */
export const APPLY_LOCK_FILE = ".foundry/apply.lock";

interface LockHolder {
  readonly pid: number | null;
  readonly startedAt: string | null;
}

function readHolder(abs: string): LockHolder {
  try {
    const parsed: { pid?: number; startedAt?: string } = JSON.parse(
      fs.readFileSync(abs, "utf8"),
    );
    return {
      pid: Number.isInteger(parsed.pid) ? (parsed.pid ?? null) : null,
      startedAt:
        parsed.startedAt === undefined ? null : String(parsed.startedAt),
    };
  } catch (error) {
    if (error instanceof Error) return { pid: null, startedAt: null };
    throw error;
  }
}

/**
 * Creates `.foundry/apply.lock` with O_EXCL (pid + ISO start time) and
 * returns its release function. A second apply gets `ApplyLockedError`.
 */
export function acquireApplyLock(
  root: string,
  now: () => Date = () => new Date(),
): () => void {
  const abs = path.join(root, ...APPLY_LOCK_FILE.split("/"));
  const dir = path.dirname(abs);
  const createdDir = !fs.existsSync(dir);
  fs.mkdirSync(dir, { recursive: true });
  let fd: number;
  try {
    fd = fs.openSync(abs, "wx");
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "EEXIST") {
      const holder = readHolder(abs);
      throw new ApplyLockedError(abs, holder.pid, holder.startedAt);
    }
    throw error;
  }
  try {
    fs.writeSync(
      fd,
      `${JSON.stringify({ pid: process.pid, startedAt: now().toISOString() })}\n`,
    );
  } finally {
    fs.closeSync(fd);
  }
  return () => {
    fs.rmSync(abs, { force: true });
    if (createdDir) {
      try {
        fs.rmdirSync(dir);
      } catch (error) {
        // Something else now lives in .foundry/: keep it.
        if (
          !(
            error instanceof Error &&
            "code" in error &&
            error.code === "ENOTEMPTY"
          )
        )
          throw error;
      }
    }
  };
}

/**
 * Refuses unless `git status --porcelain` is clean for the app directory
 * (`.foundry/`, which holds the apply lock, is excluded). `force` downgrades the refusal to a log line.
 */
export function assertCleanTree(
  root: string,
  exec: Exec,
  force: boolean,
  log: (message: string) => void,
): void {
  let entries: string[];
  try {
    entries = exec(
      "git",
      [
        "status",
        "--porcelain",
        "--untracked-files=all",
        "--",
        ".",
        ":(exclude).foundry",
      ],
      { cwd: root },
    )
      .split("\n")
      .map((line) => line.trimEnd())
      .filter((line) => line !== "");
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    if (force) {
      log("not a git work tree; continuing because force is set");
      return;
    }
    throw new DirtyTreeError(
      `${root} is not a git work tree, so it cannot be shown to be clean; commit it to git or pass force`,
      [],
    );
  }
  if (entries.length === 0) return;
  if (force) {
    log(
      `working tree has ${entries.length} uncommitted change(s); continuing because force is set`,
    );
    return;
  }
  throw new DirtyTreeError(
    `${root} has uncommitted changes; commit or stash them (or pass force)`,
    entries,
  );
}
