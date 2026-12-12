/**
 * The app's `Auth` layer: `@gmacko/auth` options derived from `AppConfig`,
 * built over `Database.plain`. TanStack Start's cookie plugin is added here
 * because it is a framework concern, not an auth-package one.
 */
import { AppConfig, type AppConfigShape } from "@gmacko/api";
import { type AuthOptions, logMagicLink, type MagicLink } from "@gmacko/auth";
import { Auth } from "@gmacko/auth/service";
import { PAIRING_CLIENT_ID } from "@gmacko/config";
import type { Database } from "@gmacko/db";
import { tanstackStartCookies } from "better-auth/tanstack-start";
import { Effect, Layer } from "effect";

/**
 * TODO(Phase 6): deliver through the Resend-backed email service. Until then
 * a magic-link request outside development fails. The recipient is logged as
 * a structured field, never put in the error message: better-auth reports the
 * message to its error sink and it may end up in a response.
 */
const emailNotWired = async (link: MagicLink): Promise<void> => {
  // oxlint-disable-next-line no-console -- TODO(Phase 6): route through the Effect logger once the auth instance is built inside the runtime
  console.error(
    JSON.stringify({
      msg: "magic link not sent: email delivery is not configured",
      email: link.email,
    }),
  );
  throw new Error(
    "magic link email delivery is not configured; set BYPASS_MAGIC_LINK=true in development",
  );
};

export const makeAuthOptions = (
  config: AppConfigShape,
  overrides?: {
    readonly magicLink?: AuthOptions["magicLink"];
    /** `user_signed_up` on a new user row; runtime.ts hands in `DataflareCapture`. */
    readonly captureEvent?: AuthOptions["captureEvent"];
  },
): AuthOptions => ({
  baseUrl: config.auth.baseUrl,
  productionUrl: config.auth.productionUrl,
  secret: config.auth.secret,
  allowedOrigins: config.allowedOrigins,
  github: config.auth.github,
  google: config.auth.google,
  apple: config.auth.apple,
  nathan: config.auth.nathan,
  magicLink: overrides?.magicLink ?? {
    send: config.auth.bypassMagicLink ? logMagicLink : emailNotWired,
  },
  // The mobile app is the one device-grant client (settings' "Pair Mobile
  // Device" QR and the app's pairing screen both present this id).
  deviceClientIds: [PAIRING_CLIENT_ID],
  extraPlugins: [tanstackStartCookies()],
  captureEvent: overrides?.captureEvent,
});

/**
 * The `Auth` layer; `captureEvent` (optional) receives `user_signed_up` once
 * a user row is created. It is a plain function so this layer needs no
 * analytics service of its own: runtime.ts passes one that schedules the
 * send on `Background`.
 */
export const authLayer = (
  captureEvent?: AuthOptions["captureEvent"],
): Layer.Layer<Auth, never, Database | AppConfig> =>
  Layer.unwrap(
    Effect.map(AppConfig, (config) =>
      Auth.layer(makeAuthOptions(config, { captureEvent })),
    ),
  );

export const AuthLive: Layer.Layer<Auth, never, Database | AppConfig> =
  authLayer();
