/// <reference types="vite/client" />
/**
 * The browser-visible configuration (`src/env.ts` is client-safe by design and
 * carries no server block): `VITE_*` values Vite inlines at build
 * time, validated once. Nothing server-side lives here; the Worker's
 * bindings are read by `src/server/config.ts` (`AppConfig.fromBindings`)
 * and nothing under `src/` reads `process.env`.
 */
import { createEnv } from "@t3-oss/env-core";
import { z } from "zod/v4";

export const env = createEnv({
  clientPrefix: "VITE_",
  client: {
    // Dataflare (observe.gmac.io, or the app's own): product analytics and
    // feature flags. Host or project unset → the browser SDK never starts.
    // The host is the collector's URL, or "/_glass" when the Worker has a
    // DATAFLARE service binding (src/server/dataflare).
    VITE_DATAFLARE_HOST: z.string().optional(),
    VITE_DATAFLARE_PROJECT: z.string().optional(),
    // Kill switch: "off" keeps the SDK unloaded without a code change.
    VITE_DATAFLARE: z.enum(["on", "off"]).default("on"),
    // "cookieless" (default) stores nothing on the device; feature flags
    // then read their defaults. "localStorage" keeps a device id, which
    // flags need (with the consent your audience requires).
    VITE_DATAFLARE_PERSISTENCE: z
      .enum(["cookieless", "localStorage"])
      .default("cookieless"),
    VITE_SENTRY_DSN: z.url().optional(),
  },
  runtimeEnv: import.meta.env,
  emptyStringAsUndefined: true,
});
