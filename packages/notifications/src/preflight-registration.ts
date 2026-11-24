import {
  createPreflightPushClient,
  type PreflightPushClientOptions,
  type RegisterDeviceRequest,
} from "./preflight-push-client";

/**
 * Native push registration with Preflight, free of React Native imports:
 * `index.ts` passes in expo-notifications, expo-device, expo-constants and
 * Platform, and the tests pass fakes of the same shape.
 */

/** What the mobile app needs to register a token. */
export interface PreflightPushSettings {
  baseUrl: string;
  appId: string;
  /** The public `pfpr_` register key. */
  registerKey: string;
}

/** The `expoConfig.extra` keys apps/expo/app.config.ts sets. */
export interface PreflightPushExtra {
  APP_VARIANT?: string;
  PREFLIGHT_URL?: string;
  PREFLIGHT_APP_ID?: string;
  PREFLIGHT_PUSH_REGISTER_KEY?: string;
}

/** The part of `Constants.expoConfig` registration reads. */
export interface PushExpoConfig {
  extra?: PreflightPushExtra;
  ios?: { bundleIdentifier?: string };
  android?: { package?: string };
}

/** The expo-notifications functions registration calls. */
export interface PushNotificationsApi {
  getPermissionsAsync(): Promise<{ status: string }>;
  requestPermissionsAsync(): Promise<{ status: string }>;
  setNotificationChannelAsync(
    channelId: string,
    channel: { name: string; importance: number },
  ): Promise<object | null>;
  getDevicePushTokenAsync(): Promise<{ data: string | object }>;
  addPushTokenListener(listener: () => void): { remove(): void };
}

export interface PushRegistrarDeps {
  /** `integrations.notifications` from @gmacko/config. */
  enabled: boolean;
  /** `Device.isDevice` (simulators cannot get a token). */
  isDevice: boolean;
  /** `Platform.OS`. */
  platformOS: string;
  expoConfig: PushExpoConfig | null | undefined;
  notifications: PushNotificationsApi;
  /** expo-notifications' AndroidImportance.DEFAULT. */
  androidDefaultImportance: number;
}

export interface PushRegistrationOptions {
  /** Your backend's user id; register again with it after sign-in. */
  userRef?: string | null;
  /** Overrides `expoConfig.extra` (PREFLIGHT_URL / _APP_ID / _PUSH_REGISTER_KEY). */
  preflight?: PreflightPushSettings;
  fetch?: typeof fetch;
}

const nonEmpty = (value: string | undefined): string | null => {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
};

/** The register settings, or null when the app is not wired to Preflight. */
export function readPreflightPushSettings(
  extra: PreflightPushExtra | undefined,
): PreflightPushSettings | null {
  const baseUrl = nonEmpty(extra?.PREFLIGHT_URL);
  const appId = nonEmpty(extra?.PREFLIGHT_APP_ID);
  const registerKey = nonEmpty(extra?.PREFLIGHT_PUSH_REGISTER_KEY);
  if (!baseUrl || !appId || !registerKey) return null;
  return { baseUrl, appId, registerKey };
}

/**
 * APNs environment of the binary: development builds (dev clients, `expo
 * run:ios`) carry the sandbox `aps-environment`; preview (ad hoc / TestFlight)
 * and production builds are signed for production.
 */
export function apnsEnvironmentFor(
  appVariant: string | undefined,
): "sandbox" | "production" {
  return appVariant === "preview" || appVariant === "production"
    ? "production"
    : "sandbox";
}

export interface DeviceRegistrationInput {
  platform: string;
  /** `getDevicePushTokenAsync().data`: APNs hex on iOS, FCM token on Android. */
  token: string;
  appVariant: string | undefined;
  iosBundleId?: string | null;
  androidApplicationId?: string | null;
  userRef?: string | null;
}

/** The POST /push/devices body for this device, or null on other platforms. */
export function buildDeviceRegistration(
  input: DeviceRegistrationInput,
): RegisterDeviceRequest | null {
  const userRef = input.userRef ?? null;
  if (input.platform === "ios") {
    const registration: RegisterDeviceRequest = {
      token: input.token,
      tokenType: "apns",
      platform: "ios",
      apnsEnvironment: apnsEnvironmentFor(input.appVariant),
      userRef,
    };
    if (input.iosBundleId) registration.bundleId = input.iosBundleId;
    return registration;
  }
  if (input.platform === "android") {
    const registration: RegisterDeviceRequest = {
      token: input.token,
      tokenType: "fcm",
      platform: "android",
      userRef,
    };
    if (input.androidApplicationId) {
      registration.applicationId = input.androidApplicationId;
    }
    return registration;
  }
  return null;
}

/** Registration bound to the device's Expo modules. */
export function createPushRegistrar(deps: PushRegistrarDeps) {
  const settingsFor = (options?: PushRegistrationOptions) =>
    options?.preflight ?? readPreflightPushSettings(deps.expoConfig?.extra);

  const clientFor = (
    settings: PreflightPushSettings,
    options?: PushRegistrationOptions,
  ) => {
    const clientOptions: PreflightPushClientOptions = {
      baseUrl: settings.baseUrl,
      appId: settings.appId,
      key: settings.registerKey,
    };
    if (options?.fetch) clientOptions.fetch = options.fetch;
    return createPreflightPushClient(clientOptions);
  };

  /**
   * Ask for permission, get this device's native push token (APNs on iOS,
   * FCM on Android) and register it with Preflight, which delivers with the
   * app's vault credentials. Returns the token, or null when push is off,
   * denied, not on a device, not configured, or the registration failed.
   */
  async function register(
    options?: PushRegistrationOptions,
  ): Promise<string | null> {
    if (!deps.enabled) return null;

    if (!deps.isDevice) {
      console.warn("Push notifications only work on physical devices");
      return null;
    }

    const settings = settingsFor(options);
    if (!settings) {
      console.error(
        "Preflight push is not configured (PREFLIGHT_URL, PREFLIGHT_APP_ID, PREFLIGHT_PUSH_REGISTER_KEY)",
      );
      return null;
    }

    const existing = await deps.notifications.getPermissionsAsync();
    let status = existing.status;
    if (status !== "granted") {
      status = (await deps.notifications.requestPermissionsAsync()).status;
    }
    if (status !== "granted") {
      console.warn("Push notification permission not granted");
      return null;
    }

    try {
      if (deps.platformOS === "android") {
        await deps.notifications.setNotificationChannelAsync("default", {
          name: "Default",
          importance: deps.androidDefaultImportance,
        });
      }
      const { data } = await deps.notifications.getDevicePushTokenAsync();
      const token = String(data);
      const registration = buildDeviceRegistration({
        platform: deps.platformOS,
        token,
        appVariant: deps.expoConfig?.extra?.APP_VARIANT,
        iosBundleId: deps.expoConfig?.ios?.bundleIdentifier,
        androidApplicationId: deps.expoConfig?.android?.package,
        userRef: options?.userRef,
      });
      if (!registration) return null;
      await clientFor(settings, options).registerDevice(registration);
      return token;
    } catch (error) {
      console.error("Failed to register for push notifications:", error);
      return null;
    }
  }

  /** Detach this device's token from Preflight (call on sign-out). */
  async function unregister(
    token: string,
    options?: Omit<PushRegistrationOptions, "userRef">,
  ): Promise<boolean> {
    const settings = settingsFor(options);
    if (!settings) return false;
    try {
      await clientFor(settings, options).unregisterDevice(token);
      return true;
    } catch (error) {
      console.error("Failed to unregister push token:", error);
      return false;
    }
  }

  /**
   * Native tokens rotate: re-register whenever the OS issues a new one. The
   * getter attaches whoever is signed in at the time of the refresh.
   */
  function addRefreshListener(
    getUserRef: () => string | null,
    options?: Omit<PushRegistrationOptions, "userRef">,
  ): { remove(): void } {
    return deps.notifications.addPushTokenListener(() => {
      void register({ ...options, userRef: getUserRef() });
    });
  }

  return { register, unregister, addRefreshListener };
}
