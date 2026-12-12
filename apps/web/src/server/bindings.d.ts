/**
 * Secrets and optional vars that are not in wrangler.jsonc (set per stage
 * with `wrangler secret put`, or by emulate's `.env` in development), so
 * `wrangler types` cannot know about them. Everything here is read only by
 * `AppConfig.fromBindings` / `webFromBindings`, the Sentry wrapper and
 * runtime.ts (the `DATAFLARE` service binding).
 */
declare namespace Cloudflare {
  interface Env {
    APP_URL?: string;
    PORTLESS_URL?: string;
    ALLOWED_ORIGINS?: string;
    AUTH_SECRET?: string;
    AUTH_GITHUB_ID?: string;
    AUTH_GITHUB_SECRET?: string;
    AUTH_GOOGLE_ID?: string;
    AUTH_GOOGLE_SECRET?: string;
    AUTH_APPLE_ID?: string;
    AUTH_APPLE_SECRET?: string;
    AUTH_APPLE_BUNDLE_ID?: string;
    AUTH_GITHUB_URL?: string;
    AUTH_GITHUB_API_URL?: string;
    AUTH_GOOGLE_URL?: string;
    AUTH_GOOGLE_TOKEN_URL?: string;
    AUTH_APPLE_URL?: string;
    NATHAN_ISSUER?: string;
    NATHAN_CLIENT_ID?: string;
    NATHAN_CLIENT_SECRET?: string;
    BYPASS_MAGIC_LINK?: string;
    OTEL_EXPORTER_OTLP_ENDPOINT?: string;
    OTEL_EXPORTER_OTLP_HEADERS?: string;
    SENTRY_DSN?: string;
    STRIPE_SECRET_KEY?: string;
    STRIPE_WEBHOOK_SECRET?: string;
    KANBANGER_API_KEY?: string;
    KANBANGER_PROJECT_ID?: string;
    KANBANGER_GRAPHQL_ENDPOINT?: string;
    /** Dataflare collector origin (server capture without a binding; the proxy's target host). */
    DATAFLARE_HOST?: string;
    /** Dataflare project id; unset → no server-side capture. */
    DATAFLARE_PROJECT?: string;
    /**
     * Optional service binding to the Dataflare Worker. Not declared in
     * wrangler.jsonc by default (see .env.example for the snippet); when
     * present, server capture goes through it and `/_glass/*` is proxied.
     */
    DATAFLARE?: Fetcher;
  }
}

/** Injected by Vite (`define`) from apps/web/package.json. */
declare const __APP_VERSION__: string;
