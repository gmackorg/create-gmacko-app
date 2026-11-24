/**
 * Exit codes of the lifecycle commands and the one place that turns an
 * expected failure into a message. Expected failures never print a stack
 * trace; anything not in this table is a bug and is rethrown.
 *
 * | code | meaning                                                         |
 * | ---- | --------------------------------------------------------------- |
 * | 0    | done; `--plan` printed; `doctor` found nothing to fix           |
 * | 1    | `doctor` found drifted or missing capabilities; or cancelled /  |
 * |      | confirmation needed without a TTY (pass `--yes`)                |
 * | 2    | invalid input: app.spec.json / app.lock.json fail validation    |
 * |      | (field path + rule), unknown `add` name, unresolvable spec      |
 * | 3    | not a foundry-managed app: app.spec.json or app.lock.json is    |
 * |      | missing (run `adopt`), or `adopt` on an app that has a spec     |
 * | 4    | refused before writing: dirty git tree, apply lock held, mixed  |
 * |      | template refs, region conflict / not found, stale plan, a plan  |
 * |      | the verb may not carry, path escape, skipped capability         |
 * | 5    | the template could not be fetched (offline, unknown ref);       |
 * |      | nothing was written                                             |
 * | 6    | the apply failed after writing (ApplyError with written files,  |
 * |      | InstallError); the lock is unchanged; restore hint printed      |
 */
import {
  ApplyError,
  ApplyLockedError,
  DirtyTreeError,
  FoundryError,
  type FoundryErrorKind,
  InstallError,
  MixedTemplateError,
  PathEscapeError,
  RegionConflictError,
  RegionNotFoundError,
  TemplateFetchError,
} from "@gmacko/foundry";

export const EXIT = {
  ok: 0,
  unhealthy: 1,
  cancelled: 1,
  invalid: 2,
  notManaged: 3,
  refused: 4,
  fetch: 5,
  applyFailed: 6,
} as const;

export type ExitCode = (typeof EXIT)[keyof typeof EXIT];

/** An expected failure raised by a command itself. */
export class CommandError extends Error {
  readonly code: ExitCode;

  constructor(code: ExitCode, message: string) {
    super(message);
    this.name = "CommandError";
    this.code = code;
  }
}

export interface Failure {
  readonly code: ExitCode;
  readonly message: string;
}

const FILE_LABEL = {
  spec: "app.spec.json is invalid",
  lock: "app.lock.json is invalid",
  resolve: "the app spec cannot be resolved",
  registry: "the capability registry is invalid",
  "path-escape": "a path escapes the app",
} satisfies Record<FoundryErrorKind, string>;

/**
 * The exit code and message for an expected failure, or `null` for an
 * unexpected error (the caller rethrows it).
 */
export function describeFailure(error: Error, bin: string): Failure | null {
  if (error instanceof CommandError) {
    return { code: error.code, message: error.message };
  }
  if (error instanceof PathEscapeError) {
    return { code: EXIT.refused, message: error.message };
  }
  if (error instanceof FoundryError) {
    const issues = error.issues
      .map(
        (issue) =>
          `  - ${issue.path || "(root)"}: [${issue.rule}] ${issue.message}`,
      )
      .join("\n");
    return {
      code: EXIT.invalid,
      message: `${FILE_LABEL[error.kind]}:\n${issues}`,
    };
  }
  if (error instanceof DirtyTreeError) {
    return {
      code: EXIT.refused,
      message: `${error.message}\nCommit or stash your changes, or pass --force.`,
    };
  }
  if (error instanceof ApplyLockedError) {
    return { code: EXIT.refused, message: error.message };
  }
  if (error instanceof MixedTemplateError) {
    return {
      code: EXIT.refused,
      message: `${error.message}\nRun \`${bin} upgrade\` to move every capability to one template ref, then add again.`,
    };
  }
  if (error instanceof RegionConflictError) {
    return {
      code: EXIT.refused,
      message: `${error.message}\nNothing was written.`,
    };
  }
  if (error instanceof RegionNotFoundError) {
    return {
      code: EXIT.refused,
      message: `${error.message}\nThe app no longer has a region the template needs; nothing was written.`,
    };
  }
  if (error instanceof TemplateFetchError) {
    return {
      code: EXIT.fetch,
      message: `${error.message}\nNothing was written. Check your network and the template ref (CREATE_GMACKO_APP_TEMPLATE_REPO / CREATE_GMACKO_APP_TEMPLATE_REF).`,
    };
  }
  if (error instanceof InstallError) {
    return {
      code: EXIT.applyFailed,
      message: [
        `${error.command} failed; app.lock.json was not written.`,
        error.outputTail,
        ...writtenLines(error.writtenFiles),
        "To restore:",
        error.restoreHint,
        "Or keep the files and rerun with --no-install.",
      ].join("\n"),
    };
  }
  if (error instanceof ApplyError) {
    if (error.writtenFiles.length === 0) {
      return {
        code: EXIT.refused,
        message: `${firstLine(error.message)}\nNothing was written.`,
      };
    }
    return {
      code: EXIT.applyFailed,
      message: [
        `${firstLine(error.message)}`,
        "app.lock.json is unchanged.",
        ...writtenLines(error.writtenFiles),
        "To restore:",
        error.restoreHint,
      ].join("\n"),
    };
  }
  return null;
}

function firstLine(message: string): string {
  return message.split("\n")[0] ?? message;
}

function writtenLines(files: readonly string[]): string[] {
  if (files.length === 0) return [];
  return [
    `Written before the failure (${files.length}):`,
    ...files.map((file) => `  ${file}`),
  ];
}
