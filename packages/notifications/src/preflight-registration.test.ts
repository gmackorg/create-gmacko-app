import { describe, expect, it } from "vitest";

import {
  apnsEnvironmentFor,
  buildDeviceRegistration,
  createPushRegistrar,
  type PushExpoConfig,
  type PushNotificationsApi,
  type PushRegistrarDeps,
  readPreflightPushSettings,
} from "./preflight-registration";
import { recordingFetch } from "./test-fetch";

describe("readPreflightPushSettings", () => {
  it("reads the three extra keys", () => {
    expect(
      readPreflightPushSettings({
        PREFLIGHT_URL: "https://preflight.forgegraf.com",
        PREFLIGHT_APP_ID: "pfapp_demo",
        PREFLIGHT_PUSH_REGISTER_KEY: "pfpr_public",
      }),
    ).toEqual({
      baseUrl: "https://preflight.forgegraf.com",
      appId: "pfapp_demo",
      registerKey: "pfpr_public",
    });
  });

  it("is null when any key is missing or blank", () => {
    expect(readPreflightPushSettings(undefined)).toBeNull();
    expect(
      readPreflightPushSettings({
        PREFLIGHT_URL: "https://preflight.forgegraf.com",
        PREFLIGHT_APP_ID: "pfapp_demo",
        PREFLIGHT_PUSH_REGISTER_KEY: " ",
      }),
    ).toBeNull();
  });
});

describe("apnsEnvironmentFor", () => {
  it("uses sandbox for development builds and production otherwise", () => {
    expect(apnsEnvironmentFor("development")).toBe("sandbox");
    expect(apnsEnvironmentFor(undefined)).toBe("sandbox");
    expect(apnsEnvironmentFor("preview")).toBe("production");
    expect(apnsEnvironmentFor("production")).toBe("production");
  });
});

describe("buildDeviceRegistration", () => {
  it("registers an iOS token as apns with the bundle id", () => {
    expect(
      buildDeviceRegistration({
        platform: "ios",
        token: "abc",
        appVariant: "production",
        iosBundleId: "com.gmacko.app",
        androidApplicationId: "com.gmacko.app",
        userRef: "user_1",
      }),
    ).toEqual({
      token: "abc",
      tokenType: "apns",
      platform: "ios",
      bundleId: "com.gmacko.app",
      apnsEnvironment: "production",
      userRef: "user_1",
    });
  });

  it("registers an Android token as fcm with the applicationId", () => {
    expect(
      buildDeviceRegistration({
        platform: "android",
        token: "fcm-token",
        appVariant: "development",
        androidApplicationId: "com.gmacko.app.dev",
      }),
    ).toEqual({
      token: "fcm-token",
      tokenType: "fcm",
      platform: "android",
      applicationId: "com.gmacko.app.dev",
      userRef: null,
    });
  });

  it("returns null on other platforms", () => {
    expect(
      buildDeviceRegistration({ platform: "web", token: "x", appVariant: "" }),
    ).toBeNull();
  });
});

/** A fake expo-notifications that records which calls were made. */
function fakeNotifications(permission: string) {
  const calls: string[] = [];
  const listeners: Array<() => void> = [];
  const api: PushNotificationsApi = {
    getPermissionsAsync: async () => {
      calls.push("getPermissions");
      return { status: permission };
    },
    requestPermissionsAsync: async () => {
      calls.push("requestPermissions");
      return { status: permission };
    },
    setNotificationChannelAsync: async (channelId) => {
      calls.push(`channel:${channelId}`);
      return null;
    },
    getDevicePushTokenAsync: async () => {
      calls.push("getDevicePushToken");
      return { data: "f".repeat(64) };
    },
    addPushTokenListener: (listener) => {
      listeners.push(listener);
      return { remove: () => undefined };
    },
  };
  return { api, calls, listeners };
}

const configuredExpoConfig = (variant: string): PushExpoConfig => ({
  extra: {
    APP_VARIANT: variant,
    PREFLIGHT_URL: "https://preflight.example",
    PREFLIGHT_APP_ID: "pfapp_demo",
    PREFLIGHT_PUSH_REGISTER_KEY: "pfpr_public",
  },
  ios: { bundleIdentifier: "com.gmacko.app.dev" },
  android: { package: "com.gmacko.app.dev" },
});

function registrarFor(
  overrides: Partial<PushRegistrarDeps> & { permission?: string } = {},
) {
  const notifications = fakeNotifications(overrides.permission ?? "granted");
  const registrar = createPushRegistrar({
    enabled: true,
    isDevice: true,
    platformOS: "ios",
    expoConfig: configuredExpoConfig("development"),
    notifications: notifications.api,
    androidDefaultImportance: 3,
    ...overrides,
  });
  return { registrar, notifications };
}

const deviceResponse = JSON.stringify({
  data: {
    device: {
      id: "pfpush_1",
      tokenType: "apns",
      platform: "ios",
      userRef: null,
      active: true,
    },
  },
});

describe("createPushRegistrar", () => {
  it("registers the native APNs token with the public key", async () => {
    const { registrar, notifications } = registrarFor();
    const { requests, fetch } = recordingFetch(200, deviceResponse);

    await expect(
      registrar.register({ userRef: "user_1", fetch }),
    ).resolves.toBe("f".repeat(64));

    expect(notifications.calls).toContain("getDevicePushToken");
    expect(requests[0]?.url).toBe(
      "https://preflight.example/api/preflight/v1/apps/pfapp_demo/push/devices",
    );
    expect(requests[0]?.headers.authorization).toBe("Bearer pfpr_public");
    expect(JSON.parse(requests[0]?.body ?? "")).toEqual({
      token: "f".repeat(64),
      tokenType: "apns",
      platform: "ios",
      apnsEnvironment: "sandbox",
      userRef: "user_1",
      bundleId: "com.gmacko.app.dev",
    });
  });

  it("uses the production APNs environment for store variants", async () => {
    const { registrar } = registrarFor({
      expoConfig: configuredExpoConfig("production"),
    });
    const { requests, fetch } = recordingFetch(200, deviceResponse);
    await registrar.register({ fetch });
    expect(JSON.parse(requests[0]?.body ?? "")).toMatchObject({
      apnsEnvironment: "production",
      userRef: null,
    });
  });

  it("creates the default channel and registers an FCM token on Android", async () => {
    const { registrar, notifications } = registrarFor({
      platformOS: "android",
    });
    const { requests, fetch } = recordingFetch(200, deviceResponse);
    await registrar.register({ fetch });
    expect(notifications.calls).toContain("channel:default");
    expect(JSON.parse(requests[0]?.body ?? "")).toMatchObject({
      tokenType: "fcm",
      platform: "android",
      applicationId: "com.gmacko.app.dev",
    });
  });

  it("returns null without calling Preflight when permission is denied", async () => {
    const { registrar, notifications } = registrarFor({ permission: "denied" });
    const { requests, fetch } = recordingFetch(200, deviceResponse);
    await expect(registrar.register({ fetch })).resolves.toBeNull();
    expect(notifications.calls).toContain("requestPermissions");
    expect(requests).toHaveLength(0);
  });

  it("returns null when Preflight rejects the registration", async () => {
    const { registrar } = registrarFor();
    const { fetch } = recordingFetch(
      400,
      JSON.stringify({ error: { code: "x", message: "rejected" } }),
    );
    await expect(registrar.register({ fetch })).resolves.toBeNull();
  });

  it("does nothing when push is off, on a simulator, or not configured", async () => {
    const { requests, fetch } = recordingFetch(200, deviceResponse);
    await expect(
      registrarFor({ enabled: false }).registrar.register({ fetch }),
    ).resolves.toBeNull();
    await expect(
      registrarFor({ isDevice: false }).registrar.register({ fetch }),
    ).resolves.toBeNull();
    const unconfigured = registrarFor({ expoConfig: { extra: {} } });
    await expect(
      unconfigured.registrar.register({ fetch }),
    ).resolves.toBeNull();
    expect(unconfigured.notifications.calls).toHaveLength(0);
    expect(requests).toHaveLength(0);
  });

  it("unregisters a token on sign-out", async () => {
    const { registrar } = registrarFor();
    const { requests, fetch } = recordingFetch(
      200,
      JSON.stringify({ data: { revoked: 1 } }),
    );
    await expect(registrar.unregister("tok", { fetch })).resolves.toBe(true);
    expect(requests[0]?.method).toBe("DELETE");
  });

  it("re-registers with the current user when the OS rotates the token", async () => {
    const { registrar, notifications } = registrarFor();
    const { requests, fetch } = recordingFetch(200, deviceResponse);
    registrar.addRefreshListener(() => "user_2", { fetch });
    expect(notifications.listeners).toHaveLength(1);
    notifications.listeners[0]?.();
    await expect.poll(() => requests.length).toBe(1);
    expect(JSON.parse(requests[0]?.body ?? "")).toMatchObject({
      userRef: "user_2",
    });
  });
});
