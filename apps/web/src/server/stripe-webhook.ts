/**
 * `POST /api/webhooks/stripe`: verifies the delivery's signature with the
 * signing secret, dedupes it on `event.id`, and acknowledges it. The event is
 * logged by type; the template ships no billing side effects (those arrive
 * with the billing layer), so a verified event is a 200 `{ received: true,
 * type }`. The one thing it does with an event is analytics: a subscription
 * that became active is a `subscription_activated` event
 * (`subscriptionActivatedEvent`), sent through `options.capture`, which can
 * never fail the delivery.
 *
 * Verification says the delivery is genuine; it does not say it is new.
 * Stripe delivers webhooks at least once, so `options.events` (the D1 ledger
 * in stripe-webhook-events.ts) decides whether this delivery owns the side
 * effect. Without it `onEvent` runs once per delivery, which is only correct
 * for a handler that has no side effects to duplicate.
 *
 * Pure over its inputs so the route (src/routes/api.webhooks.stripe.ts) is
 * a one-liner, the signature check has a unit test with a signed fixture,
 * and apps/web/fault/stripe-webhook.fault.ts can drive it under injected
 * delivery and D1 faults.
 */
import {
  constructWebhookEvent,
  type Stripe,
  WebhookSignatureError,
} from "@gmacko/payments";

import type { ServerEvent } from "~/lib/analytics";

/**
 * The promise-shaped view of `@gmacko/api`'s `WebhookEvents` ledger, so this
 * module stays a plain fetch handler (the route is not an Effect handler).
 * runtime.ts binds it to the isolate's runtime.
 */
export interface StripeWebhookLedger {
  readonly claim: (event: {
    readonly id: string;
    readonly type: string;
  }) => Promise<"first" | "duplicate" | "retry">;
  readonly complete: (id: string) => Promise<void>;
}

export interface StripeWebhookOptions {
  /** `STRIPE_WEBHOOK_SECRET`; unset means the endpoint is not configured. */
  readonly secret: string | undefined;
  /**
   * The event-id ledger that makes redelivery a no-op. Omitting it accepts
   * that `onEvent` runs once per *delivery*, not once per event.
   */
  readonly events?: StripeWebhookLedger | undefined;
  /** The verified event, once per claimed delivery. */
  readonly onEvent?:
    | ((event: Stripe.Event) => void | Promise<void>)
    | undefined;
  /**
   * Sends the delivery's analytics event, if it has one. Best effort: a
   * throw or a rejection is swallowed, the delivery is still acknowledged.
   * runtime.ts passes `DataflareCapture` scheduled on `Background`.
   */
  readonly capture?: ((event: ServerEvent) => void | Promise<void>) | undefined;
}

const customerId = (subscription: Stripe.Subscription): string =>
  // oxlint-disable-next-line anti-slop/no-runtime-typeof -- `customer` is Stripe's own expandable-field union (id | object), already parsed by `constructWebhookEvent`; a webhook payload carries the id, an expanded fetch the object.
  typeof subscription.customer === "string"
    ? subscription.customer
    : subscription.customer.id;

/**
 * `subscription_activated` for a subscription that just became active, with
 * the deterministic id `stripe:<event.id>` (a redelivery sends the same id):
 *
 * - `customer.subscription.created` whose status is `active`;
 * - `customer.subscription.updated` whose status is `active` now AND whose
 *   `previous_attributes.status` says it was something else. An update that
 *   did not touch the status (a renewal, a metadata edit) is not one.
 *
 * Anything else (incl. a created `incomplete`/`trialing`) is `null`. The
 * person is the Stripe customer id: opaque, never an email.
 */
export const subscriptionActivatedEvent = (
  event: Stripe.Event,
): ServerEvent | null => {
  if (event.type === "customer.subscription.created") {
    const subscription = event.data.object;
    if (subscription.status !== "active") return null;
    return {
      event: "subscription_activated",
      id: `stripe:${event.id}`,
      distinctId: customerId(subscription),
      props: { transition: "created" },
    };
  }
  if (event.type === "customer.subscription.updated") {
    const subscription = event.data.object;
    const previous = event.data.previous_attributes?.status;
    if (
      subscription.status !== "active" ||
      previous === undefined ||
      previous === "active"
    ) {
      return null;
    }
    return {
      event: "subscription_activated",
      id: `stripe:${event.id}`,
      distinctId: customerId(subscription),
      props: { transition: "updated" },
    };
  }
  return null;
};

const captureQuietly = async (
  capture: StripeWebhookOptions["capture"],
  event: Stripe.Event,
): Promise<void> => {
  const analytics = capture ? subscriptionActivatedEvent(event) : null;
  if (!capture || !analytics) return;
  try {
    await capture(analytics);
  } catch {
    // Analytics never decides whether Stripe redelivers.
  }
};

/** The three bodies this endpoint answers with. */
type WebhookResponseBody =
  | { readonly error: string }
  | { readonly received: true; readonly type: string };

const json = (status: number, body: WebhookResponseBody): Response =>
  Response.json(body, { status });

export const handleStripeWebhook = async (
  request: Request,
  options: StripeWebhookOptions,
): Promise<Response> => {
  if (request.method !== "POST") {
    return json(405, { error: "method not allowed" });
  }
  if (!options.secret) {
    return json(503, { error: "webhook not configured" });
  }
  const payload = await request.text();
  let event: Stripe.Event;
  try {
    event = await constructWebhookEvent(
      payload,
      request.headers.get("stripe-signature"),
      options.secret,
    );
  } catch (error) {
    if (error instanceof WebhookSignatureError) {
      return json(400, { error: "invalid signature" });
    }
    throw error;
  }
  // A ledger failure must not be acknowledged: an unhandled rejection is a
  // 500, and Stripe redelivers. Acknowledging it would drop the event.
  const claim = options.events
    ? await options.events.claim({ id: event.id, type: event.type })
    : "first";
  if (claim === "duplicate") {
    return json(200, { received: true, type: event.type });
  }
  await options.onEvent?.(event);
  await captureQuietly(options.capture, event);
  await options.events?.complete(event.id);
  return json(200, { received: true, type: event.type });
};
