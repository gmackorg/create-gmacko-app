/**
 * Typed failures of the apply engine. Each carries the data a caller needs
 * to report precisely; none of them ever carries a secret value (process
 * output is trimmed to a tail, and environment variables are never read
 * into an error).
 */

/** The template could not be fetched; nothing in the app was written. */
export class TemplateFetchError extends Error {
  readonly source: string;
  readonly ref: string;

  constructor(source: string, ref: string, detail: string) {
    super(`could not fetch template ${source}@${ref}: ${detail}`);
    this.name = "TemplateFetchError";
    this.source = source;
    this.ref = ref;
  }
}

/** The app has uncommitted changes (or is not a usable target). */
export class DirtyTreeError extends Error {
  /** `git status --porcelain` lines, or the entries of a non-empty target. */
  readonly entries: readonly string[];

  constructor(message: string, entries: readonly string[]) {
    super(
      `${message}${entries.length > 0 ? `\n${entries.map((e) => `  ${e}`).join("\n")}` : ""}`,
    );
    this.name = "DirtyTreeError";
    this.entries = entries;
  }
}

/** Another apply holds `.foundry/apply.lock`. */
export class ApplyLockedError extends Error {
  readonly lockPath: string;
  readonly pid: number | null;
  readonly startedAt: string | null;

  constructor(lockPath: string, pid: number | null, startedAt: string | null) {
    super(
      `another apply is running (pid ${pid ?? "unknown"}, started ${startedAt ?? "unknown"}); ` +
        `if no such process is running, remove ${lockPath} and retry`,
    );
    this.name = "ApplyLockedError";
    this.lockPath = lockPath;
    this.pid = pid;
    this.startedAt = startedAt;
  }
}

function listSome(paths: readonly string[], max = 20): string {
  const shown = paths.slice(0, max).join(", ");
  return paths.length > max
    ? `${shown} … and ${paths.length - max} more`
    : shown;
}

/**
 * The apply failed after it started writing. `writtenFiles` lists every
 * repo path it created, changed or removed; `restoreHint` is the shell to
 * put the tree back (tracked paths from HEAD, new paths cleaned).
 */
export class ApplyError extends Error {
  readonly writtenFiles: readonly string[];
  readonly restoreHint: string;

  constructor(
    message: string,
    writtenFiles: readonly string[],
    restoreHint: string,
    options?: { readonly cause?: Error },
  ) {
    super(
      writtenFiles.length === 0
        ? message
        : `${message}\nwritten: ${listSome(writtenFiles)}\nto restore:\n${restoreHint}`,
      options?.cause === undefined ? undefined : { cause: options.cause },
    );
    this.name = "ApplyError";
    this.writtenFiles = writtenFiles;
    this.restoreHint = restoreHint;
  }
}

export type RegionProblem =
  /** No such marker pair / JSON value. */
  | "missing"
  /** More than one begin or end marker, or more than one matching element. */
  | "duplicate"
  /** Begin after end, or one of the pair missing. */
  | "unbalanced"
  /** A marker written with a comment syntax the file type does not use. */
  | "bad-syntax"
  /** The file type cannot carry markers (.json) or is not valid JSON. */
  | "unsupported-file";

/** A region could not be located exactly once. Never a silent no-op. */
export class RegionNotFoundError extends Error {
  readonly file: string;
  readonly region: string;
  readonly problem: RegionProblem;

  constructor(
    file: string,
    region: string,
    problem: RegionProblem,
    detail?: string,
  ) {
    super(
      `region ${region} in ${file}: ${problem}${detail === undefined ? "" : ` (${detail})`}`,
    );
    this.name = "RegionNotFoundError";
    this.file = file;
    this.region = region;
    this.problem = problem;
  }
}

/**
 * A region `add` would fill already holds different content in the app.
 * Raised during validation, before any write, so user content is never
 * overwritten silently.
 */
export class RegionConflictError extends Error {
  readonly file: string;
  readonly region: string;

  constructor(file: string, region: string) {
    super(
      `region ${region} in ${file} already has content that differs from the template; remove it or restore the empty region first`,
    );
    this.name = "RegionConflictError";
    this.file = file;
    this.region = region;
  }
}

/**
 * `pnpm install` (or its frozen offline verification) failed. An update
 * leaves the lock as it was; a create is complete without its dependencies,
 * so it writes the lock with `install: "pending"` (`lockWritten`).
 */
export class InstallError extends Error {
  readonly command: string;
  /** The last lines of the command's output. */
  readonly outputTail: string;
  readonly writtenFiles: readonly string[];
  readonly restoreHint: string;
  readonly lockWritten: boolean;

  constructor(
    command: string,
    outputTail: string,
    writtenFiles: readonly string[],
    restoreHint: string,
    lockWritten = false,
  ) {
    super(
      lockWritten
        ? `${command} failed; the app is written, with install pending in its lock. Run pnpm install in it.\n${outputTail}`
        : `${command} failed; the lock was not written.\n${outputTail}\nto restore:\n${restoreHint}`,
    );
    this.name = "InstallError";
    this.command = command;
    this.outputTail = outputTail;
    this.writtenFiles = writtenFiles;
    this.restoreHint = restoreHint;
    this.lockWritten = lockWritten;
  }
}

/** `add` refused: installed capabilities come from another template ref. */
export class MixedTemplateError extends Error {
  readonly templateRef: string;
  /** `<capability>@<templateRef>` of every capability on another ref. */
  readonly laggards: readonly string[];

  constructor(templateRef: string, laggards: readonly string[]) {
    super(
      `cannot add from ${templateRef}: installed capabilities come from other template refs (${laggards.join(", ")}); run upgrade first`,
    );
    this.name = "MixedTemplateError";
    this.templateRef = templateRef;
    this.laggards = laggards;
  }
}
