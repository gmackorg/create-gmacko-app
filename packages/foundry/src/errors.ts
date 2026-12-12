/**
 * Typed failures. Every validation error carries the issues it found, each
 * naming the field path (`integrations.email.provider`, `capabilities[2].files[0]`)
 * and the rule that failed, so a caller can report precisely without parsing
 * a message string.
 */

export interface FoundryIssue {
  /** Dotted field path with `[n]` array indices; `""` for the document root. */
  readonly path: string;
  /** Stable rule id, e.g. `invalid_type`, `npm-name`, `path-escape`. */
  readonly rule: string;
  readonly message: string;
}

export type FoundryErrorKind =
  | "spec"
  | "lock"
  | "registry"
  | "resolve"
  | "path-escape";

export class FoundryError extends Error {
  readonly kind: FoundryErrorKind;
  readonly issues: readonly FoundryIssue[];

  constructor(kind: FoundryErrorKind, issues: readonly FoundryIssue[]) {
    const sorted = sortIssues(issues);
    super(
      `${kind} validation failed:\n${sorted
        .map(
          (issue) =>
            `  - ${issue.path || "<root>"}: [${issue.rule}] ${issue.message}`,
        )
        .join("\n")}`,
    );
    this.name = "FoundryError";
    this.kind = kind;
    this.issues = sorted;
  }
}

export class SpecValidationError extends FoundryError {
  constructor(issues: readonly FoundryIssue[]) {
    super("spec", issues);
    this.name = "SpecValidationError";
  }
}

export class LockValidationError extends FoundryError {
  constructor(issues: readonly FoundryIssue[]) {
    super("lock", issues);
    this.name = "LockValidationError";
  }
}

export class RegistryValidationError extends FoundryError {
  constructor(issues: readonly FoundryIssue[]) {
    super("registry", issues);
    this.name = "RegistryValidationError";
  }
}

export class ResolveError extends FoundryError {
  constructor(issues: readonly FoundryIssue[]) {
    super("resolve", issues);
    this.name = "ResolveError";
  }
}

export class PathEscapeError extends FoundryError {
  constructor(issue: FoundryIssue) {
    super("path-escape", [issue]);
    this.name = "PathEscapeError";
  }
}

/** Code-unit string order: locale-independent, so output is byte-stable. */
export function compareStrings(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

export function sortIssues(
  issues: readonly FoundryIssue[],
): readonly FoundryIssue[] {
  return [...issues].sort(
    (a, b) =>
      compareStrings(a.path, b.path) ||
      compareStrings(a.rule, b.rule) ||
      compareStrings(a.message, b.message),
  );
}
