import type { AppSpec } from "../spec.js";
import type { TransformDefinition } from "../transform.js";
import { integrationFlags } from "./shared.js";

export const INTEGRATIONS_CONFIG_PATH = "packages/config/src/integrations.ts";

/**
 * `packages/config/src/integrations.ts` for a spec: the scaffolder's
 * `updateIntegrationsConfig` output, byte for byte. Dataflare is on when
 * either platform lists it.
 */
export function renderIntegrationsConfig(spec: AppSpec): string {
  const flags = integrationFlags(spec);
  const saas = spec.saas;
  return `/** The transactional email provider; \`none\` means the app sends no email. */
export type EmailProvider = "resend" | "sendgrid" | "none";
/** The pub/sub + queue backend \`@gmacko/realtime\` talks to. */
export type RealtimeProvider = "redis" | "none";
/** The object store \`@gmacko/storage\` writes to. */
export type StorageProvider = "r2" | "none";

// Each provider-bearing integration is declared through its own contract
// rather than written inline under \`as const\`, which would pin \`provider\` to
// the single literal it is scaffolded with and turn every
// \`provider === "…"\` comparison in this repo into a "no overlap" error.
// \`enabled\` keeps the literal the scaffolder wrote, so a disabled integration
// stays statically disabled for its consumers.

/** How the app sends transactional email. */
interface EmailIntegration {
  readonly enabled: ${flags.email.enabled};
  readonly provider: EmailProvider;
}
/** How the app publishes and subscribes to realtime events. */
interface RealtimeIntegration {
  readonly enabled: ${flags.realtime.enabled};
  readonly provider: RealtimeProvider;
}
/** Where the app stores uploaded files. */
interface StorageIntegration {
  readonly enabled: ${flags.storage.enabled};
  readonly provider: StorageProvider;
}

const email: EmailIntegration = {
  enabled: ${flags.email.enabled},
  provider: "${flags.email.provider}",
};
// Node-only (ioredis + BullMQ): unsupported on the web app, which runs on
// Cloudflare Workers. Enable it only for a Node service on a VPS node; see
// packages/realtime/README.md.
const realtime: RealtimeIntegration = {
  enabled: ${flags.realtime.enabled},
  provider: "${flags.realtime.provider}",
};
const storage: StorageIntegration = {
  enabled: ${flags.storage.enabled},
  provider: "${flags.storage.provider}",
};

export const integrations = {
  sentry: ${flags.sentry},
  // No-ops unless the app id and ingest key are configured.
  preflight: true,
  // Product analytics; Dataflare captures nothing until its env is set.
  dataflare: ${flags.dataflare},
  forgegraph: ${flags.forgegraph},
  stripe: ${flags.stripe},
  revenuecat: ${flags.revenuecat},
  notifications: ${flags.notifications},
  email,
  realtime,
  storage,
  i18n: false,
  openapi: false,
} as const;

export type Integrations = typeof integrations;

export const saasFeatures = {
  collaboration: ${saas.collaboration},
  billing: ${saas.billing},
  metering: ${saas.metering},
  support: ${saas.support},
  launch: ${saas.launch},
  referrals: ${saas.referrals},
  operatorApis: ${saas.operatorApis},
} as const;

export type SaasFeatures = typeof saasFeatures;

export const isSentryEnabled = () => integrations.sentry;
export const isPreflightEnabled = () => integrations.preflight;
export const isDataflareEnabled = () => integrations.dataflare;
export const isStripeEnabled = () => integrations.stripe;
export const isRevenueCatEnabled = () => integrations.revenuecat;
export const isNotificationsEnabled = () => integrations.notifications;
export const isEmailEnabled = () => integrations.email.enabled;
export const isRealtimeEnabled = () => integrations.realtime.enabled;
export const isStorageEnabled = () => integrations.storage.enabled;
export const isI18nEnabled = () => integrations.i18n;
export const isOpenApiEnabled = () => integrations.openapi;
export const isForgeGraphEnabled = () => integrations.forgegraph;
export const isSaasCollaborationEnabled = () => saasFeatures.collaboration;
export const isSaasBillingEnabled = () => saasFeatures.billing;
export const isSaasMeteringEnabled = () => saasFeatures.metering;
export const isSaasSupportEnabled = () => saasFeatures.support;
export const isSaasLaunchEnabled = () => saasFeatures.launch;
export const isSaasReferralsEnabled = () => saasFeatures.referrals;
export const isSaasOperatorApisEnabled = () => saasFeatures.operatorApis;

export const platformPrimitives = {
  featureFlags: {
    enabled: true,
    provider: "local" as const,
  },
  jobs: {
    enabled: true,
    provider: "local" as const,
  },
  rateLimits: {
    enabled: true,
    scopes: ["auth", "contact", "signup", "api-keys", "operator-api"] as const,
  },
  botProtection: {
    enabled: true,
    provider: "local-rate-limit" as const,
  },
  compliance: {
    enabled: true,
    dataExport: true,
    dataDeletion: true,
  },
  emailDelivery: {
    enabled: integrations.email.enabled,
    provider: integrations.email.provider,
    requiredEnv:
      integrations.email.enabled && integrations.email.provider === "resend"
        ? (["RESEND_API_KEY"] as const)
        : ([] as const),
  },
} as const;

export type PlatformPrimitives = typeof platformPrimitives;

export const isEmailDeliveryEnabled = () =>
  platformPrimitives.emailDelivery.enabled;
`;
}

export const integrationsConfig: TransformDefinition = {
  name: "integrations-config",
  phase: "content",
  run(ctx) {
    if (ctx.mode === "remove") return;
    const next = renderIntegrationsConfig(ctx.spec);
    if (
      ctx.app.exists(INTEGRATIONS_CONFIG_PATH) &&
      ctx.app.readText(INTEGRATIONS_CONFIG_PATH) === next
    ) {
      return;
    }
    ctx.app.writeText(INTEGRATIONS_CONFIG_PATH, next);
  },
};
