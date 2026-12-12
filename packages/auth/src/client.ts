/**
 * Framework-agnostic better-auth client. Apps wrap it with their framework
 * entry (`better-auth/react`) and reuse `authClientPlugins` so the plugin set
 * stays in one place.
 *
 * GitHub and Google are registered server-side through the generic OAuth
 * plugin, which since better-auth 1.7 makes them ordinary social providers:
 * sign in with `signIn.social({ provider: "github" })`. There is no separate
 * `genericOAuthClient` / `signIn.oauth2` (still true in 1.7.14), and the
 * callback is `/api/auth/callback/<id>`, not `/oauth2/callback/<id>`.
 * Nathan, when the server configures it, is the same: `signInWithNathan`.
 */
import { createAuthClient as createBetterAuthClient } from "better-auth/client";
import {
  deviceAuthorizationClient,
  magicLinkClient,
} from "better-auth/client/plugins";

import { NATHAN_PROVIDER_ID } from "./nathan";

/** Magic link, plus the device grant (`authClient.device.*`) behind mobile pairing. */
export const authClientPlugins = () => [
  magicLinkClient(),
  deviceAuthorizationClient(),
];

/**
 * `baseURL` is always passed, `undefined` included: the client resolves it
 * with `getBaseURL(options?.baseURL, …) ?? resolvePublicAuthUrl(…) ?? "/api/auth"`,
 * which reads an absent key and an explicit `undefined` identically, so
 * omitting it would only hide the field from the signature.
 */
export const createAuthClient = (options?: {
  readonly baseURL?: string | undefined;
}) =>
  createBetterAuthClient({
    baseURL: options?.baseURL,
    plugins: authClientPlugins(),
  });

export type AuthClient = ReturnType<typeof createAuthClient>;

export interface NathanSignInOptions {
  /** Where to land after sign-in; relative, or an origin the server trusts. */
  readonly callbackURL?: string | undefined;
  /** Where to land when sign-in fails (`?error=<code>` is appended). */
  readonly errorCallbackURL?: string | undefined;
  /** Where a first sign-in that created the user lands; defaults to `callbackURL`. */
  readonly newUserCallbackURL?: string | undefined;
  /** Return the Nathan URL instead of navigating to it (tests, custom flows). */
  readonly disableRedirect?: boolean | undefined;
}

/**
 * Starts a Nathan sign-in on any better-auth client: the web one from
 * `createAuthClient` or the Expo one (whose `expoClient` plugin opens the
 * browser and turns `callbackURL` into an app deep link). Typed structurally
 * so both clients, built from different `better-auth` copies, fit.
 */
export const signInWithNathan = <Result>(
  client: {
    readonly signIn: {
      readonly social: (
        input: { provider: string } & NathanSignInOptions,
      ) => Result;
    };
  },
  options: NathanSignInOptions = {},
): Result => client.signIn.social({ provider: NATHAN_PROVIDER_ID, ...options });
