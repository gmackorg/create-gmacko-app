/**
 * `fromBindings` is permissive in development (a bare checkout boots with
 * wrangler.jsonc vars only) and strict in staging/production: the auth
 * secret and at least one OAuth provider pair must be present, plus the
 * Stripe secrets when the Stripe feature is on. A missing key stops the
 * Worker at load with the full list, not on the first sign-in.
 */
import { describe, expect, it } from "vitest";

import { fromBindings } from "../config";

const github = {
  AUTH_GITHUB_ID: "gh-id",
  AUTH_GITHUB_SECRET: "gh-secret",
};
const secret = { AUTH_SECRET: "a-secret-that-is-long-enough-for-better-auth" };

describe("fromBindings: required secrets per stage", () => {
  it("development boots with nothing but STAGE", () => {
    const config = fromBindings({ STAGE: "development" });
    expect(config.stage).toBe("development");
    expect(config.auth.secret).toBeUndefined();
  });

  it("preview is as permissive as development", () => {
    expect(() => fromBindings({ STAGE: "preview" })).not.toThrow();
  });

  for (const stage of ["staging", "production"] as const) {
    it(`${stage} lists every missing key in one error`, () => {
      expect(() => fromBindings({ STAGE: stage })).toThrow(
        /STAGE is "(staging|production)".*missing: AUTH_SECRET, one OAuth provider pair/s,
      );
      expect(() => fromBindings({ STAGE: stage, ...secret })).toThrow(
        /one OAuth provider pair \(AUTH_GITHUB_ID\+AUTH_GITHUB_SECRET, AUTH_GOOGLE_ID\+AUTH_GOOGLE_SECRET, AUTH_APPLE_ID\+AUTH_APPLE_SECRET or NATHAN_ISSUER\+NATHAN_CLIENT_ID\+NATHAN_CLIENT_SECRET\)/,
      );
      // Whitespace-only Nathan settings are no provider: resolveNathanConfig
      // trims them to nothing, so they must not satisfy the strict check.
      expect(() =>
        fromBindings({
          STAGE: stage,
          ...secret,
          NATHAN_ISSUER: " ",
          NATHAN_CLIENT_ID: " ",
          NATHAN_CLIENT_SECRET: " ",
        }),
      ).toThrow(/one OAuth provider pair/);
      // Half a pair is not a provider.
      expect(() =>
        fromBindings({ STAGE: stage, ...secret, AUTH_GOOGLE_ID: "g" }),
      ).toThrow(/one OAuth provider pair/);
      // Nathan without its secret is not a provider either (and is refused
      // as a partial configuration).
      expect(() =>
        fromBindings({
          STAGE: stage,
          ...secret,
          ...github,
          NATHAN_ISSUER: "https://id.gmac.io/api/auth",
          NATHAN_CLIENT_ID: "n",
        }),
      ).toThrow(/Nathan sign-in is partially configured.*NATHAN_CLIENT_SECRET/);
      // The fix is named.
      expect(() => fromBindings({ STAGE: stage })).toThrow(
        `pnpm secrets:push --stage ${stage}`,
      );
    });

    it(`${stage} boots with the secret and one provider`, () => {
      expect(() =>
        fromBindings({ STAGE: stage, ...secret, ...github }),
      ).not.toThrow();
      expect(() =>
        fromBindings({
          STAGE: stage,
          ...secret,
          AUTH_GOOGLE_ID: "g",
          AUTH_GOOGLE_SECRET: "gs",
        }),
      ).not.toThrow();
      expect(() =>
        fromBindings({
          STAGE: stage,
          ...secret,
          AUTH_APPLE_ID: "a",
          AUTH_APPLE_SECRET: "as",
        }),
      ).not.toThrow();
      const nathanOnly = fromBindings({
        STAGE: stage,
        ...secret,
        NATHAN_ISSUER: "https://id.gmac.io/api/auth/",
        NATHAN_CLIENT_ID: "n",
        NATHAN_CLIENT_SECRET: "ns",
      });
      expect(nathanOnly.auth.nathan).toEqual({
        issuer: "https://id.gmac.io/api/auth",
        clientId: "n",
        clientSecret: "ns",
      });
    });

    it(`${stage} requires the Stripe secrets only when the Stripe feature is on`, () => {
      const bindings = { STAGE: stage, ...secret, ...github };
      expect(() =>
        fromBindings(bindings, { features: { stripe: false } }),
      ).not.toThrow();
      expect(() =>
        fromBindings(bindings, { features: { stripe: true } }),
      ).toThrow(/missing: STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET/);
      expect(() =>
        fromBindings(
          {
            ...bindings,
            STRIPE_SECRET_KEY: "sk_test_x",
            STRIPE_WEBHOOK_SECRET: "whsec_x",
          },
          { features: { stripe: true } },
        ),
      ).not.toThrow();
      expect(
        fromBindings(
          {
            ...bindings,
            STRIPE_SECRET_KEY: "sk_test_x",
            STRIPE_WEBHOOK_SECRET: "whsec_x",
          },
          { features: { stripe: true } },
        ).features.stripe,
      ).toBe(true);
    });
  }
});
