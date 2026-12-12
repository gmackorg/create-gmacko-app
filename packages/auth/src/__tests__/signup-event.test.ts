/**
 * `AuthOptions.captureEvent`: a new user row produces exactly one
 * `user_signed_up` event with the id `signup:<userId>`, through the function
 * the app injects; signing in again creates no row and sends nothing; and a
 * capture that throws never fails the sign-up.
 */

import { Database } from "@gmacko/db";
import { user } from "@gmacko/db/schema";
import { layerTest } from "@gmacko/db/testing";
import { eq } from "drizzle-orm";
import { Effect, Layer, ManagedRuntime } from "effect";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { type AuthOptions, type SignupEvent, signupEvent } from "../index";
import { Auth } from "../service";

const baseUrl = "http://localhost:3001";

const options = (
  magicLinks: Array<{ email: string; url: string }>,
  captureEvent: AuthOptions["captureEvent"],
): AuthOptions => ({
  baseUrl,
  productionUrl: baseUrl,
  secret: "test-secret-that-is-long-enough-for-better-auth",
  allowedOrigins: [baseUrl],
  github: { clientId: "gh-client", clientSecret: "gh-secret" },
  google: { clientId: "google-client", clientSecret: "google-secret" },
  magicLink: {
    send: async (link) => {
      magicLinks.push(link);
    },
  },
  captureEvent,
});

/** Requests and follows a magic link for `email`; answers the verify status. */
const signIn = (
  email: string,
  magicLinks: ReadonlyArray<{ email: string; url: string }>,
) =>
  Effect.gen(function* () {
    const auth = yield* Auth;
    yield* auth.handler(
      new Request(`${baseUrl}/api/auth/sign-in/magic-link`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: baseUrl },
        body: JSON.stringify({ email, callbackURL: "/" }),
      }),
    );
    const link = magicLinks.filter((l) => l.email === email).at(-1);
    if (!link) throw new Error("magic link was not sent");
    const verified = yield* auth.handler(
      new Request(link.url, { redirect: "manual" }),
    );
    return verified.status;
  });

describe("signupEvent", () => {
  it("uses the deterministic signup:<userId> id and no properties", () => {
    expect(signupEvent("usr_1")).toEqual({
      event: "user_signed_up",
      id: "signup:usr_1",
      distinctId: "usr_1",
      userId: "usr_1",
      props: {},
    });
  });
});

describe("user.create.after hook", () => {
  const magicLinks: Array<{ email: string; url: string }> = [];
  const captured: Array<SignupEvent> = [];
  let runtime: ManagedRuntime.ManagedRuntime<Auth | Database, never>;

  beforeAll(() => {
    runtime = ManagedRuntime.make(
      Layer.provideMerge(
        Auth.layer(
          options(magicLinks, (event) => {
            captured.push(event);
          }),
        ),
        layerTest,
      ),
    );
  });
  afterAll(() => runtime.dispose());

  it("calls the injected capture once with signup:<userId>", async () => {
    const email = `signup-${crypto.randomUUID()}@example.com`;
    const ids = await runtime.runPromise(
      Effect.gen(function* () {
        expect(yield* signIn(email, magicLinks)).toBe(302);
        // A second sign-in finds the existing row: no new event.
        expect(yield* signIn(email, magicLinks)).toBe(302);
        const { db } = yield* Database;
        return yield* db
          .select({ id: user.id })
          .from(user)
          .where(eq(user.email, email));
      }),
    );
    const userId = ids[0]?.id;
    expect(userId).toBeDefined();
    expect(captured).toEqual([signupEvent(userId ?? "")]);
    // The event carries the opaque id only, never the address.
    expect(JSON.stringify(captured)).not.toContain(email);
  });
});

describe("a capture that throws", () => {
  it("does not fail the sign-up", async () => {
    const magicLinks: Array<{ email: string; url: string }> = [];
    const runtime = ManagedRuntime.make(
      Layer.provideMerge(
        Auth.layer(
          options(magicLinks, () => {
            throw new Error("analytics down");
          }),
        ),
        layerTest,
      ),
    );
    try {
      const status = await runtime.runPromise(
        signIn(`throws-${crypto.randomUUID()}@example.com`, magicLinks),
      );
      expect(status).toBe(302);
    } finally {
      await runtime.dispose();
    }
  });
});
