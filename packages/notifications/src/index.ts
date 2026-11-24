import { integrations } from "@gmacko/config";
import Constants from "expo-constants";
import * as Device from "expo-device";
import * as Notifications from "expo-notifications";
import { Platform } from "react-native";

import { createPushRegistrar } from "./preflight-registration";

export {
  apnsEnvironmentFor,
  buildDeviceRegistration,
  type PreflightPushSettings,
  type PushRegistrationOptions,
  readPreflightPushSettings,
} from "./preflight-registration";

Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowAlert: true,
    shouldPlaySound: true,
    shouldSetBadge: true,
    shouldShowBanner: true,
    shouldShowList: true,
  }),
});

// Native push through Preflight (docs/mobile/preflight-release.md): the
// device's APNs/FCM token is registered with the app's public `pfpr_` key
// from app.config extra; the backend sends with `@gmacko/notifications/server`.
const registrar = createPushRegistrar({
  enabled: integrations.notifications,
  isDevice: Device.isDevice,
  platformOS: Platform.OS,
  expoConfig: Constants.expoConfig,
  notifications: Notifications,
  androidDefaultImportance: Notifications.AndroidImportance.DEFAULT,
});

/** Register this device's native token with Preflight; returns the token. */
export const registerForPushNotifications = registrar.register;
/** Detach a token from Preflight (sign-out). */
export const unregisterPushToken = registrar.unregister;
/** Re-register when the OS rotates the token. */
export const addPushTokenRefreshListener = registrar.addRefreshListener;

export async function scheduleLocalNotification(
  title: string,
  body: string,
  trigger?: Notifications.NotificationTriggerInput,
): Promise<string | null> {
  if (!integrations.notifications) {
    return null;
  }

  try {
    return await Notifications.scheduleNotificationAsync({
      content: { title, body },
      trigger: trigger ?? null,
    });
  } catch (error) {
    console.error("Failed to schedule notification:", error);
    return null;
  }
}

export async function cancelNotification(identifier: string): Promise<void> {
  await Notifications.cancelScheduledNotificationAsync(identifier);
}

export async function cancelAllNotifications(): Promise<void> {
  await Notifications.cancelAllScheduledNotificationsAsync();
}

export async function setBadgeCount(count: number): Promise<void> {
  await Notifications.setBadgeCountAsync(count);
}

export async function getBadgeCount(): Promise<number> {
  return await Notifications.getBadgeCountAsync();
}

export function addNotificationReceivedListener(
  callback: (notification: Notifications.Notification) => void,
): Notifications.EventSubscription {
  return Notifications.addNotificationReceivedListener(callback);
}

export function addNotificationResponseReceivedListener(
  callback: (response: Notifications.NotificationResponse) => void,
): Notifications.EventSubscription {
  return Notifications.addNotificationResponseReceivedListener(callback);
}

export function useLastNotificationResponse() {
  return Notifications.useLastNotificationResponse();
}

export { Notifications };
