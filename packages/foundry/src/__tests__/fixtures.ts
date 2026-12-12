import type {
  AnalyticsProvider,
  AppSpec,
  CapabilityDefinition,
  Lock,
  LockedCapability,
} from "../index.js";
import { parseSpec, sha256, validateRegistry } from "../index.js";

/** `kanbanger` is optional in the schema; absent unless a test sets it. */
const NO_KANBANGER: { project: string } | undefined = undefined;

/** A complete, valid spec (the "recommended" defaults of today's CLI). */
export function specInput() {
  return {
    version: 1,
    name: "acme-app",
    displayName: "Acme App",
    packageScope: "@acme",
    preset: "recommended",
    platforms: { web: true, mobile: true },
    integrations: {
      sentry: true,
      stripe: false,
      revenuecat: false,
      notifications: false,
      email: { provider: "none" },
      realtime: { provider: "none" },
      storage: { provider: "none" },
    },
    analytics: { web: ["dataflare"], native: ["dataflare"] },
    dataflare: {},
    forgegraph: {
      enabled: true,
      server: "https://forge.example.com",
      previewDomain: "change-me.preview.example.com",
      productionDomain: "change-me.example.com",
    },
    saas: {
      collaboration: false,
      billing: false,
      metering: false,
      support: false,
      launch: false,
      referrals: false,
      operatorApis: false,
      bootstrap: false,
    },
    operatorLane: false,
    aiPack: true,
    provisionScript: true,
    kanbanger: NO_KANBANGER,
  };
}

export type SpecInput = ReturnType<typeof specInput>;

/**
 * The engine is provider-agnostic, so these fixtures use a fictional second
 * analytics provider, `acme`, beside the real `dataflare` to exercise
 * selection, conflicts and dual instrumentation. The schema only accepts
 * real providers, so the draft's lists are validated without `acme` and set
 * on the parsed spec afterwards.
 */
export const FAKE_PROVIDER = "acme";

export function spec(edit?: (draft: SpecInput) => void): AppSpec {
  const draft = specInput();
  edit?.(draft);
  const lists = draft.analytics;
  const real = (list: string[]) => list.filter((p) => p !== FAKE_PROVIDER);
  const parsed = parseSpec(
    JSON.stringify({
      ...draft,
      analytics: { web: real(lists.web), native: real(lists.native) },
    }),
  );
  // SAFETY: deliberately outside the schema: the fictional `acme` provider
  // only ever reaches the provider-agnostic engine under test.
  const web = [...lists.web].sort() as AnalyticsProvider[];
  // SAFETY: as above.
  const native = [...lists.native].sort() as AnalyticsProvider[];
  return { ...parsed, analytics: { web, native } };
}

export const TRANSFORMS = ["rename-scope", "wrangler-binding"] as const;

/** Small analytics registry: one capability per provider per platform. */
export const analyticsCapabilities: CapabilityDefinition[] = [
  {
    id: "analytics.dataflare-web",
    version: 1,
    description: "Dataflare in the web app",
    when: { path: "analytics.web", contains: "dataflare" },
    provides: ["analytics-web"],
    conflicts: [
      {
        target: "analytics.acme-web",
        unless: {
          allOf: [
            { path: "analytics.web", contains: "dataflare" },
            { path: "analytics.web", contains: "acme" },
          ],
        },
      },
    ],
    files: ["apps/web/src/lib/dataflare.ts"],
  },
  {
    id: "analytics.acme-web",
    version: 1,
    description: "Acme in the web app; implied by the recommended preset",
    when: {
      anyOf: [
        { path: "analytics.web", contains: "acme" },
        { path: "preset", equals: "recommended" },
      ],
    },
    provides: ["analytics-web"],
    files: ["apps/web/src/lib/acme.ts"],
    secrets: ["VITE_ACME_KEY"],
  },
  {
    id: "analytics.dataflare-native",
    version: 1,
    description: "Dataflare in the Expo app",
    when: { path: "analytics.native", contains: "dataflare" },
    provides: ["analytics-native"],
    conflicts: [
      {
        target: "analytics.acme-native",
        unless: {
          allOf: [
            { path: "analytics.native", contains: "dataflare" },
            { path: "analytics.native", contains: "acme" },
          ],
        },
      },
    ],
    files: ["apps/expo/src/lib/dataflare.ts"],
  },
  {
    id: "analytics.acme-native",
    version: 1,
    description: "Acme in the Expo app",
    when: { path: "analytics.native", contains: "acme" },
    provides: ["analytics-native"],
    files: ["apps/expo/src/lib/acme.ts"],
  },
];

export function registryOf(capabilities: CapabilityDefinition[]) {
  return validateRegistry({ capabilities }, TRANSFORMS);
}

export const hashOf = (label: string) => sha256(label);

export function lockOf(
  capabilities: Record<string, LockedCapability>,
  install: Lock["install"] = "done",
): Lock {
  return { version: 1, cli: "0.2.0", install, capabilities };
}

export function locked(
  version: number,
  files: Record<string, string>,
  extra: Partial<LockedCapability> = {},
): LockedCapability {
  return {
    version,
    templateRef: "template-v0.2.0",
    files,
    regions: {},
    ownership: "verified",
    ...extra,
  };
}
