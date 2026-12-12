import * as z from "zod/mini";
import { SpecValidationError } from "./errors.js";
import { repoPathProblem } from "./paths.js";
import { collectIssues, rule } from "./schema-issues.js";

export const FOUNDRY_SPEC_VERSION = 1;

/**
 * AppSpec v1: the desired state of a generated app, as the user chose it.
 *
 * How today's CLI options map onto it (packages/create-gmacko-app/src/types.ts):
 *
 * | CliOptions                          | AppSpec                                   |
 * | ----------------------------------- | ----------------------------------------- |
 * | appName                             | name                                      |
 * | displayName                         | displayName                               |
 * | packageScope                        | packageScope                              |
 * | (prompt preset)                     | preset                                    |
 * | platforms.{web,mobile}              | platforms.{web,mobile}                    |
 * | integrations.sentry/stripe/...      | integrations.sentry/stripe/revenuecat/notifications |
 * | integrations.email.{enabled,provider} | integrations.email.provider ('none' = off) |
 * | integrations.realtime.*             | integrations.realtime.provider            |
 * | integrations.storage.*              | integrations.storage.provider             |
 * | integrations.dataflare (or legacy posthog) | analytics.web / analytics.native contain 'dataflare' |
 * | integrations.forgegraph             | forgegraph.enabled                        |
 * | forgegraphServer / *Domain          | forgegraph.server / previewDomain / productionDomain |
 * | saasCollaboration ... saasBootstrap | saas.collaboration ... saas.bootstrap     |
 * | operatorLane                        | operatorLane                              |
 * | includeAi                           | aiPack                                    |
 * | includeProvision                    | provisionScript                           |
 * | prune / install / git               | not desired state: run options of one CLI invocation; install progress lives in the lock (`install`) |
 *
 * `dataflare` is new: Dataflare (observe.gmac.io) analytics settings, used
 * when `analytics.web` or `analytics.native` lists `dataflare`.
 *
 * `kanbanger` is optional (older specs have none): the Kanbanger project
 * the app's `provide_feedback` MCP tool files issues in. Its id becomes the
 * `KANBANGER_PROJECT_ID` secret; the API key is never part of the spec.
 */

const NPM_NAME = /^[a-z0-9][a-z0-9._~-]*$/;
const RESERVED_NAMES = new Set(["node_modules", "favicon.ico"]);
const SCOPE = /^@[a-z0-9][a-z0-9._~-]*$/;
const HOSTNAME =
  /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;
const SLUG = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** No C0 control characters and no DEL. */
function isPrintable(value: string): boolean {
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    if (code < 0x20 || code === 0x7f) return false;
  }
  return true;
}

function isHttpsUrl(value: string): boolean {
  if (!URL.canParse(value)) return false;
  const url = new URL(value);
  return (
    url.protocol === "https:" && url.username === "" && url.password === ""
  );
}

const httpsUrl = z
  .string()
  .check(
    z.refine(
      isHttpsUrl,
      rule("https-url", "must be an https:// URL without credentials"),
    ),
  );

const hostname = z
  .string()
  .check(
    z.refine(
      (v) => HOSTNAME.test(v),
      rule("hostname", "must be a lower-case DNS hostname"),
    ),
  );

/**
 * Analytics providers a spec can list. PostHog was removed (CREA-15): the
 * template runs product analytics and flags on Dataflare only. `adopt`
 * reads an older manifest's `posthog` as Dataflare.
 */
export const ANALYTICS_PROVIDERS = ["dataflare"] as const;
export type AnalyticsProvider = (typeof ANALYTICS_PROVIDERS)[number];

const analyticsList = z
  .array(z.enum(ANALYTICS_PROVIDERS))
  .check(
    z.refine(
      (list) => new Set(list).size === list.length,
      rule("unique", "lists a provider more than once"),
    ),
  );

export const AppSpecSchema = z
  .strictObject({
    version: z.literal(FOUNDRY_SPEC_VERSION),
    name: z.string().check(
      z.maxLength(214),
      z.refine(
        (v) => NPM_NAME.test(v) && !RESERVED_NAMES.has(v),
        rule(
          "npm-name",
          "must be a valid unscoped npm package name (lower case, starts with a letter or digit)",
        ),
      ),
    ),
    displayName: z
      .string()
      .check(
        z.minLength(1),
        z.maxLength(100),
        z.refine(
          isPrintable,
          rule("printable", "must not contain control characters"),
        ),
      ),
    packageScope: z
      .string()
      .check(
        z.refine(
          (v) => SCOPE.test(v),
          rule("npm-scope", "must look like @scope"),
        ),
      ),
    preset: z.enum(["core", "recommended", "everything", "custom"]),
    platforms: z
      .strictObject({ web: z.boolean(), mobile: z.boolean() })
      .check(
        z.refine(
          (p) => p.web || p.mobile,
          rule("at-least-one-platform", "enable web, mobile, or both"),
        ),
      ),
    integrations: z.strictObject({
      sentry: z.boolean(),
      stripe: z.boolean(),
      revenuecat: z.boolean(),
      notifications: z.boolean(),
      email: z.strictObject({
        provider: z.enum(["resend", "sendgrid", "none"]),
      }),
      realtime: z.strictObject({ provider: z.enum(["redis", "none"]) }),
      storage: z.strictObject({ provider: z.enum(["r2", "none"]) }),
    }),
    analytics: z.strictObject({ web: analyticsList, native: analyticsList }),
    dataflare: z.strictObject({
      host: z.optional(httpsUrl),
      project: z.optional(
        z
          .string()
          .check(z.refine((v) => SLUG.test(v), rule("slug", "must be a slug"))),
      ),
      service: z.optional(
        z
          .string()
          .check(z.refine((v) => SLUG.test(v), rule("slug", "must be a slug"))),
      ),
    }),
    forgegraph: z.strictObject({
      enabled: z.boolean(),
      server: z.optional(httpsUrl),
      previewDomain: z.optional(hostname),
      productionDomain: z.optional(hostname),
    }),
    saas: z.strictObject({
      collaboration: z.boolean(),
      billing: z.boolean(),
      metering: z.boolean(),
      support: z.boolean(),
      launch: z.boolean(),
      referrals: z.boolean(),
      operatorApis: z.boolean(),
      bootstrap: z.boolean(),
    }),
    operatorLane: z.boolean(),
    aiPack: z.boolean(),
    provisionScript: z.boolean(),
    kanbanger: z.optional(
      z.strictObject({
        project: z
          .string()
          .check(
            z.refine(
              (v) => UUID.test(v),
              rule("uuid", "must be a lower-case UUID"),
            ),
          ),
      }),
    ),
  })
  .check(
    z.superRefine((spec, ctx) => {
      // The CLI turns the operator lane on for --saas-operator-apis; a spec
      // that asks for the APIs without the lane is contradictory.
      if (spec.saas.operatorApis && !spec.operatorLane) {
        ctx.issues.push({
          code: "custom",
          input: spec.operatorLane,
          path: ["operatorLane"],
          message: "saas.operatorApis requires operatorLane: true",
          params: { rule: "requires:saas.operatorApis" },
        });
      }
      if (spec.analytics.native.length > 0 && !spec.platforms.mobile) {
        ctx.issues.push({
          code: "custom",
          input: spec.analytics.native,
          path: ["analytics", "native"],
          message: "native analytics need platforms.mobile: true",
          params: { rule: "requires:platforms.mobile" },
        });
      }
      if (spec.analytics.web.length > 0 && !spec.platforms.web) {
        ctx.issues.push({
          code: "custom",
          input: spec.analytics.web,
          path: ["analytics", "web"],
          message: "web analytics need platforms.web: true",
          params: { rule: "requires:platforms.web" },
        });
      }
    }),
  );

export type AppSpec = z.infer<typeof AppSpecSchema>;

/**
 * Every spec field a capability `when` selector may read. `validateRegistry`
 * rejects selectors over any other path, so a typo cannot silently select
 * nothing. A test keeps this list in step with the schema.
 */
export const SPEC_SELECTOR_PATHS = [
  "name",
  "displayName",
  "packageScope",
  "preset",
  "platforms.web",
  "platforms.mobile",
  "integrations.sentry",
  "integrations.stripe",
  "integrations.revenuecat",
  "integrations.notifications",
  "integrations.email.provider",
  "integrations.realtime.provider",
  "integrations.storage.provider",
  "analytics.web",
  "analytics.native",
  "dataflare.host",
  "dataflare.project",
  "dataflare.service",
  "forgegraph.enabled",
  "forgegraph.server",
  "forgegraph.previewDomain",
  "forgegraph.productionDomain",
  "saas.collaboration",
  "saas.billing",
  "saas.metering",
  "saas.support",
  "saas.launch",
  "saas.referrals",
  "saas.operatorApis",
  "saas.bootstrap",
  "operatorLane",
  "aiPack",
  "provisionScript",
  "kanbanger.project",
] as const;

export type SpecSelectorPath = (typeof SPEC_SELECTOR_PATHS)[number];

/**
 * Parses and validates spec JSON text. Called on every read; there is no
 * unchecked path from disk to an `AppSpec`. Analytics lists come back sorted
 * so equal choices are equal data.
 */
export function parseSpec(text: string): AppSpec {
  let raw: ReturnType<typeof JSON.parse>;
  try {
    raw = JSON.parse(text);
  } catch (cause) {
    throw new SpecValidationError([
      {
        path: "",
        rule: "json-syntax",
        message: cause instanceof Error ? cause.message : "invalid JSON",
      },
    ]);
  }
  const result = AppSpecSchema.safeParse(raw);
  if (!result.success) {
    throw new SpecValidationError(collectIssues(result.error.issues));
  }
  const spec = result.data;
  return {
    ...spec,
    analytics: {
      web: [...spec.analytics.web].sort(),
      native: [...spec.analytics.native].sort(),
    },
  };
}

/** Re-exported for lock and registry schemas. */
export function repoPath() {
  return z.string().check(
    z.superRefine((value: string, ctx) => {
      const problem = repoPathProblem(value);
      if (problem !== null) {
        ctx.issues.push({
          code: "custom",
          input: value,
          message: problem,
          params: { rule: "path-escape" },
        });
      }
    }),
  );
}
