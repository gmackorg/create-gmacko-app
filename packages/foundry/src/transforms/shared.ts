import * as z from "zod/mini";
import type { AppSpec } from "../spec.js";
import type { TransformContext } from "../transform.js";

/**
 * Helpers shared by the transforms. Everything is derived from the spec, so a
 * transform converges the app on the spec whichever capability ran it.
 */

export const WEB_APP_DIR = "apps/web";
export const MOBILE_APP_DIR = "apps/expo";

/** Defaults today's CLI writes when no ForgeGraph value is given. */
export const FORGEGRAPH_DEFAULTS = {
  server: "https://forge.example.com",
  previewDomain: "change-me.preview.example.com",
  productionDomain: "change-me.example.com",
} as const;

/**
 * The CLI's `IntegrationConfig` as a spec projection: what
 * `packages/config/src/integrations.ts` and the README profile report.
 */
export interface IntegrationFlags {
  readonly sentry: boolean;
  readonly dataflare: boolean;
  readonly forgegraph: boolean;
  readonly stripe: boolean;
  readonly revenuecat: boolean;
  readonly notifications: boolean;
  readonly email: { readonly enabled: boolean; readonly provider: string };
  readonly realtime: { readonly enabled: boolean; readonly provider: string };
  readonly storage: { readonly enabled: boolean; readonly provider: string };
}

export function integrationFlags(spec: AppSpec): IntegrationFlags {
  const anywhere = (provider: "dataflare") =>
    spec.analytics.web.includes(provider) ||
    spec.analytics.native.includes(provider);
  const { email, realtime, storage } = spec.integrations;
  return {
    sentry: spec.integrations.sentry,
    dataflare: anywhere("dataflare"),
    forgegraph: spec.forgegraph.enabled,
    stripe: spec.integrations.stripe,
    revenuecat: spec.integrations.revenuecat,
    notifications: spec.integrations.notifications,
    email: { enabled: email.provider !== "none", provider: email.provider },
    realtime: {
      enabled: realtime.provider !== "none",
      provider: realtime.provider,
    },
    storage: {
      enabled: storage.provider !== "none",
      provider: storage.provider,
    },
  };
}

/** `<app>-web`: the Worker and D1 base name (provision.ts `workerName`). */
export function workerName(appName: string): string {
  return `${appName.replace(/^@[^/]+\//, "").replace(/[^a-z0-9-]/g, "-")}-web`;
}

/**
 * Text a transform inserts is written with the template's names. At create
 * the engine's rename phase renames the whole tree afterwards; add and
 * upgrade insert into an already-renamed app, so the text is rendered first.
 */
export const named = (ctx: TransformContext, text: string): string =>
  ctx.mode === "create" ? text : ctx.render(text);

/** The parts of a package.json the transforms touch; the rest is kept. */
const PackageJsonSchema = z.looseObject({
  scripts: z.optional(z.record(z.string(), z.string())),
});

/** The `.mcp.json` shape Claude Code reads; the rest is kept. */
const McpConfigSchema = z.looseObject({
  mcpServers: z.optional(z.record(z.string(), z.looseObject({}))),
});

export type PackageJson = z.infer<typeof PackageJsonSchema>;
export type McpConfig = z.infer<typeof McpConfigSchema>;

/**
 * Validates, then returns the document as parsed: zod's output puts the
 * known keys first, which would reorder the file when it is written back.
 */
function validated<T>(schema: z.ZodMiniType<T>, text: string): T {
  const value: unknown = JSON.parse(text);
  schema.parse(value);
  // SAFETY: `schema.parse` accepted this exact value; loose objects keep
  // every other key, so the parsed document is a T.
  return value as T;
}

export const parsePackageJson = (text: string): PackageJson =>
  validated(PackageJsonSchema, text);

export const parseMcpConfig = (text: string): McpConfig =>
  validated(McpConfigSchema, text);

/** fs-extra `writeJsonSync(..., { spaces: 2 })` byte for byte. */
export function writeJson(
  ctx: TransformContext,
  path: string,
  value: PackageJson | McpConfig,
): void {
  ctx.app.writeText(path, `${JSON.stringify(value, null, 2)}\n`);
}

/** Copies template files the app is missing, rendered with its names. */
export function restoreFromTemplate(
  ctx: TransformContext,
  paths: readonly string[],
): void {
  for (const path of paths) {
    if (ctx.app.exists(path) || !ctx.template.exists(path)) continue;
    ctx.app.writeText(path, ctx.render(ctx.template.readText(path)));
  }
}

/**
 * The subset of the CLI's `CliOptions` that the ported text builders read,
 * projected from the spec, so their bodies stay verbatim copies of
 * scaffold.ts and their output stays byte-identical.
 */
export interface LegacyOptions {
  readonly appName: string;
  readonly displayName: string;
  readonly platforms: { readonly web: boolean; readonly mobile: boolean };
  readonly integrations: IntegrationFlags;
  readonly saasCollaboration: boolean;
  readonly saasBilling: boolean;
  readonly saasMetering: boolean;
  readonly saasSupport: boolean;
  readonly saasLaunch: boolean;
  readonly saasReferrals: boolean;
  readonly saasOperatorApis: boolean;
  readonly saasBootstrap: boolean;
  readonly operatorLane: boolean;
  readonly includeAi: boolean;
  readonly forgegraphServer: string;
  readonly forgegraphPreviewDomain: string;
  readonly forgegraphProductionDomain: string;
}

export function legacyOptions(spec: AppSpec): LegacyOptions {
  return {
    appName: spec.name,
    displayName: spec.displayName,
    platforms: spec.platforms,
    integrations: integrationFlags(spec),
    saasCollaboration: spec.saas.collaboration,
    saasBilling: spec.saas.billing,
    saasMetering: spec.saas.metering,
    saasSupport: spec.saas.support,
    saasLaunch: spec.saas.launch,
    saasReferrals: spec.saas.referrals,
    saasOperatorApis: spec.saas.operatorApis,
    saasBootstrap: spec.saas.bootstrap,
    operatorLane: spec.operatorLane,
    includeAi: spec.aiPack,
    forgegraphServer: spec.forgegraph.server ?? FORGEGRAPH_DEFAULTS.server,
    forgegraphPreviewDomain:
      spec.forgegraph.previewDomain ?? FORGEGRAPH_DEFAULTS.previewDomain,
    forgegraphProductionDomain:
      spec.forgegraph.productionDomain ?? FORGEGRAPH_DEFAULTS.productionDomain,
  };
}
