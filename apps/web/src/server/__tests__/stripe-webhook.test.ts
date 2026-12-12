/**
 * The Stripe webhook route: a delivery signed with the endpoint secret is
 * accepted (200, event type echoed); a bad or missing signature, a stale
 * timestamp, or a tampered body is refused with 400 and the secret is never
 * required to be a live one. The signature is computed here the way Stripe
 * computes it: `v1 = HMAC-SHA256(secret, "<timestamp>.<payload>")`.
 *
 * The ledger cases below use a fake `events`; the D1 implementation
 * (`@gmacko/api`'s `WebhookEvents`) has its own suite
 * (`webhook-events.workers.test.ts`) and the cross-delivery behaviour under
 * injected faults is apps/web/fault/stripe-webhook.fault.ts.
 */

import { Background, type WebhookClaim } from "@gmacko/api";
import { Effect, Layer, Logger, ManagedRuntime } from "effect";
import { describe, expect, it } from "vitest";

import type { ServerEvent } from "~/lib/analytics";
import { DataflareCapture } from "../dataflare/capture";
import type { StripeWebhookLedger } from "../stripe-webhook";
import { handleStripeWebhook } from "../stripe-webhook";

/** A ledger that answers `claim` from a script and records `complete` calls. */
const fakeEvents = (
  claims: ReadonlyArray<WebhookClaim>,
): StripeWebhookLedger & { completed: Array<string> } => {
  const completed: Array<string> = [];
  let call = 0;
  return {
    completed,
    claim: async () => claims[call++] ?? "first",
    complete: async (id) => {
      completed.push(id);
    },
  };
};

const SECRET = "whsec_test_signing_secret_for_the_route_spec";

const sign = async (
  payload: string,
  secret: string,
  timestamp = Math.floor(Date.now() / 1000),
): Promise<string> => {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const mac = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(`${timestamp}.${payload}`),
  );
  const hex = Array.from(new Uint8Array(mac), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
  return `t=${timestamp},v1=${hex}`;
};

const event = JSON.stringify({
  id: "evt_test_1",
  object: "event",
  api_version: "2025-01-27.acacia",
  created: 1_756_900_000,
  type: "checkout.session.completed",
  data: { object: { id: "cs_test_1", object: "checkout.session" } },
  livemode: false,
  pending_webhooks: 1,
  request: { id: null, idempotency_key: null },
});

const deliver = (body: string, signature?: string) =>
  new Request("http://localhost/api/webhooks/stripe", {
    method: "POST",
    // An unsigned delivery carries no `stripe-signature` header at all,
    // which is what the 400 case below is about.
    headers: signature
      ? {
          "content-type": "application/json",
          "stripe-signature": signature,
        }
      : { "content-type": "application/json" },
    body,
  });

describe("handleStripeWebhook", () => {
  it("accepts a correctly signed delivery and reports the event type", async () => {
    const seen: Array<[string, string]> = [];
    const response = await handleStripeWebhook(
      deliver(event, await sign(event, SECRET)),
      {
        secret: SECRET,
        onEvent: (verified) => {
          seen.push([verified.type, verified.id]);
        },
      },
    );
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      received: true,
      type: "checkout.session.completed",
    });
    expect(seen).toEqual([["checkout.session.completed", "evt_test_1"]]);
  });

  it("runs the side effect once when Stripe redelivers the same event", async () => {
    const seen: Array<string> = [];
    const events = fakeEvents(["first", "duplicate"]);
    const signature = await sign(event, SECRET);
    for (let delivery = 0; delivery < 2; delivery += 1) {
      const response = await handleStripeWebhook(deliver(event, signature), {
        secret: SECRET,
        events,
        onEvent: (verified) => {
          seen.push(verified.id);
        },
      });
      // Both deliveries are acknowledged: a 5xx would only make Stripe retry.
      expect(response.status).toBe(200);
    }
    expect(seen).toEqual(["evt_test_1"]);
    expect(events.completed).toEqual(["evt_test_1"]);
  });

  it("re-runs a claim whose previous delivery never completed", async () => {
    const seen: Array<string> = [];
    const events = fakeEvents(["retry"]);
    const response = await handleStripeWebhook(
      deliver(event, await sign(event, SECRET)),
      {
        secret: SECRET,
        events,
        onEvent: (verified) => {
          seen.push(verified.id);
        },
      },
    );
    expect(response.status).toBe(200);
    expect(seen).toEqual(["evt_test_1"]);
  });

  it("does not acknowledge a delivery whose ledger write failed", async () => {
    const failing: StripeWebhookLedger = {
      claim: () => Promise.reject(new Error("D1 unavailable")),
      complete: () => Promise.resolve(),
    };
    await expect(
      handleStripeWebhook(deliver(event, await sign(event, SECRET)), {
        secret: SECRET,
        events: failing,
        onEvent: () => {
          throw new Error("the side effect must not run");
        },
      }),
    ).rejects.toThrow("D1 unavailable");
  });

  it("rejects a signature made with another secret", async () => {
    const response = await handleStripeWebhook(
      deliver(event, await sign(event, "whsec_someone_else")),
      { secret: SECRET },
    );
    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({
      error: "invalid signature",
    });
  });

  it("rejects a tampered body, a stale timestamp and a missing header", async () => {
    const signature = await sign(event, SECRET);
    const tampered = await handleStripeWebhook(
      deliver(event.replace("cs_test_1", "cs_test_2"), signature),
      { secret: SECRET },
    );
    expect(tampered.status).toBe(400);

    const stale = await handleStripeWebhook(
      deliver(
        event,
        await sign(event, SECRET, Math.floor(Date.now() / 1000) - 3600),
      ),
      { secret: SECRET },
    );
    expect(stale.status).toBe(400);

    const missing = await handleStripeWebhook(deliver(event), {
      secret: SECRET,
    });
    expect(missing.status).toBe(400);
  });

  it("answers 503 when no secret is configured and 405 for other methods", async () => {
    const unconfigured = await handleStripeWebhook(
      deliver(event, await sign(event, SECRET)),
      { secret: undefined },
    );
    expect(unconfigured.status).toBe(503);

    const get = await handleStripeWebhook(
      new Request("http://localhost/api/webhooks/stripe"),
      { secret: SECRET },
    );
    expect(get.status).toBe(405);
  });
});

/** `data` of a `customer.subscription.*` event, trimmed to what matters. */
interface SubscriptionEventData {
  readonly object: {
    readonly id: string;
    readonly object: "subscription";
    readonly customer: string;
    readonly status: string;
  };
  previous_attributes?: {
    readonly status?: string;
    readonly metadata?: object;
  };
}

/** A `customer.subscription.*` event as Stripe sends it, trimmed to what matters. */
const subscriptionEvent = (
  type: "customer.subscription.created" | "customer.subscription.updated",
  status: string,
  previousAttributes?: { readonly status?: string; readonly metadata?: object },
  id = `evt_${type.split(".").at(-1)}_${status}`,
) => {
  const data: SubscriptionEventData = {
    object: {
      id: "sub_test_1",
      object: "subscription",
      customer: "cus_test_1",
      status,
    },
  };
  if (previousAttributes !== undefined) {
    data.previous_attributes = previousAttributes;
  }
  return JSON.stringify({
    id,
    object: "event",
    api_version: "2025-01-27.acacia",
    created: 1_756_900_000,
    type,
    data,
    livemode: false,
    pending_webhooks: 1,
    request: { id: null, idempotency_key: null },
  });
};

/** Delivers `body` signed, collecting what `capture` receives. */
const deliverCapturing = async (body: string) => {
  const captured: Array<ServerEvent> = [];
  const response = await handleStripeWebhook(
    deliver(body, await sign(body, SECRET)),
    {
      secret: SECRET,
      capture: (event) => {
        captured.push(event);
      },
    },
  );
  return { status: response.status, captured };
};

describe("subscription_activated", () => {
  it("is sent for a subscription created active, with id stripe:<event.id>", async () => {
    const { status, captured } = await deliverCapturing(
      subscriptionEvent(
        "customer.subscription.created",
        "active",
        undefined,
        "evt_sub_1",
      ),
    );
    expect(status).toBe(200);
    expect(captured).toEqual([
      {
        event: "subscription_activated",
        id: "stripe:evt_sub_1",
        distinctId: "cus_test_1",
        props: { transition: "created" },
      },
    ]);
  });

  it("is not sent for a subscription created incomplete", async () => {
    const { status, captured } = await deliverCapturing(
      subscriptionEvent("customer.subscription.created", "incomplete"),
    );
    expect(status).toBe(200);
    expect(captured).toEqual([]);
  });

  it("is not sent for an update that did not change the status", async () => {
    const { captured } = await deliverCapturing(
      subscriptionEvent("customer.subscription.updated", "active", {
        metadata: { plan: "pro" },
      }),
    );
    expect(captured).toEqual([]);
    const { captured: activeToActive } = await deliverCapturing(
      subscriptionEvent("customer.subscription.updated", "active", {
        status: "active",
      }),
    );
    expect(activeToActive).toEqual([]);
  });

  it("is sent for an update from past_due to active", async () => {
    const { status, captured } = await deliverCapturing(
      subscriptionEvent(
        "customer.subscription.updated",
        "active",
        { status: "past_due" },
        "evt_sub_2",
      ),
    );
    expect(status).toBe(200);
    expect(captured).toEqual([
      {
        event: "subscription_activated",
        id: "stripe:evt_sub_2",
        distinctId: "cus_test_1",
        props: { transition: "updated" },
      },
    ]);
  });

  it("acknowledges the delivery and logs one warning when the capture fails", async () => {
    const warnings: Array<ReadonlyArray<unknown>> = [];
    const logger = Logger.make(({ logLevel, message }) => {
      if (logLevel === "Warn") {
        warnings.push(Array.isArray(message) ? message : [message]);
      }
    });
    const runtime = ManagedRuntime.make(
      Layer.mergeAll(
        Background.layerSync,
        DataflareCapture.layer({
          project: "acme",
          host: "https://observe.example",
          fetch: () => Promise.reject(new Error("network down")),
        }),
        Logger.layer([logger]),
      ),
    );
    try {
      const body = subscriptionEvent("customer.subscription.created", "active");
      const response = await handleStripeWebhook(
        deliver(body, await sign(body, SECRET)),
        {
          secret: SECRET,
          capture: (event) =>
            runtime.runPromise(
              Effect.gen(function* () {
                const background = yield* Background;
                const dataflare = yield* DataflareCapture;
                yield* background.run(dataflare.capture(event));
              }),
            ),
        },
      );
      expect(response.status).toBe(200);
    } finally {
      await runtime.dispose();
    }
    expect(warnings).toEqual([
      [
        "dataflare.capture_failed",
        {
          event: "subscription_activated",
          reason: "fetch_failed",
          status: null,
        },
      ],
    ]);
  });

  it("acknowledges the delivery even when the capture function throws", async () => {
    const body = subscriptionEvent("customer.subscription.created", "active");
    const response = await handleStripeWebhook(
      deliver(body, await sign(body, SECRET)),
      {
        secret: SECRET,
        capture: () => Promise.reject(new Error("analytics down")),
      },
    );
    expect(response.status).toBe(200);
  });
});
