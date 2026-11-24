import type { CapabilityDefinition } from "../capability.js";

/** Stripe payments: `@gmacko/payments`. */
export const stripe: CapabilityDefinition = {
  id: "stripe",
  version: 1,
  description: "Stripe payments (the @gmacko/payments package).",
  when: { path: "integrations.stripe", equals: true },
  packages: ["packages/payments"],
  secrets: ["STRIPE_SECRET_KEY", "STRIPE_WEBHOOK_SECRET"],
  absent: { retainUnlessPruned: true },
};
