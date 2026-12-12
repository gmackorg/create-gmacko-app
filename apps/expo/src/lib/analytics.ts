import {
  dataflareNativeSink,
  initDataflareNative,
} from "@gmacko/analytics/native";
import { isDataflareEnabled } from "@gmacko/config";
import Constants from "expo-constants";
import * as SecureStore from "expo-secure-store";
import { Platform } from "react-native";

import { getDataflareEnv } from "~/config/env";

import {
  createAppAnalytics,
  resolveDataflareSettings,
  secureStoreAdapter,
} from "./analytics-core";
import {
  createDataflare,
  type DataflareNativeConfig,
} from "./dataflare-native";

export type { AppEvent, MobileEvents } from "./analytics-core";

const settings = resolveDataflareSettings(getDataflareEnv());
// Off with the integration off, without a project (the template default),
// or with the kill switch.
const enabled = settings.enabled && isDataflareEnabled();

const build =
  Platform.OS === "ios"
    ? Constants.expoConfig?.ios?.buildNumber
    : Constants.expoConfig?.android?.versionCode?.toString();

const config: DataflareNativeConfig = {
  project: settings.project,
  enabled,
  storage: secureStoreAdapter(SecureStore),
  app: { version: Constants.expoConfig?.version ?? null, build: build ?? null },
  platform: {
    os: Platform.OS,
    osVersion: Platform.Version,
    device: Platform.OS === "ios" && Platform.isPad ? "tablet" : "mobile",
  },
};
// The client's own default host is observe.gmac.io.
if (settings.host) config.host = settings.host;

/** The one Dataflare client; a no-op until a project id is set. */
export const dataflare = createDataflare(config);

// Feature flags (`isFeatureEnabledNative`, `getFeatureFlagNative`, ... from
// `@gmacko/analytics/native`) evaluate against this client's device id.
initDataflareNative({
  client: dataflare,
  host: settings.host,
  project: settings.project,
  enabled,
});

/**
 * The app's one analytics path: catalog events, identify and reset reach
 * Dataflare through the `@gmacko/analytics` facade, and flags follow the
 * signed-in user.
 */
export const analytics = createAppAnalytics(dataflare, dataflareNativeSink);
