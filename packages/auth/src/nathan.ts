/**
 * Nathan as an optional upstream OIDC provider.
 *
 * The app keeps its own better-auth instance, sessions, `expo()`,
 * `bearer()`, device pairing, `oAuthProxy` and MCP OAuth server; Nathan is
 * one more generic OAuth provider (`providerId: "nathan"`) whose endpoints
 * come from OIDC discovery. It is built only when the issuer, client id and
 * client secret are all configured (`resolveNathanConfig`).
 *
 * Account linking is the part that needs care. better-auth 1.7's implicit
 * linking rule (oauth2/link-account.mjs) refuses a link only when the
 * provider is *neither* trusted *nor* asserts a verified email, so a trusted
 * provider links on an unverified email and an untrusted one links on a
 * verified email. `nathanLinkGuard` tightens that to "trusted AND
 * `email_verified === true`", and refuses to attach a second Nathan subject
 * from the same issuer to a user who already has one. Once linked, sign-ins
 * resolve by the stored account id (issuer + `sub`), never by email.
 */
import type { BetterAuthOptions } from "better-auth";
import { APIError, createAuthMiddleware } from "better-auth/api";
import type {
  GenericOAuthConfig,
  GenericOAuthUserInfo,
} from "better-auth/plugins/generic-oauth";
import { Option, Schema } from "effect";

export const NATHAN_PROVIDER_ID = "nathan";

export interface NathanOptions {
  /**
   * The issuer exactly as Nathan advertises it, e.g.
   * `https://id.gmac.io/api/auth`. Discovery is read from
   * `${issuer}/.well-known/openid-configuration`.
   */
  readonly issuer: string;
  readonly clientId: string;
  readonly clientSecret: string;
  /**
   * Let a first Nathan sign-in attach to an existing local user with the
   * same email (when Nathan asserts `email_verified: true`). Puts "nathan"
   * in better-auth's `accountLinking.trustedProviders`. Default `true`;
   * `false` means a colliding email is refused rather than linked.
   */
  readonly linkExistingUsers?: boolean | undefined;
}

/** The three settings as the app reads them; any may be unset. */
export interface NathanSettings {
  readonly issuer?: string | undefined;
  readonly clientId?: string | undefined;
  readonly clientSecret?: string | undefined;
}

const LOOPBACK_HOSTS: ReadonlySet<string> = new Set([
  "localhost",
  "127.0.0.1",
  "[::1]",
]);

const isSet = (value: string | undefined): value is string =>
  value !== undefined && value.trim().length > 0;

/**
 * `undefined` when none of NATHAN_ISSUER / NATHAN_CLIENT_ID /
 * NATHAN_CLIENT_SECRET is set (the provider is simply absent); throws when
 * only some are, or when the issuer is not an https URL (plain http is
 * accepted for loopback hosts only, for local stubs).
 */
export const resolveNathanConfig = (
  settings: NathanSettings,
): NathanOptions | undefined => {
  const entries = [
    ["NATHAN_ISSUER", settings.issuer],
    ["NATHAN_CLIENT_ID", settings.clientId],
    ["NATHAN_CLIENT_SECRET", settings.clientSecret],
  ] as const;
  const missing = entries.filter(([, value]) => !isSet(value));
  if (missing.length === entries.length) return undefined;
  if (missing.length > 0) {
    throw new Error(
      `Nathan sign-in is partially configured: set all of NATHAN_ISSUER, NATHAN_CLIENT_ID and NATHAN_CLIENT_SECRET, or none. Missing: ${missing.map(([name]) => name).join(", ")}.`,
    );
  }
  // All three are set (checked above); narrowing through the tuple is lost.
  const issuer = (settings.issuer ?? "").trim().replace(/\/+$/, "");
  let url: URL;
  try {
    url = new URL(issuer);
  } catch {
    throw new Error(`NATHAN_ISSUER is not a URL: "${issuer}".`);
  }
  const loopback = LOOPBACK_HOSTS.has(url.hostname);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) {
    throw new Error(
      `NATHAN_ISSUER must be an https URL (http only for localhost): "${issuer}".`,
    );
  }
  if (url.search || url.hash) {
    throw new Error(
      `NATHAN_ISSUER must not carry a query or fragment: "${issuer}".`,
    );
  }
  return {
    issuer,
    clientId: (settings.clientId ?? "").trim(),
    clientSecret: (settings.clientSecret ?? "").trim(),
  };
};

/**
 * The stored `account.accountId` for a Nathan identity: the issuer and the
 * subject, so a subject from a different Nathan deployment (staging vs.
 * production, or a re-pointed NATHAN_ISSUER) can never resolve to an
 * account another issuer created. An OIDC issuer has no fragment, so `#`
 * separates the two unambiguously.
 */
export const nathanAccountId = (issuer: string, subject: string): string =>
  `${issuer}#${subject}`;

const issuerOfAccountId = (accountId: string): string =>
  accountId.slice(0, accountId.indexOf("#"));

/** The claims the account key is built from, decoded rather than asserted. */
const SubjectClaims = Schema.Struct({
  sub: Schema.NonEmptyString,
  iss: Schema.optional(Schema.String),
});
const decodeSubjectClaims = Schema.decodeUnknownOption(SubjectClaims);
const decodeUserId = Schema.decodeUnknownOption(Schema.NonEmptyString);

/**
 * The genericOAuth entry: discovery, PKCE, `openid email profile`, ID tokens
 * verified against the discovery JWKS (nonce-bound), and the account keyed
 * on issuer + `sub` rather than whatever field the discovery heuristics pick.
 */
export const nathanProviderConfig = (
  options: NathanOptions,
): GenericOAuthConfig => ({
  providerId: NATHAN_PROVIDER_ID,
  name: "Nathan",
  clientId: options.clientId,
  clientSecret: options.clientSecret,
  discoveryUrl: `${options.issuer}/.well-known/openid-configuration`,
  scopes: ["openid", "email", "profile"],
  pkce: true,
  // Nathan is OIDC: refuse to run without a discovery JWKS to verify ID
  // tokens against (the provider is then skipped and retried on request).
  // This alone does not demand an ID token in the token response;
  // `accountSubject` below does.
  requireIdTokenVerification: true,
  accountSubject: ({ tokens, profile }) => {
    // Without an ID token better-auth skips signature and nonce checks and
    // trusts userinfo alone (which carries no `iss` to pin). Nathan always
    // returns one for the `openid` scope, so its absence is refused.
    if (!tokens.idToken) throw new Error("Nathan returned no ID token");
    const claims = decodeSubjectClaims(profile);
    if (Option.isNone(claims)) throw new Error("Nathan profile has no subject");
    // better-auth verifies the ID token against the issuer the discovery
    // document names, but never compares that with the configured one; pin
    // it here. (The userinfo fallback carries no `iss`; it is fetched from
    // the discovered endpoint with the token that issuer handed out.)
    const { sub, iss } = claims.value;
    if (iss !== undefined && iss !== options.issuer) {
      throw new Error("Nathan profile issuer does not match NATHAN_ISSUER");
    }
    return nathanAccountId(options.issuer, sub);
  },
  // Only a literal boolean `true` counts: a string "true", a missing claim
  // or anything else is unverified. better-auth's default copies the raw
  // claim, and its linking check is a truthiness test.
  mapProfileToUser: (profile: GenericOAuthUserInfo) => ({
    emailVerified: profile.email_verified === true,
  }),
  // A Nathan email change must not rewrite the local user's email on
  // sign-in (the default, made explicit): identity is the subject.
  overrideUserInfo: false,
});

type ValidateUserInfo = NonNullable<
  NonNullable<BetterAuthOptions["user"]>["validateUserInfo"]
>;

/**
 * better-auth's `user.validateUserInfo` gate, scoped to Nathan link
 * attempts (implicit first sign-in and explicit `linkSocial`). It runs after
 * better-auth's own rule and adds what that rule lacks:
 *
 * - `email_verified` must be literally `true` (better-auth lets a trusted
 *   provider link on an unverified email);
 * - "nathan" must be a trusted provider (better-auth lets an untrusted
 *   provider link on a verified email);
 * - the user must not already hold a different subject from the same
 *   issuer, so a second Nathan identity that now asserts the same email
 *   cannot attach itself to the account.
 *
 * Everything else (other providers, new users, returning sign-ins, which
 * better-auth resolves by the stored account id) passes through.
 */
export const nathanLinkGuard =
  (options: NathanOptions): ValidateUserInfo =>
  async ({ user, source }, ctx) => {
    if (
      source.method !== "oauth" ||
      source.oauth?.providerId !== NATHAN_PROVIDER_ID ||
      source.action !== "link-account"
    ) {
      return;
    }
    if (user.emailVerified !== true) {
      return {
        error: "nathan_email_not_verified",
        errorDescription:
          "Nathan did not confirm this email address, so it cannot be linked to an existing account.",
      };
    }
    if (!ctx.context.trustedProviders.includes(NATHAN_PROVIDER_ID)) {
      return {
        error: "nathan_linking_disabled",
        errorDescription:
          "An account with this email already exists. Sign in to it first, then link Nathan.",
      };
    }
    const claims = decodeSubjectClaims(source.oauth.profile);
    const userId = decodeUserId(user.id);
    if (Option.isNone(claims) || Option.isNone(userId)) {
      return { error: "nathan_link_unresolved" };
    }
    const incoming = nathanAccountId(options.issuer, claims.value.sub);
    const accounts = await ctx.context.internalAdapter.findAccounts(
      userId.value,
    );
    const conflicting = accounts.some(
      (existing) =>
        existing.providerId === NATHAN_PROVIDER_ID &&
        existing.accountId !== incoming &&
        issuerOfAccountId(existing.accountId) === options.issuer,
    );
    if (conflicting) {
      return {
        error: "nathan_account_conflict",
        errorDescription:
          "This account is already linked to a different Nathan identity.",
      };
    }
    return;
  };

/**
 * Nathan sign-in and linking go through the redirect flow only. better-auth
 * also accepts an ID token posted by the client to `/sign-in/social` and
 * `/link-social`, and on those paths:
 *
 * - `/link-social` creates the account without calling
 *   `user.validateUserInfo`, so `nathanLinkGuard` never runs (a trusted
 *   Nathan would link an unverified email or a second subject);
 * - the nonce is checked only when the client sends one, so any captured
 *   Nathan ID token for this client buys a session until it expires.
 *
 * This `hooks.before` refuses both for provider "nathan" before the
 * endpoint runs. Other providers are untouched.
 */
/** A `/sign-in/social` or `/link-social` body naming Nathan with an ID token. */
const PostedNathanIdToken = Schema.Struct({
  provider: Schema.Literal(NATHAN_PROVIDER_ID),
  idToken: Schema.Struct({ token: Schema.String }),
});
const decodePostedNathanIdToken =
  Schema.decodeUnknownOption(PostedNathanIdToken);

export const nathanRejectPostedIdTokens = createAuthMiddleware(async (ctx) => {
  if (ctx.path !== "/sign-in/social" && ctx.path !== "/link-social") return;
  if (Option.isSome(decodePostedNathanIdToken(ctx.body))) {
    throw new APIError("BAD_REQUEST", {
      code: "NATHAN_ID_TOKEN_NOT_ACCEPTED",
      message:
        "Nathan sign-in uses the redirect flow; posted ID tokens are not accepted.",
    });
  }
});
