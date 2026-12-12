/**
 * Nathan as an upstream OIDC provider, end to end and in process against a
 * local issuer stub (nathan-stub.ts): discovery → `/sign-in/social` →
 * `/callback/nathan` with a nonce-bound RS256 ID token and PKCE.
 *
 * The linking cases are the point: a first Nathan sign-in may attach to an
 * existing local user only on `email_verified === true` from a trusted
 * Nathan; afterwards the account resolves by issuer + `sub`, so an email
 * change at Nathan keeps the account and a second subject that now claims
 * the same email cannot take it over.
 */
import { Database } from "@gmacko/db";
import { account, user } from "@gmacko/db/schema";
import { layerTest } from "@gmacko/db/testing";
import { createAuthClient as createBetterAuthClient } from "better-auth/client";
import { and, eq } from "drizzle-orm";
import { Effect, Layer, ManagedRuntime } from "effect";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { authClientPlugins, signInWithNathan } from "../client";
import type { AuthOptions, MagicLink } from "../index";
import { nathanAccountId, resolveNathanConfig } from "../nathan";
import { Auth } from "../service";
import { signInWithMagicLink, testAuthOptions } from "../testing";
import {
  type NathanClaims,
  type NathanStub,
  startNathanStub,
} from "./nathan-stub";

const baseUrl = "http://localhost:3001";

type Runtime = ManagedRuntime.ManagedRuntime<Auth | Database, never>;

const makeRuntime = (options: AuthOptions): Runtime =>
  ManagedRuntime.make(Layer.provideMerge(Auth.layer(options), layerTest));

interface SignInSocialBody {
  readonly url?: string;
}

const setCookiePair = (response: Response, name: string): string | undefined =>
  response.headers
    .getSetCookie()
    .map((value) => value.split(";")[0] ?? "")
    .find((pair) => pair.startsWith(`${name}=`) && !pair.endsWith("="));

interface NathanSignIn {
  readonly startStatus: number;
  readonly authorizationUrl: string | undefined;
  readonly callbackStatus: number | undefined;
  readonly location: string | null;
  readonly sessionCookie: string | undefined;
}

/** Browser round trip: start, "authenticate at Nathan" as `claims`, call back. */
const nathanSignIn = (
  runtime: Runtime,
  stub: NathanStub,
  claims: NathanClaims,
): Promise<NathanSignIn> =>
  runtime.runPromise(
    Effect.gen(function* () {
      const auth = yield* Auth;
      const started = yield* auth.handler(
        new Request(`${baseUrl}/api/auth/sign-in/social`, {
          method: "POST",
          headers: { "content-type": "application/json", origin: baseUrl },
          body: JSON.stringify({ provider: "nathan", callbackURL: "/welcome" }),
        }),
      );
      const body = yield* Effect.promise(() =>
        started.json<SignInSocialBody>(),
      );
      if (started.status !== 200 || !body.url) {
        return {
          startStatus: started.status,
          authorizationUrl: undefined,
          callbackStatus: undefined,
          location: null,
          sessionCookie: undefined,
        };
      }
      const state = new URL(body.url).searchParams.get("state") ?? "";
      const stateCookie = setCookiePair(started, "better-auth.state") ?? "";
      const code = stub.issueCode(body.url, claims);
      const callback = yield* auth.handler(
        new Request(
          `${baseUrl}/api/auth/callback/nathan?code=${encodeURIComponent(code)}&state=${encodeURIComponent(state)}`,
          { headers: { cookie: stateCookie }, redirect: "manual" },
        ),
      );
      return {
        startStatus: started.status,
        authorizationUrl: body.url,
        callbackStatus: callback.status,
        location: callback.headers.get("location"),
        sessionCookie: setCookiePair(callback, "better-auth.session_token"),
      };
    }),
  );

const sessionUser = (runtime: Runtime, cookie: string | undefined) =>
  runtime.runPromise(
    Effect.flatMap(Auth, (auth) =>
      auth.currentUser(new Headers({ cookie: cookie ?? "" })),
    ),
  );

const nathanAccounts = (runtime: Runtime) =>
  runtime.runPromise(
    Effect.flatMap(Database, ({ db }) =>
      db.select().from(account).where(eq(account.providerId, "nathan")),
    ),
  );

const nathanAccountsOf = (runtime: Runtime, userId: string) =>
  runtime.runPromise(
    Effect.flatMap(Database, ({ db }) =>
      db
        .select()
        .from(account)
        .where(
          and(eq(account.providerId, "nathan"), eq(account.userId, userId)),
        ),
    ),
  );

const userByEmail = (runtime: Runtime, email: string) =>
  runtime.runPromise(
    Effect.map(
      Effect.flatMap(Database, ({ db }) =>
        db.select().from(user).where(eq(user.email, email)),
      ),
      (rows) => rows[0],
    ),
  );

/** A local (magic-link) user with a verified email, as an existing account. */
const localUser = async (
  runtime: Runtime,
  links: Array<MagicLink>,
  email: string,
) => {
  await runtime.runPromise(
    Effect.flatMap(Auth, (auth) =>
      signInWithMagicLink(auth, baseUrl, links, email),
    ),
  );
  const row = await userByEmail(runtime, email);
  if (!row) throw new Error(`no local user for ${email}`);
  expect(row.emailVerified).toBe(true);
  return row;
};

const uniqueEmail = (label: string) =>
  `${label}-${crypto.randomUUID()}@example.com`;
const uniqueSub = () => `nathan-user-${crypto.randomUUID()}`;

describe("resolveNathanConfig", () => {
  it("is undefined when nothing is configured (provider absent)", () => {
    expect(resolveNathanConfig({})).toBeUndefined();
    expect(
      resolveNathanConfig({
        issuer: "",
        clientId: " ",
        clientSecret: undefined,
      }),
    ).toBeUndefined();
  });

  it("throws on a partial configuration, naming what is missing", () => {
    expect(() =>
      resolveNathanConfig({ issuer: "https://id.gmac.io/api/auth" }),
    ).toThrow(
      /partially configured.*Missing: NATHAN_CLIENT_ID, NATHAN_CLIENT_SECRET/,
    );
    expect(() =>
      resolveNathanConfig({ clientId: "id", clientSecret: "secret" }),
    ).toThrow(/Missing: NATHAN_ISSUER/);
  });

  it("requires an https issuer (http only on loopback) and trims a trailing slash", () => {
    const full = { clientId: "id", clientSecret: "secret" };
    expect(() =>
      resolveNathanConfig({ ...full, issuer: "http://id.gmac.io/api/auth" }),
    ).toThrow(/https/);
    expect(() => resolveNathanConfig({ ...full, issuer: "not a url" })).toThrow(
      /not a URL/,
    );
    expect(
      resolveNathanConfig({
        ...full,
        issuer: "https://nathan-stg.gmac.io/api/auth/",
      }),
    ).toEqual({
      issuer: "https://nathan-stg.gmac.io/api/auth",
      clientId: "id",
      clientSecret: "secret",
    });
    expect(
      resolveNathanConfig({ ...full, issuer: "http://127.0.0.1:9999/api/auth" })
        ?.issuer,
    ).toBe("http://127.0.0.1:9999/api/auth");
  });
});

describe("Nathan provider absent when unconfigured", () => {
  const links: Array<MagicLink> = [];
  let runtime: Runtime;
  beforeAll(() => {
    runtime = makeRuntime(testAuthOptions(baseUrl, links));
  });
  afterAll(() => runtime.dispose());

  it("refuses /sign-in/social for nathan", async () => {
    const response = await runtime.runPromise(
      Effect.flatMap(Auth, (auth) =>
        auth.handler(
          new Request(`${baseUrl}/api/auth/sign-in/social`, {
            method: "POST",
            headers: { "content-type": "application/json", origin: baseUrl },
            body: JSON.stringify({ provider: "nathan", callbackURL: "/" }),
          }),
        ),
      ),
    );
    expect(response.status).toBeGreaterThanOrEqual(400);
    const body = await response.text();
    expect(body).not.toContain("authorize");
  });
});

describe("Nathan upstream OIDC (trusted for linking)", () => {
  const links: Array<MagicLink> = [];
  let stub: NathanStub;
  let runtime: Runtime;

  beforeAll(async () => {
    stub = await startNathanStub();
    const nathan = resolveNathanConfig({
      issuer: stub.issuer,
      clientId: stub.clientId,
      clientSecret: stub.clientSecret,
    });
    runtime = makeRuntime({ ...testAuthOptions(baseUrl, links), nathan });
  });

  afterAll(async () => {
    await runtime.dispose();
    await stub.close();
  });

  it("signs a new user in with discovery, PKCE, a nonce and the callback path", async () => {
    const email = uniqueEmail("fresh");
    const sub = uniqueSub();
    const result = await nathanSignIn(runtime, stub, {
      sub,
      email,
      email_verified: true,
      name: "Fresh Nathan",
    });

    expect(result.startStatus).toBe(200);
    const authorize = new URL(result.authorizationUrl ?? "");
    expect(`${authorize.origin}${authorize.pathname}`).toBe(
      `${stub.issuer}/oauth2/authorize`,
    );
    expect(authorize.searchParams.get("client_id")).toBe(stub.clientId);
    expect(authorize.searchParams.get("redirect_uri")).toBe(
      `${baseUrl}/api/auth/callback/nathan`,
    );
    expect(authorize.searchParams.get("scope")?.split(" ").sort()).toEqual([
      "email",
      "openid",
      "profile",
    ]);
    expect(authorize.searchParams.get("code_challenge_method")).toBe("S256");
    expect(authorize.searchParams.get("nonce")).toBeTruthy();

    expect(result.callbackStatus).toBe(302);
    expect(result.location).toBe("/welcome");
    const current = await sessionUser(runtime, result.sessionCookie);
    expect(current?.email).toBe(email);
    expect(current?.name).toBe("Fresh Nathan");

    const rows = await nathanAccountsOf(runtime, current?.id ?? "");
    expect(rows.map((row) => row.accountId)).toEqual([
      nathanAccountId(stub.issuer, sub),
    ]);
    const exchange = stub.tokenRequests.at(-1)?.form;
    expect(exchange?.get("code_verifier")).toBeTruthy();
    expect(exchange?.get("redirect_uri")).toBe(
      `${baseUrl}/api/auth/callback/nathan`,
    );
  });

  it("never links an existing user on an unverified email", async () => {
    const email = uniqueEmail("unverified");
    const local = await localUser(runtime, links, email);

    for (const email_verified of [false, undefined, "true"]) {
      const result = await nathanSignIn(runtime, stub, {
        sub: uniqueSub(),
        email,
        email_verified,
      });
      expect(result.callbackStatus).toBe(302);
      expect(result.location).toContain("error=");
      expect(result.sessionCookie).toBeUndefined();
    }
    expect(await nathanAccountsOf(runtime, local.id)).toHaveLength(0);
  });

  it("links once on a verified email, then resolves by sub after an email change", async () => {
    const email = uniqueEmail("linked");
    const local = await localUser(runtime, links, email);
    const sub = uniqueSub();

    const first = await nathanSignIn(runtime, stub, {
      sub,
      email,
      email_verified: true,
    });
    expect(first.location).toBe("/welcome");
    expect((await sessionUser(runtime, first.sessionCookie))?.id).toBe(
      local.id,
    );
    expect(
      (await nathanAccountsOf(runtime, local.id)).map((row) => row.accountId),
    ).toEqual([nathanAccountId(stub.issuer, sub)]);

    // The user changes their email at Nathan (even to an unverified one):
    // the subject still resolves to the same local user, and the local email
    // is not rewritten.
    const newEmail = uniqueEmail("renamed");
    const again = await nathanSignIn(runtime, stub, {
      sub,
      email: newEmail,
      email_verified: false,
    });
    expect(again.location).toBe("/welcome");
    const current = await sessionUser(runtime, again.sessionCookie);
    expect(current?.id).toBe(local.id);
    expect(current?.email).toBe(email);
    expect(await userByEmail(runtime, newEmail)).toBeUndefined();
    expect(await nathanAccountsOf(runtime, local.id)).toHaveLength(1);
  });

  it("does not let a second subject with the same verified email take the account", async () => {
    const email = uniqueEmail("victim");
    const local = await localUser(runtime, links, email);
    const owner = uniqueSub();
    const linked = await nathanSignIn(runtime, stub, {
      sub: owner,
      email,
      email_verified: true,
    });
    expect((await sessionUser(runtime, linked.sessionCookie))?.id).toBe(
      local.id,
    );

    const intruder = await nathanSignIn(runtime, stub, {
      sub: uniqueSub(),
      email,
      email_verified: true,
    });
    expect(intruder.callbackStatus).toBe(302);
    expect(intruder.location).toContain("error=nathan_account_conflict");
    expect(intruder.sessionCookie).toBeUndefined();
    expect(
      (await nathanAccountsOf(runtime, local.id)).map((row) => row.accountId),
    ).toEqual([nathanAccountId(stub.issuer, owner)]);
  });

  it("rejects an ID token from a different issuer", async () => {
    const before = (await nathanAccounts(runtime)).length;
    const result = await nathanSignIn(runtime, stub, {
      sub: uniqueSub(),
      email: uniqueEmail("foreign"),
      email_verified: true,
      iss: "https://evil.example.com/api/auth",
    });
    expect(result.location).toContain("error=");
    expect(result.sessionCookie).toBeUndefined();
    expect(await nathanAccounts(runtime)).toHaveLength(before);
  });
});

/** What a client posts to sign in or link with a Nathan ID token. */
interface PostedIdTokenBody {
  readonly provider: "nathan";
  readonly idToken: { readonly token: string };
}

/** POSTs an ID-token body to an auth endpoint, optionally as a signed-in user. */
const postAuth = (
  runtime: Runtime,
  path: string,
  body: PostedIdTokenBody,
  cookie?: string,
) => {
  const headers = new Headers({
    "content-type": "application/json",
    origin: baseUrl,
  });
  if (cookie) headers.set("cookie", cookie);
  return runtime.runPromise(
    Effect.flatMap(Auth, (auth) =>
      auth.handler(
        new Request(`${baseUrl}/api/auth${path}`, {
          method: "POST",
          headers,
          body: JSON.stringify(body),
        }),
      ),
    ),
  );
};

describe("Nathan ID tokens posted by a client are refused", () => {
  const links: Array<MagicLink> = [];
  let stub: NathanStub;
  let runtime: Runtime;

  beforeAll(async () => {
    stub = await startNathanStub();
    const nathan = resolveNathanConfig({
      issuer: stub.issuer,
      clientId: stub.clientId,
      clientSecret: stub.clientSecret,
    });
    runtime = makeRuntime({ ...testAuthOptions(baseUrl, links), nathan });
  });

  afterAll(async () => {
    await runtime.dispose();
    await stub.close();
  });

  // better-auth's /link-social idToken branch creates the account without
  // running user.validateUserInfo, so nathanLinkGuard never sees it.
  it("does not let /link-social attach a second, unverified subject", async () => {
    const email = uniqueEmail("linksocial");
    const local = await localUser(runtime, links, email);
    const owner = await nathanSignIn(runtime, stub, {
      sub: uniqueSub(),
      email,
      email_verified: true,
    });
    expect((await sessionUser(runtime, owner.sessionCookie))?.id).toBe(
      local.id,
    );

    const token = stub.mintIdToken({
      sub: uniqueSub(),
      email,
      email_verified: false,
    });
    const response = await postAuth(
      runtime,
      "/link-social",
      { provider: "nathan", idToken: { token } },
      owner.sessionCookie,
    );
    expect(response.status).toBe(400);
    expect(await nathanAccountsOf(runtime, local.id)).toHaveLength(1);
  });

  // The ID-token sign-in checks the nonce only when the client sends one,
  // so any captured Nathan ID token would otherwise buy a session.
  it("does not sign in from a posted ID token without a nonce", async () => {
    const email = uniqueEmail("replay");
    const token = stub.mintIdToken({
      sub: uniqueSub(),
      email,
      email_verified: true,
    });
    const response = await postAuth(runtime, "/sign-in/social", {
      provider: "nathan",
      idToken: { token },
    });
    expect(response.status).toBe(400);
    expect(
      setCookiePair(response, "better-auth.session_token"),
    ).toBeUndefined();
    expect(await userByEmail(runtime, email)).toBeUndefined();
  });

  it("refuses a token response that carries no ID token", async () => {
    const email = uniqueEmail("noidtoken");
    const result = await nathanSignIn(runtime, stub, {
      sub: uniqueSub(),
      email,
      email_verified: true,
      omitIdToken: true,
    });
    expect(result.location).toContain("error=");
    expect(result.sessionCookie).toBeUndefined();
    expect(await userByEmail(runtime, email)).toBeUndefined();
  });
});

describe("Nathan discovery that names a different issuer", () => {
  const links: Array<MagicLink> = [];
  let stub: NathanStub;
  let runtime: Runtime;

  beforeAll(async () => {
    // Discovery and its ID tokens agree with each other (so the JWKS check
    // passes) but not with NATHAN_ISSUER: only the issuer pin can refuse.
    stub = await startNathanStub({
      advertisedIssuer: "https://evil.example.com/api/auth",
    });
    const nathan = resolveNathanConfig({
      issuer: stub.issuer,
      clientId: stub.clientId,
      clientSecret: stub.clientSecret,
    });
    runtime = makeRuntime({ ...testAuthOptions(baseUrl, links), nathan });
  });

  afterAll(async () => {
    await runtime.dispose();
    await stub.close();
  });

  it("refuses the sign-in", async () => {
    const email = uniqueEmail("advertised");
    const result = await nathanSignIn(runtime, stub, {
      sub: uniqueSub(),
      email,
      email_verified: true,
    });
    expect(result.location).toContain("error=");
    expect(result.sessionCookie).toBeUndefined();
    expect(await userByEmail(runtime, email)).toBeUndefined();
  });
});

describe("Nathan upstream OIDC (linkExistingUsers: false)", () => {
  const links: Array<MagicLink> = [];
  let stub: NathanStub;
  let runtime: Runtime;

  beforeAll(async () => {
    stub = await startNathanStub();
    const nathan = resolveNathanConfig({
      issuer: stub.issuer,
      clientId: stub.clientId,
      clientSecret: stub.clientSecret,
    });
    if (!nathan) throw new Error("nathan config expected");
    runtime = makeRuntime({
      ...testAuthOptions(baseUrl, links),
      nathan: { ...nathan, linkExistingUsers: false },
    });
  });

  afterAll(async () => {
    await runtime.dispose();
    await stub.close();
  });

  it("refuses to link even a verified email when nathan is not a trusted provider", async () => {
    const email = uniqueEmail("untrusted");
    const local = await localUser(runtime, links, email);
    const result = await nathanSignIn(runtime, stub, {
      sub: uniqueSub(),
      email,
      email_verified: true,
    });
    expect(result.location).toContain("error=nathan_linking_disabled");
    expect(result.sessionCookie).toBeUndefined();
    expect(await nathanAccountsOf(runtime, local.id)).toHaveLength(0);
  });
});

describe("signInWithNathan (client helper)", () => {
  const links: Array<MagicLink> = [];
  let stub: NathanStub;
  let runtime: Runtime;

  beforeAll(async () => {
    stub = await startNathanStub();
    const nathan = resolveNathanConfig({
      issuer: stub.issuer,
      clientId: stub.clientId,
      clientSecret: stub.clientSecret,
    });
    runtime = makeRuntime({ ...testAuthOptions(baseUrl, links), nathan });
  });

  afterAll(async () => {
    await runtime.dispose();
    await stub.close();
  });

  it("drives /sign-in/social for nathan through the package's client plugins", async () => {
    const client = createBetterAuthClient({
      baseURL: `${baseUrl}/api/auth`,
      plugins: authClientPlugins(),
      fetchOptions: {
        customFetchImpl: (input, init) => {
          const request = new Request(input, init);
          request.headers.set("origin", baseUrl);
          return runtime.runPromise(
            Effect.flatMap(Auth, (auth) => auth.handler(request)),
          );
        },
      },
    });
    const { data, error } = await signInWithNathan(client, {
      callbackURL: "/welcome",
      disableRedirect: true,
    });
    expect(error).toBeNull();
    const url = new URL(data?.url ?? "");
    expect(`${url.origin}${url.pathname}`).toBe(
      `${stub.issuer}/oauth2/authorize`,
    );
    expect(url.searchParams.get("redirect_uri")).toBe(
      `${baseUrl}/api/auth/callback/nathan`,
    );
  });
});
