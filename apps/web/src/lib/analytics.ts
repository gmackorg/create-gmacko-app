/**
 * The web app's one door to `@gmacko/analytics`: the browser facade over the
 * event catalog and the feature flags, both on Dataflare (a no-op, and every
 * flag its default, when Dataflare is off or unconfigured), and, as a type
 * only, the server event shape the Worker's capture (src/server/dataflare)
 * sends.
 *
 * Keep every analytics import in apps/web going through this file: when the
 * analytics package is pruned at scaffold time, this is the one file that is
 * replaced with a no-op.
 */
import {
  captureEvent,
  getFeatureFlag,
  identifyUser,
  initDataflareWeb,
  isFeatureEnabled,
  resetUser,
  setAnalyticsConsent,
  syncUser,
  trackEvent,
  useFeatureFlag,
} from "@gmacko/analytics/web";

import { env } from "~/env";

export type { ServerEvent } from "@gmacko/analytics/events";

/**
 * Starts the Dataflare browser SDK from the validated client config: on
 * when `VITE_DATAFLARE_HOST` and `VITE_DATAFLARE_PROJECT` are set and
 * `VITE_DATAFLARE` is not "off" (cookieless unless
 * `VITE_DATAFLARE_PERSISTENCE` says otherwise, no replay). Otherwise
 * nothing is loaded and every call below is a no-op.
 */
export const initAnalytics = (): boolean =>
  initDataflareWeb({
    host: env.VITE_DATAFLARE_HOST,
    project: env.VITE_DATAFLARE_PROJECT,
    enabled: env.VITE_DATAFLARE !== "off",
    persistence: env.VITE_DATAFLARE_PERSISTENCE,
  });

export {
  captureEvent,
  getFeatureFlag,
  identifyUser,
  isFeatureEnabled,
  resetUser,
  setAnalyticsConsent,
  syncUser,
  trackEvent,
  useFeatureFlag,
};
