import type { CapabilityDefinition } from "../capability.js";
import { WEB, workspaceDependency } from "./selectors.js";

/**
 * The web app's Stripe webhook. Without payments the route keeps its path
 * (it is in the generated route tree) and answers 503; its signature test
 * and the CloudFault scenario (with the two helpers only it uses) go. The
 * rest of the fault lane is payment-agnostic and stays.
 */
export const stripeWeb: CapabilityDefinition = {
  id: "stripe.web",
  version: 1,
  description:
    "apps/web's verified Stripe webhook route, its test and its fault scenario.",
  when: { allOf: [WEB, { path: "integrations.stripe", equals: true }] },
  requires: [{ target: "stripe" }, { target: "platform.web" }],
  files: [
    "apps/web/fault/helpers/ledger.ts",
    "apps/web/fault/helpers/stripe.ts",
    "apps/web/fault/stripe-webhook.fault.ts",
    "apps/web/src/server/__tests__/stripe-webhook.test.ts",
    "apps/web/src/server/stripe-webhook.ts",
  ],
  regions: [
    {
      kind: "json",
      file: "apps/web/package.json",
      pointer: workspaceDependency("payments"),
    },
  ],
  absent: {
    retainUnlessPruned: true,
    stubs: [
      {
        path: "apps/web/src/server/stripe-webhook.ts",
        stub: "stripe.web.webhook",
      },
    ],
  },
};
