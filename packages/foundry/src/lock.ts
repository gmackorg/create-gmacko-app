import * as z from "zod/mini";
import { capabilityId, regionIdFile } from "./capability.js";
import { LockValidationError } from "./errors.js";
import { SHA256_PATTERN } from "./hash.js";
import { repoPathProblem } from "./paths.js";
import { collectIssues, rule } from "./schema-issues.js";
import { repoPath } from "./spec.js";

export const FOUNDRY_LOCK_VERSION = 1;

const SEMVER = String.raw`\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?`;
/** A git branch or tag name (no `..`, no leading `-` or `/`). */
const GIT_REF = String.raw`(?!.*\.\.)[A-Za-z0-9._][A-Za-z0-9._/-]*`;
/**
 * Where a capability's content came from:
 * - `template-v<cliVersion>`: the git tag of the template repo that the
 *   release of that CLI version pushed (the default);
 * - `npm:create-gmacko-app@<version>+sha256:<hex>`: a template directory
 *   (packaged with the CLI, or a local checkout), pinned by the sha256 of
 *   its content (`templateDigest`);
 * - `git:<ref>`: any other branch or tag of a git template, named by
 *   `CREATE_GMACKO_APP_TEMPLATE_REF`. Not a pin: the ref can move.
 */
export const TEMPLATE_REF = new RegExp(
  `^(?:template-v${SEMVER}|npm:create-gmacko-app@${SEMVER}\\+sha256:[0-9a-f]{64}|git:${GIT_REF})$`,
);

const sha = z
  .string()
  .check(
    z.refine(
      (v) => SHA256_PATTERN.test(v),
      rule("sha256", "must be a lower-case hex sha256"),
    ),
  );

const regionKey = z.string().check(
  z.superRefine((value: string, ctx) => {
    const file = regionIdFile(value);
    const problem =
      file === null
        ? "is not a json:/marker: region id"
        : repoPathProblem(file);
    if (problem !== null) {
      ctx.issues.push({
        code: "custom",
        input: value,
        message: problem,
        params: { rule: file === null ? "region-id" : "path-escape" },
      });
    }
  }),
);

export const LockedCapabilitySchema = z.strictObject({
  version: z.number().check(z.int(), z.gte(1)),
  templateRef: z
    .string()
    .check(
      z.refine(
        (v) => TEMPLATE_REF.test(v),
        rule(
          "template-ref",
          "must be template-v<semver>, npm:create-gmacko-app@<semver>+sha256:<hex> or git:<ref>",
        ),
      ),
    ),
  files: z.record(repoPath(), sha),
  regions: z.record(regionKey, sha),
  /**
   * `verified`: the engine wrote these bytes and recorded their hashes.
   * `unverified`: adopted from an app the engine did not write (a legacy
   * scaffold); never replaced automatically, only reported.
   */
  ownership: z.enum(["verified", "unverified"]),
  /**
   * Present, the spec does not select it: an optional integration a
   * non-pruning create left in place (inert behind its flag). Recorded so
   * its files are owned; `add` claims it (the flag goes) without rewriting
   * them, and nothing removes it while it stays unselected.
   */
  retained: z.optional(z.literal(true)),
});

export const LockSchema = z.strictObject({
  version: z.literal(FOUNDRY_LOCK_VERSION),
  /** The create-gmacko-app version that last wrote the lock. */
  cli: z
    .string()
    .check(
      z.refine(
        (v) => new RegExp(`^${SEMVER}$`).test(v),
        rule("semver", "must be a semver version"),
      ),
    ),
  /** `pending` until dependencies are installed after the last apply. */
  install: z.enum(["done", "pending"]),
  capabilities: z.record(capabilityId(), LockedCapabilitySchema),
});

export type LockedCapability = z.infer<typeof LockedCapabilitySchema>;
export type Lock = z.infer<typeof LockSchema>;

/** Parses and validates lock JSON text. Called on every read. */
export function parseLock(text: string): Lock {
  let raw: ReturnType<typeof JSON.parse>;
  try {
    raw = JSON.parse(text);
  } catch (cause) {
    throw new LockValidationError([
      {
        path: "",
        rule: "json-syntax",
        message: cause instanceof Error ? cause.message : "invalid JSON",
      },
    ]);
  }
  const result = LockSchema.safeParse(raw);
  if (!result.success)
    throw new LockValidationError(collectIssues(result.error.issues));
  return result.data;
}
