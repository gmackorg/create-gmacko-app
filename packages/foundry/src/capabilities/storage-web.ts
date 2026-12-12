import type { CapabilityDefinition } from "../capability.js";
import { WEB, workspaceDependency } from "./selectors.js";

/** The four wrangler scopes; environments do not inherit `r2_buckets`. */
const WRANGLER_SCOPES = ["", "/env/preview", "/env/staging", "/env/production"];

/**
 * The web app's R2 wiring. Without storage the `/api/storage` route stays (it
 * is in the generated route tree) and `src/server/storage.ts` becomes a stub
 * answering 404; the `BUCKET` binding goes from every wrangler scope, the
 * fault lane and the generated Cloudflare types (`storage-web-bindings`
 * edits runtime.ts, worker-configuration.d.ts and wrangler.jsonc's prose,
 * none of which can carry markers: the types are generated and checked by
 * `check:cf-types`).
 */
export const storageWeb: CapabilityDefinition = {
  id: "storage.web",
  version: 1,
  description:
    "apps/web's R2 bucket bindings, storage handlers and R2 fault scenario.",
  when: {
    allOf: [WEB, { path: "integrations.storage.provider", equals: "r2" }],
  },
  requires: [{ target: "storage" }, { target: "platform.web" }],
  files: [
    "apps/web/fault/r2-upload.fault.ts",
    "apps/web/src/server/storage.ts",
  ],
  regions: [
    ...WRANGLER_SCOPES.map((scope) => ({
      kind: "json" as const,
      file: "apps/web/wrangler.jsonc",
      pointer: `${scope}/r2_buckets`,
      select: { key: "binding", value: "BUCKET" },
    })),
    {
      kind: "json",
      file: "apps/web/package.json",
      pointer: workspaceDependency("storage"),
    },
    {
      kind: "marker",
      file: "apps/web/vitest.fault.config.ts",
      id: "storage.web.fault-bucket",
    },
  ],
  absent: {
    retainUnlessPruned: true,
    stubs: [
      { path: "apps/web/src/server/storage.ts", stub: "storage.web.handlers" },
    ],
  },
  transforms: ["storage-web-bindings"],
  transformInputs: [
    "apps/web/src/server/runtime.ts",
    "apps/web/worker-configuration.d.ts",
    "apps/web/wrangler.jsonc",
  ],
};
