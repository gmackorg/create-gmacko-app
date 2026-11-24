/**
 * What the Sentry SDKs may collect on their own. @sentry/* 11 replaced
 * `sendDefaultPii: false` with `dataCollection`, whose defaults collect user
 * info, cookies, headers and HTTP bodies. The template keeps the old
 * no-default-PII posture: no `user.*` from instrumentation, no cookies, no
 * request/response bodies. Headers and query strings stay on; the SDK always
 * strips keys and tokens from them.
 */
import type { BrowserOptions } from "@sentry/react";

type DataCollection = NonNullable<BrowserOptions["dataCollection"]>;

export const noDefaultPii = {
  userInfo: false,
  cookies: false,
  httpBodies: [],
} as const satisfies DataCollection;
