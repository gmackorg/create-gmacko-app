/**
 * Stub file contents written in place of an absent capability's owned files
 * (`absent.stubs`). Originally the string literals of the scaffolder's
 * prune functions, which are gone: these are the only copy. A test pins
 * each one to the scaffolder's golden output.
 */

/** `apps/web/src/lib/analytics.ts` with analytics pruned. */
export const ANALYTICS_WEB_LIB_STUB = `/**
 * Analytics was pruned at scaffold time (no Dataflare): the same exports as
 * before, every call a no-op. Restore \`packages/analytics\` to
 * send events.
 */
type Props = { readonly [key: string]: string | number | boolean | null };

/** The Worker's analytics event (see src/server/dataflare/capture.ts). */
export type ServerEvent = {
  readonly event: "user_signed_up" | "subscription_activated";
  readonly id: string;
  readonly distinctId: string;
  readonly userId?: string | undefined;
  readonly props: Props;
};

type FlagValue = boolean | string;

export const initAnalytics = (): boolean => false;
export const trackEvent = (_event: string, _props?: Props): void => {};
export const captureEvent = (_event: string, _props?: Props): void => {};
export const identifyUser = (_userId: string, _props?: Props): void => {};
export const resetUser = (): void => {};
export const syncUser = (_userId: string | null): void => {};
export const setAnalyticsConsent = (_granted: boolean): void => {};
export const isFeatureEnabled = (_key: string, defaultValue = false): boolean =>
  defaultValue;
export const getFeatureFlag = (
  _key: string,
  defaultValue?: FlagValue,
): FlagValue | undefined => defaultValue;
export const useFeatureFlag = (
  _key: string,
  defaultValue?: FlagValue,
): FlagValue | undefined => defaultValue;
`;

/** `apps/web/src/providers.tsx` with analytics pruned. */
export const ANALYTICS_WEB_PROVIDERS_STUB = `/**
 * Browser-side providers. Analytics was pruned at scaffold time; add a
 * provider here when one is needed.
 */
import type { ReactNode } from "react";

export function Providers({ children }: { children: ReactNode }) {
  return children;
}
`;

/** `apps/expo/src/lib/analytics.ts` with analytics pruned. */
export const ANALYTICS_NATIVE_LIB_STUB = `/**
 * Analytics was pruned at scaffold time (no Dataflare): the same
 * \`analytics\` surface as before, every call a no-op.
 */
type Props = { readonly [key: string]: string | number | boolean | null };

export const analytics = {
  screen: (_pathname: string): void => {},
  track: (_event: string, _props?: Props): void => {},
  setUser: (_userId: string | null): void => {},
  onAppStateChange: (_state: string): void => {},
};
`;

/** `apps/web/src/server/stripe-webhook.ts` with payments pruned. */
export const STRIPE_WEB_WEBHOOK_STUB = `/**
 * \`POST /api/webhooks/stripe\`: payments were pruned at scaffold time, so the
 * route only acknowledges that no webhook is configured. Restore
 * \`packages/payments\` and its \`constructWebhookEvent\` to verify deliveries.
 */
import type { ServerEvent } from "~/lib/analytics";

/**
 * The idempotency ledger (\`@gmacko/api\`'s \`WebhookEvents\`), as a promise-shaped
 * interface. Declared but unused while payments are pruned, so that
 * \`src/server/runtime.ts\` — which is NOT pruned and imports this type to bind
 * the ledger to the isolate's runtime — still typechecks. Stripe delivers at
 * least once, so a restored handler must dedupe on \`event.id\` before it runs
 * any side effect.
 */
export interface StripeWebhookLedger {
  readonly claim: (event: {
    readonly id: string;
    readonly type: string;
  }) => Promise<"first" | "duplicate" | "retry">;
  readonly complete: (id: string) => Promise<void>;
}

/**
 * The part of a verified Stripe event the route reads. The real handler
 * passes \`Stripe.Event\`; with payments pruned no event is ever passed.
 */
export interface StripeWebhookEvent {
  readonly id: string;
  readonly type: string;
}

export interface StripeWebhookOptions {
  /** \`STRIPE_WEBHOOK_SECRET\`; unset means the endpoint is not configured. */
  readonly secret: string | undefined;
  readonly events?: StripeWebhookLedger | undefined;
  readonly onEvent?:
    | ((event: StripeWebhookEvent) => void | Promise<void>)
    | undefined;
  /** The delivery's analytics event; never sent while payments are pruned. */
  readonly capture?: ((event: ServerEvent) => void | Promise<void>) | undefined;
}

/** The one body this endpoint answers with while payments are pruned. */
type WebhookResponseBody = { readonly error: string };

const json = (status: number, body: WebhookResponseBody): Response =>
  Response.json(body, { status });

export const handleStripeWebhook = async (
  request: Request,
  _options: StripeWebhookOptions,
): Promise<Response> => {
  if (request.method !== "POST") {
    return json(405, { error: "method not allowed" });
  }
  return json(503, { error: "webhook not configured" });
};
`;

/** `apps/web/src/server/storage.ts` with storage pruned. */
export const STORAGE_WEB_HANDLERS_STUB = `/**
 * \`/api/storage\`: file storage was pruned at scaffold time, so the route
 * answers 404 — the same answer \`@gmacko/storage\` gives when the integration
 * is off. Restore \`packages/storage\`, add an \`r2_buckets\` binding named
 * \`BUCKET\` to every scope in wrangler.jsonc, and put the policy back here.
 */

/** Returns the caller's identity, or null to refuse with a 401. */
export type Authorize = (
  request: Request,
) => Promise<{ readonly id: string } | null>;

/** The two fetch handlers \`routes/api.storage.$.ts\` mounts. */
export interface StorageHandlers {
  readonly upload: (request: Request) => Promise<Response>;
  readonly download: (request: Request) => Promise<Response>;
}

const notEnabled = (): Promise<Response> =>
  Promise.resolve(
    Response.json({ error: "storage is not enabled" }, { status: 404 }),
  );

/** The call site passes \`undefined\` once the R2 binding is gone. */
type PrunedBucket = undefined;

export const createStorageHandlers = (
  _bucket: PrunedBucket,
  _authorize: Authorize,
): StorageHandlers => ({ upload: notEnabled, download: notEnabled });
`;

/** Stub contents by stub id (the registry's `stubs` table). */
export const STUBS = {
  "analytics.web.lib": ANALYTICS_WEB_LIB_STUB,
  "analytics.web.providers": ANALYTICS_WEB_PROVIDERS_STUB,
  "analytics.native.lib": ANALYTICS_NATIVE_LIB_STUB,
  "stripe.web.webhook": STRIPE_WEB_WEBHOOK_STUB,
  "storage.web.handlers": STORAGE_WEB_HANDLERS_STUB,
} as const satisfies Readonly<Record<string, string>>;
