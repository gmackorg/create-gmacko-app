import type { core } from "zod/mini";
import type { FoundryIssue } from "./errors.js";

/** `["integrations", "email", "provider"]` → `integrations.email.provider`. */
export function formatPath(segments: readonly PropertyKey[]): string {
  let out = "";
  for (const segment of segments) {
    if (Number.isInteger(segment)) {
      out += `[${String(segment)}]`;
    } else {
      out += out === "" ? String(segment) : `.${String(segment)}`;
    }
  }
  return out;
}

/**
 * One zod issue → foundry issues. Unknown keys become one issue per key at
 * the key's own path, so "which field" is answered by the path alone.
 * Custom checks name their rule in `params.rule`.
 */
export function toFoundryIssues(issue: core.$ZodIssue): FoundryIssue[] {
  if (issue.code === "unrecognized_keys") {
    return issue.keys.map((key) => ({
      path: formatPath([...issue.path, key]),
      rule: "unknown_key",
      message: `unknown field "${key}"`,
    }));
  }
  if (issue.code === "invalid_key" && issue.issues.length > 0) {
    // A record key failed its own schema: report that schema's rule.
    return issue.issues.flatMap((inner) =>
      toFoundryIssues({ ...inner, path: [...issue.path, ...inner.path] }),
    );
  }
  if (issue.code === "invalid_union" && issue.errors.length > 0) {
    // Report the branch that got furthest: the one with the deepest path.
    const branches = issue.errors.map((branch) =>
      branch.flatMap((inner) =>
        toFoundryIssues({ ...inner, path: [...issue.path, ...inner.path] }),
      ),
    );
    const depth = (issues: FoundryIssue[]) =>
      Math.max(0, ...issues.map((i) => i.path.length));
    const best = [...branches].sort((a, b) => depth(b) - depth(a))[0];
    if (best && best.length > 0) return best;
  }
  let rule: string = issue.code;
  if (issue.code === "invalid_format") rule = `format:${issue.format}`;
  if (issue.code === "custom" && issue.params?.rule !== undefined) {
    rule = String(issue.params.rule);
  }
  return [{ path: formatPath(issue.path), rule, message: issue.message }];
}

export function collectIssues(
  issues: readonly core.$ZodIssue[],
): FoundryIssue[] {
  return issues.flatMap((issue) => toFoundryIssues(issue));
}

/** A refine check's params, so its failure reports a named rule. */
export function rule(name: string, message: string) {
  return { message, params: { rule: name } };
}
