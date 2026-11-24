import type { CapabilityDefinition } from "../capability.js";
import { WEB } from "./selectors.js";

/**
 * Root scripts that only drive apps/web (dev, e2e, Cloudflare types, D1,
 * deploys, stage secrets). The D1 ones run wrangler against
 * apps/web/wrangler.jsonc, which goes with the app.
 */
const WEB_ROOT_SCRIPTS = [
  "dev:web",
  "dev:app",
  "e2e:web",
  "cf-typegen",
  "check:cf-types",
  "db:migrate:local",
  "db:migrate:remote",
  "db:seed",
  "deploy:migrate",
  "deploy:staging",
  "deploy:production",
  "secrets:push",
] as const;

/**
 * apps/web: TanStack Start + the Effect HTTP API as one Worker on D1.
 *
 * The app is owned path by path rather than as one package so that the
 * optional capabilities living inside it (stripe.web, storage.web,
 * analytics.web, pairing.web) own their own files and regions without
 * overlapping. A test keeps `files` equal to the minimal cover of the
 * template's apps/web minus those claims and the host files below.
 *
 * Host files (they carry other capabilities' regions, so nobody owns them
 * whole): apps/web/package.json, apps/web/wrangler.jsonc,
 * apps/web/vitest.fault.config.ts, apps/web/src/routes/settings.tsx. The
 * `web-app-shell` transform deletes what is left of apps/web on remove and
 * restores the host files on add, and points the root `dev` script at the
 * emulators alone while there is no web app.
 */
export const platformWeb: CapabilityDefinition = {
  id: "platform.web",
  version: 1,
  description:
    "The web app (apps/web on Cloudflare Workers + D1), its per-PR preview workflow, root scripts and portless entry.",
  when: WEB,
  files: [
    "apps/web/.prettierignore",
    "apps/web/README.md",
    "apps/web/e2e",
    "apps/web/fault/helpers/cloudfault.ts",
    "apps/web/fault/helpers/explore.ts",
    "apps/web/fault/helpers/perturbations.ts",
    "apps/web/fault/run.mjs",
    "apps/web/fault/signup-rate-limit.fault.ts",
    "apps/web/fault/workers-env.d.ts",
    "apps/web/playwright.config.ts",
    "apps/web/public",
    "apps/web/scripts",
    "apps/web/src/__tests__",
    "apps/web/src/auth",
    "apps/web/src/client.tsx",
    "apps/web/src/components/auth-showcase.tsx",
    "apps/web/src/components/bootstrap.tsx",
    "apps/web/src/components/device-approval-form.tsx",
    "apps/web/src/components/marketing.tsx",
    "apps/web/src/components/posts.tsx",
    "apps/web/src/components/router-link.tsx",
    "apps/web/src/components/settings/api-keys.tsx",
    "apps/web/src/components/settings/billing.tsx",
    "apps/web/src/components/settings/connected-apps.tsx",
    "apps/web/src/components/settings/delete-account.tsx",
    "apps/web/src/components/settings/preferences.tsx",
    "apps/web/src/components/settings/workspace.tsx",
    "apps/web/src/components/use-api-error.ts",
    "apps/web/src/components/waitlist-form.tsx",
    "apps/web/src/env.ts",
    "apps/web/src/lib/__tests__",
    "apps/web/src/lib/api.ts",
    "apps/web/src/lib/errors.ts",
    "apps/web/src/lib/guards.ts",
    "apps/web/src/lib/oauth.ts",
    "apps/web/src/lib/plain.ts",
    "apps/web/src/lib/search.ts",
    "apps/web/src/lib/session.ts",
    "apps/web/src/routeTree.gen.ts",
    "apps/web/src/router.tsx",
    "apps/web/src/routes/[.]well-known.forge-health.ts",
    "apps/web/src/routes/[.]well-known.oauth-authorization-server.$.ts",
    "apps/web/src/routes/[.]well-known.oauth-authorization-server.ts",
    "apps/web/src/routes/[.]well-known.oauth-protected-resource.$.ts",
    "apps/web/src/routes/[.]well-known.oauth-protected-resource.ts",
    "apps/web/src/routes/__root.tsx",
    "apps/web/src/routes/admin.index.tsx",
    "apps/web/src/routes/admin.tsx",
    "apps/web/src/routes/admin.users.tsx",
    "apps/web/src/routes/api",
    "apps/web/src/routes/api.$.ts",
    "apps/web/src/routes/api.storage.$.ts",
    "apps/web/src/routes/api.webhooks.stripe.ts",
    "apps/web/src/routes/changelog.tsx",
    "apps/web/src/routes/contact.tsx",
    "apps/web/src/routes/device.tsx",
    "apps/web/src/routes/faq.tsx",
    "apps/web/src/routes/index.tsx",
    "apps/web/src/routes/integrate.tsx",
    "apps/web/src/routes/mcp.ts",
    "apps/web/src/routes/oauth.consent.tsx",
    "apps/web/src/routes/oauth.sign-in.tsx",
    "apps/web/src/routes/oauth.workspace.tsx",
    "apps/web/src/routes/pricing.tsx",
    "apps/web/src/routes/privacy.tsx",
    "apps/web/src/routes/terms.tsx",
    "apps/web/src/server/__tests__/auth-route.test.ts",
    "apps/web/src/server/__tests__/config.strict.test.ts",
    "apps/web/src/server/__tests__/config.test.ts",
    "apps/web/src/server/__tests__/dataflare-capture.test.ts",
    "apps/web/src/server/__tests__/dataflare-proxy.workers.test.ts",
    "apps/web/src/server/__tests__/headers.test.ts",
    "apps/web/src/server/__tests__/mcp.test.ts",
    "apps/web/src/server/__tests__/mcp.workers.test.ts",
    "apps/web/src/server/__tests__/worker.workers.test.ts",
    "apps/web/src/server/actions.ts",
    "apps/web/src/server/auth-dispatch.ts",
    "apps/web/src/server/auth.ts",
    "apps/web/src/server/bindings.d.ts",
    "apps/web/src/server/config.ts",
    "apps/web/src/server/dataflare",
    "apps/web/src/server/headers.ts",
    "apps/web/src/server/make-worker.ts",
    "apps/web/src/server/mcp.ts",
    "apps/web/src/server/runtime.ts",
    "apps/web/src/server/worker.ts",
    "apps/web/src/start.ts",
    "apps/web/src/styles.css",
    "apps/web/tsconfig.json",
    "apps/web/turbo.json",
    "apps/web/vite.config.ts",
    "apps/web/vitest.config.ts",
    "apps/web/vitest.workers.config.ts",
    "apps/web/worker-configuration.d.ts",
    ".forgejo/workflows/preview.yml",
  ],
  regions: [
    ...WEB_ROOT_SCRIPTS.map((script) => ({
      kind: "json" as const,
      file: "package.json",
      pointer: `/scripts/${script}`,
    })),
    { kind: "json", file: "portless.json", pointer: "/apps/apps~1web" },
  ],
  transforms: ["web-app-shell"],
  transformInputs: ["package.json"],
};
