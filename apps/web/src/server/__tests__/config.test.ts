/**
 * `fromBindings`: the magic-link bypass is a development-only switch.
 * Anywhere else it must stop the Worker at load, not silently turn into a
 * sign-in bypass.
 */
import { describe, expect, it } from "vitest";

import { fromBindings } from "../config";

// Enough for a strict stage to boot (config.strict.test.ts covers the rest).
const base = {
  AUTH_SECRET: "test-secret-that-is-long-enough-for-better-auth",
  AUTH_GITHUB_ID: "gh-id",
  AUTH_GITHUB_SECRET: "gh-secret",
};

describe("fromBindings", () => {
  it("honours BYPASS_MAGIC_LINK in development", () => {
    for (const value of ["true", "1"]) {
      const config = fromBindings({
        ...base,
        STAGE: "development",
        BYPASS_MAGIC_LINK: value,
      });
      expect(config.stage).toBe("development");
      expect(config.auth.bypassMagicLink).toBe(true);
    }
  });

  it("defaults the bypass to off", () => {
    const config = fromBindings({ ...base, STAGE: "development" });
    expect(config.auth.bypassMagicLink).toBe(false);
    for (const stage of ["preview", "staging", "production"]) {
      expect(
        fromBindings({
          ...base,
          STAGE: stage,
          BYPASS_MAGIC_LINK: "0",
        }).auth.bypassMagicLink,
      ).toBe(false);
    }
  });

  it("fails at load when BYPASS_MAGIC_LINK is set on any other stage", () => {
    for (const stage of ["preview", "staging", "production"]) {
      expect(() =>
        fromBindings({
          ...base,
          STAGE: stage,
          BYPASS_MAGIC_LINK: "true",
        }),
      ).toThrow(
        `BYPASS_MAGIC_LINK is set but STAGE is "${stage}": the magic-link bypass is allowed only when STAGE=development`,
      );
    }
  });

  it("leaves Nathan off unless all three settings are set", () => {
    expect(fromBindings({ ...base, STAGE: "development" }).auth.nathan).toBe(
      undefined,
    );
    expect(() =>
      fromBindings({
        ...base,
        STAGE: "development",
        NATHAN_ISSUER: "https://nathan-stg.gmac.io/api/auth",
      }),
    ).toThrow(/Missing: NATHAN_CLIENT_ID, NATHAN_CLIENT_SECRET/);
    expect(() =>
      fromBindings({
        ...base,
        STAGE: "development",
        NATHAN_ISSUER: "http://nathan-stg.gmac.io/api/auth",
        NATHAN_CLIENT_ID: "n",
        NATHAN_CLIENT_SECRET: "ns",
      }),
    ).toThrow(/https/);
  });

  it("turns feedback on only with both the Kanbanger key and project", () => {
    const key = { KANBANGER_API_KEY: "lin_api_key" };
    const project = { KANBANGER_PROJECT_ID: "project-uuid" };
    expect(fromBindings({ ...base, STAGE: "production" }).feedback).toBe(
      undefined,
    );
    expect(
      fromBindings({ ...base, ...key, STAGE: "production" }).feedback,
    ).toBe(undefined);
    expect(
      fromBindings({ ...base, ...project, STAGE: "production" }).feedback,
    ).toBe(undefined);
    expect(
      fromBindings({ ...base, ...key, ...project, STAGE: "production" })
        .feedback,
    ).toEqual({
      endpoint: "https://tasks.gmac.io/graphql",
      apiKey: "lin_api_key",
      projectId: "project-uuid",
    });
  });

  it("refuses a plain-http Kanbanger endpoint outside development", () => {
    const feedback = {
      KANBANGER_API_KEY: "lin_api_key",
      KANBANGER_PROJECT_ID: "project-uuid",
      KANBANGER_GRAPHQL_ENDPOINT: "http://kanbanger.localhost/graphql",
    };
    expect(
      fromBindings({ ...base, ...feedback, STAGE: "development" }).feedback
        ?.endpoint,
    ).toBe("http://kanbanger.localhost/graphql");
    expect(() =>
      fromBindings({ ...base, ...feedback, STAGE: "staging" }),
    ).toThrow(/KANBANGER_GRAPHQL_ENDPOINT must be https/);
  });

  it("rejects an unknown STAGE", () => {
    expect(() => fromBindings({ ...base, STAGE: "prod" })).toThrow();
  });
});
