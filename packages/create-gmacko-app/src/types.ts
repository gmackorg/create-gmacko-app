import type { AppSpec } from "@gmacko/foundry";

/**
 * The integration switches the generated app's `packages/config` exposes
 * (`integrations.*`), derived from the spec by `integrationFlags`. Analytics
 * providers are per platform in the spec; the config has one switch each,
 * on when the provider is on for any platform.
 */
// A type alias, not an interface, so it is assignable to `JsonValue`.
export type IntegrationConfig = {
  sentry: boolean;
  /** Dataflare (observe.gmac.io) analytics; capture still needs the app's env. */
  dataflare: boolean;
  forgegraph: boolean;
  stripe: boolean;
  revenuecat: boolean;
  notifications: boolean;
  email: { enabled: boolean; provider: "resend" | "sendgrid" | "none" };
  /**
   * Redis + BullMQ, Node-only. The web app runs on Cloudflare Workers and
   * cannot use it; when enabled the package is kept for a Node service and
   * the scaffolder warns.
   */
  realtime: { enabled: boolean; provider: "redis" | "none" };
  /** Cloudflare R2, through an `r2_buckets` binding on apps/web's Worker. */
  storage: { enabled: boolean; provider: "r2" | "none" };
};

/**
 * `web` is apps/web: TanStack Start + the Effect HTTP API as one Cloudflare
 * Worker on D1. `mobile` is apps/expo.
 */
export type PlatformConfig = AppSpec["platforms"];

/** The config switches a spec selects. */
export function integrationFlags(spec: AppSpec): IntegrationConfig {
  const { integrations, analytics } = spec;
  const any = (provider: "dataflare") =>
    analytics.web.includes(provider) || analytics.native.includes(provider);
  return {
    sentry: integrations.sentry,
    dataflare: any("dataflare"),
    forgegraph: spec.forgegraph.enabled,
    stripe: integrations.stripe,
    revenuecat: integrations.revenuecat,
    notifications: integrations.notifications,
    email: {
      enabled: integrations.email.provider !== "none",
      provider: integrations.email.provider,
    },
    realtime: {
      enabled: integrations.realtime.provider !== "none",
      provider: integrations.realtime.provider,
    },
    storage: {
      enabled: integrations.storage.provider !== "none",
      provider: integrations.storage.provider,
    },
  };
}
