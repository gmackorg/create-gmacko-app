import { createFileRoute } from "@tanstack/react-router";
import { Effect } from "effect";

import {
  captureServerEvent,
  runtime,
  stripeWebhookEvents,
  webConfig,
} from "~/server/runtime";
import { handleStripeWebhook } from "~/server/stripe-webhook";

/**
 * Stripe deliveries. More specific than `/api/$`, so it wins over the
 * HttpApi catch-all; verification lives in src/server/stripe-webhook.ts.
 */
export const Route = createFileRoute("/api/webhooks/stripe")({
  server: {
    handlers: {
      POST: ({ request }) =>
        handleStripeWebhook(request, {
          secret: webConfig.stripeWebhookSecret,
          // Stripe delivers at least once; the ledger makes a redelivery a
          // no-op instead of a second `onEvent`.
          events: stripeWebhookEvents,
          onEvent: (event) => {
            void runtime.runPromise(
              Effect.logInfo("stripe webhook received", {
                type: event.type,
                id: event.id,
              }),
            );
          },
          // `subscription_activated` to Dataflare, after the response.
          capture: captureServerEvent,
        }),
    },
  },
});
