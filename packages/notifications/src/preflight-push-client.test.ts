import { describe, expect, it } from "vitest";

import {
  createPreflightPushClient,
  PreflightPushError,
} from "./preflight-push-client";
import { createPreflightPushSender } from "./server";
import { recordingFetch } from "./test-fetch";

describe("createPreflightPushClient", () => {
  it("registers a device with the Bearer key at the app's push route", async () => {
    const device = {
      id: "pfpush_1",
      tokenType: "apns",
      platform: "ios",
      userRef: "user_1",
      active: true,
    };
    const { requests, fetch } = recordingFetch(
      200,
      JSON.stringify({ data: { device } }),
    );
    const client = createPreflightPushClient({
      baseUrl: "https://preflight.example/",
      appId: "pfapp_demo",
      key: "pfpr_public",
      fetch,
    });

    await expect(
      client.registerDevice({
        token: "a".repeat(64),
        tokenType: "apns",
        platform: "ios",
        bundleId: "com.gmacko.app",
        apnsEnvironment: "production",
        userRef: "user_1",
      }),
    ).resolves.toEqual(device);

    expect(requests).toHaveLength(1);
    expect(requests[0]?.url).toBe(
      "https://preflight.example/api/preflight/v1/apps/pfapp_demo/push/devices",
    );
    expect(requests[0]?.method).toBe("POST");
    expect(requests[0]?.headers).toMatchObject({
      authorization: "Bearer pfpr_public",
      "content-type": "application/json",
    });
    expect(JSON.parse(requests[0]?.body ?? "")).toMatchObject({
      tokenType: "apns",
      bundleId: "com.gmacko.app",
    });
  });

  it("unregisters with DELETE and returns the revoked count", async () => {
    const { requests, fetch } = recordingFetch(
      200,
      JSON.stringify({ data: { revoked: 1 } }),
    );
    const client = createPreflightPushClient({
      baseUrl: "https://preflight.example",
      appId: "pfapp_demo",
      key: "pfpr_public",
      fetch,
    });
    await expect(client.unregisterDevice("tok")).resolves.toBe(1);
    expect(requests[0]?.method).toBe("DELETE");
    expect(JSON.parse(requests[0]?.body ?? "")).toEqual({ token: "tok" });
  });

  it("throws PreflightPushError with the route's error code", async () => {
    const { fetch } = recordingFetch(
      403,
      JSON.stringify({
        error: { code: "push_key_scope", message: "push:send required" },
      }),
    );
    const client = createPreflightPushClient({
      baseUrl: "https://preflight.example",
      appId: "pfapp_demo",
      key: "pfpr_public",
      fetch,
    });
    const failure = client.send({
      to: { userRef: "user_1" },
      notification: { title: "Hi" },
    });
    await expect(failure).rejects.toBeInstanceOf(PreflightPushError);
    await expect(failure).rejects.toMatchObject({
      status: 403,
      code: "push_key_scope",
      message: "push:send required",
    });
  });

  it("treats a non-envelope body as an error", async () => {
    const { fetch } = recordingFetch(502, "Bad gateway");
    const client = createPreflightPushClient({
      baseUrl: "https://preflight.example",
      appId: "pfapp_demo",
      key: "pfps_secret",
      fetch,
    });
    await expect(
      client.send({ to: { userRef: "u" }, notification: {} }),
    ).rejects.toMatchObject({ status: 502, message: "Bad gateway" });
  });
});

describe("createPreflightPushSender (server)", () => {
  it("is null without an app id or send key", () => {
    expect(createPreflightPushSender({})).toBeNull();
    expect(
      createPreflightPushSender({ PREFLIGHT_APP_ID: "pfapp_demo" }),
    ).toBeNull();
  });

  it("sends with the pfps_ key to the default Preflight URL", async () => {
    const { requests, fetch } = recordingFetch(
      200,
      JSON.stringify({ data: { matched: 1, sent: 1, results: [] } }),
    );
    const sender = createPreflightPushSender(
      {
        PREFLIGHT_APP_ID: "pfapp_demo",
        PREFLIGHT_PUSH_SEND_KEY: "pfps_secret",
      },
      fetch,
    );
    await expect(
      sender?.send({
        to: { userRef: "user_1" },
        notification: { title: "Order shipped" },
      }),
    ).resolves.toMatchObject({ matched: 1, sent: 1 });
    expect(requests[0]?.url).toBe(
      "https://preflight.forgegraf.com/api/preflight/v1/apps/pfapp_demo/push/send",
    );
    expect(requests[0]?.headers).toMatchObject({
      authorization: "Bearer pfps_secret",
    });
  });
});
