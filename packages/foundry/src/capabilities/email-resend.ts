import type { CapabilityDefinition } from "../capability.js";

/** Resend as the email provider (`platformPrimitives.emailDelivery`). */
export const emailResend: CapabilityDefinition = {
  id: "email.resend",
  version: 1,
  description: "Resend as the transactional email provider.",
  when: { path: "integrations.email.provider", equals: "resend" },
  requires: [{ target: "email" }],
  secrets: ["RESEND_API_KEY"],
  absent: { retainUnlessPruned: true },
};
