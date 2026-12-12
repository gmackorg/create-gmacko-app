/**
 * React Native-free half of the observe.gmac.io (Dataflare) wiring, so the
 * vitest node suite can cover it. `analytics.ts` builds the real client and
 * hands it to `createAppAnalytics`.
 *
 * Every event, identify and reset goes through one path: the
 * provider-neutral facade of `@gmacko/analytics` (`createAnalytics`) over
 * Dataflare. The app passes `@gmacko/analytics/native`'s sink, which also
 * keeps the feature flags on the signed-in user; screens and flushes go
 * straight to the client.
 */
import type {
  ClientEvents,
  DefineCatalog,
  NoProps,
  PropsArg,
} from "@gmacko/analytics/events";
import { type AnalyticsSink, createAnalytics } from "@gmacko/analytics/facade";

import type { DataflareClient, DataflareStorage } from "./dataflare-native";

/**
 * The app's analytics events: the shared catalog (`ClientEvents`, the same
 * names the web app sends for the same action) plus the mobile-only ones.
 * snake_case `object_verb`; props stay small enums and counts, never PII.
 */
export type MobileEvents = ClientEvents &
  DefineCatalog<{
    sign_in_started: { readonly method: "apple" | "github" };
    device_paired: NoProps;
    post_created: NoProps;
    post_deleted: NoProps;
    signed_out: NoProps;
    account_deleted: NoProps;
  }>;

export type AppEvent = keyof MobileEvents & string;

export interface DataflareSettings {
  /** The observe project id; empty when this app has none yet. */
  project: string;
  /** Collector origin; undefined → the client's default (observe.gmac.io). */
  host: string | undefined;
  enabled: boolean;
}

/**
 * Generated apps set `EXPO_PUBLIC_DATAFLARE_PROJECT` to the same observe
 * project as their web app. Unset means no project, so the client stays off;
 * `EXPO_PUBLIC_DATAFLARE=off` is the kill switch for a configured app.
 */
export function resolveDataflareSettings(vars: {
  project?: string | null;
  host?: string | null;
  killSwitch?: string | null;
}): DataflareSettings {
  const project = vars.project?.trim() ?? "";
  const host = vars.host?.trim() || undefined;
  return {
    project,
    host,
    enabled: project !== "" && vars.killSwitch !== "off",
  };
}

/** The async subset of expo-secure-store the adapter needs. */
export interface SecureKeyValueStore {
  getItemAsync(key: string): Promise<string | null>;
  setItemAsync(key: string, value: string): Promise<void>;
  deleteItemAsync(key: string): Promise<void>;
}

/**
 * expo-secure-store keys allow only `[A-Za-z0-9._-]`, and the client's keys
 * look like `dataflare:<project>:distinct_id`, so map everything else to `_`.
 */
export const secureStoreKey = (key: string) =>
  key.replace(/[^A-Za-z0-9._-]/g, "_");

export function secureStoreAdapter(
  store: SecureKeyValueStore,
): DataflareStorage {
  return {
    getItem: (key) => store.getItemAsync(secureStoreKey(key)),
    setItem: (key, value) => store.setItemAsync(secureStoreKey(key), value),
    removeItem: (key) => store.deleteItemAsync(secureStoreKey(key)),
  };
}

export type AnalyticsClient = Pick<
  DataflareClient,
  "screen" | "track" | "identify" | "reset" | "flush"
>;

/** The Dataflare client as a facade provider (events only, no flags). */
export const dataflareSink = (client: AnalyticsClient): AnalyticsSink => ({
  track: (event, props) => client.track(event, props),
  identify: (userId, props) =>
    props === undefined
      ? client.identify(userId)
      : client.identify(userId, props),
  reset: () => client.reset(),
});

export interface AppAnalytics {
  screen(pathname: string): void;
  track<E extends AppEvent>(
    event: E,
    ...props: PropsArg<MobileEvents[E]>
  ): void;
  /**
   * Follow the signed-in user: an opaque internal id identifies (session
   * started or restored), null after a user resets (signed out). Repeats are
   * ignored. Never pass an email or a name.
   */
  setUser(userId: string | null): void;
  /** Flush whenever the app leaves the foreground. */
  onAppStateChange(state: string): void;
}

/**
 * `client` is the Dataflare client (a no-op when its project is unset); it
 * gets screens and flushes. `sink` carries events, identify and reset:
 * `@gmacko/analytics/native`'s `dataflareNativeSink` in the app (so flags
 * follow the user), the client itself by default.
 */
export function createAppAnalytics(
  client: AnalyticsClient,
  sink: AnalyticsSink = dataflareSink(client),
): AppAnalytics {
  const facade = createAnalytics<MobileEvents>([sink]);
  let lastScreen: string | null = null;

  return {
    screen(pathname) {
      if (!pathname || pathname === lastScreen) return;
      lastScreen = pathname;
      client.screen(pathname);
    },
    track: facade.trackEvent,
    setUser: facade.syncUser,
    onAppStateChange(state) {
      if (state !== "active") void client.flush();
    },
  };
}
