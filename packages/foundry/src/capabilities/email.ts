import type { CapabilityDefinition } from "../capability.js";

/** Transactional email (Resend or SendGrid): `@gmacko/email`. */
export const email: CapabilityDefinition = {
  id: "email",
  version: 1,
  description: "Transactional email (the @gmacko/email package).",
  when: { path: "integrations.email.provider", in: ["resend", "sendgrid"] },
  packages: ["packages/email"],
  absent: { retainUnlessPruned: true },
};
