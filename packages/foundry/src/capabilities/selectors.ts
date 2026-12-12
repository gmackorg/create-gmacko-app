import type { Selector } from "../capability.js";

/**
 * Shared `when` selectors. Plain data, like the capabilities that use them.
 */

export const WEB: Selector = { path: "platforms.web", equals: true };
export const MOBILE: Selector = { path: "platforms.mobile", equals: true };
export const WEB_AND_MOBILE: Selector = { allOf: [WEB, MOBILE] };

/** Dataflare on either platform keeps `@gmacko/analytics`. */
export const ANY_ANALYTICS: Selector = {
  anyOf: [
    { path: "analytics.web", contains: "dataflare" },
    { path: "analytics.native", contains: "dataflare" },
  ],
};

/**
 * `@gmacko/monitoring` is structural for the web lane (apps/web imports it
 * for browser Sentry, the root error boundary and the Worker's `withSentry`)
 * and inert with Sentry off, so it stays whenever apps/web does.
 */
export const MONITORING: Selector = {
  anyOf: [{ path: "integrations.sentry", equals: true }, WEB],
};

/** JSON pointer to a workspace dependency in a package.json. */
export const workspaceDependency = (name: string) =>
  `/dependencies/@gmacko~1${name}`;
