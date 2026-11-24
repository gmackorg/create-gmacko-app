/**
 * `adopt`'s draft spec for an app scaffolded before app.spec.json existed.
 * Sources, in order of trust: `gmacko.integrations.json` (the scaffold-time
 * manifest), the root package.json, `.forgegraph.yaml`, the file tree (a
 * capability counts as present when every package and file it owns exists),
 * then defaults. Every field records where its value came from.
 *
 * The manifest and package.json are parsed leniently: a field that is
 * missing or of the wrong shape falls through to the next source.
 */
import fs from "node:fs";
import path from "node:path";
import {
  ANALYTICS_PROVIDERS,
  type AnalyticsProvider,
  type AppSpec,
  type CapabilityRegistry,
  FOUNDRY_SPEC_VERSION,
} from "@gmacko/foundry";
import { z } from "zod";
import { FORGEGRAPH_PLACEHOLDERS, NO_SAAS, toTitleCase } from "../app-spec.js";
import { validSpec } from "./context.js";

export const MANIFEST_FILE = "gmacko.integrations.json";

export type InferenceSource =
  | typeof MANIFEST_FILE
  | "package.json"
  | ".forgegraph.yaml"
  | "file tree"
  | "default";

export interface InferredField {
  readonly path: string;
  readonly source: InferenceSource;
}

export interface Inference {
  readonly spec: AppSpec;
  /** Where each choice came from, sorted by path. */
  readonly fields: readonly InferredField[];
}

const NPM_NAME = /^[a-z0-9][a-z0-9._~-]*$/;
const SCOPE = /^@[a-z0-9][a-z0-9._~-]*$/;

/** A field that is absent or malformed parses as `undefined`. */
const lenient = <T extends z.ZodType>(schema: T) =>
  schema.optional().catch(undefined);

/** `{ enabled, provider }` (current manifests) or a bare boolean (older). */
const ProviderSwitch = lenient(
  z.union([
    z.boolean(),
    z.object({ enabled: z.boolean(), provider: z.string().optional() }),
  ]),
);

/**
 * A provider in an older manifest's analytics lists. PostHog was removed
 * (CREA-15); an app that had it is adopted with Dataflare, its replacement.
 */
const LegacyProvider = z
  .enum([...ANALYTICS_PROVIDERS, "posthog"])
  .transform((p): AnalyticsProvider => (p === "posthog" ? "dataflare" : p));

const ManifestSchema = z
  .object({
    preset: lenient(z.enum(["core", "recommended", "everything", "custom"])),
    packageScope: lenient(z.string().regex(SCOPE)),
    integrations: lenient(
      z.object({
        sentry: lenient(z.boolean()),
        dataflare: lenient(z.boolean()),
        posthog: lenient(z.boolean()),
        forgegraph: lenient(z.boolean()),
        stripe: lenient(z.boolean()),
        revenuecat: lenient(z.boolean()),
        notifications: lenient(z.boolean()),
        email: ProviderSwitch,
        realtime: ProviderSwitch,
        storage: ProviderSwitch,
      }),
    ),
    analytics: lenient(
      z.object({
        web: z.array(LegacyProvider),
        native: z.array(LegacyProvider),
      }),
    ),
  })
  .catch({});

const PackageSchema = z
  .object({
    name: lenient(z.string()),
    dependencies: lenient(z.record(z.string(), z.unknown())),
    devDependencies: lenient(z.record(z.string(), z.unknown())),
  })
  .catch({});

function readJsonText(abs: string): string {
  return fs.existsSync(abs) ? fs.readFileSync(abs, "utf8") : "null";
}

function parseJson<T extends z.ZodType>(schema: T, text: string): z.output<T> {
  try {
    return schema.parse(JSON.parse(text));
  } catch {
    return schema.parse(null);
  }
}

type Switch = z.output<typeof ProviderSwitch>;

const sortedUnique = (list: readonly AnalyticsProvider[]) =>
  [...new Set(list)].sort();

export function inferSpec(
  root: string,
  registry: CapabilityRegistry,
): Inference {
  const exists = (rel: string) => fs.existsSync(path.join(root, rel));
  const manifest = parseJson(
    ManifestSchema,
    readJsonText(path.join(root, MANIFEST_FILE)),
  );
  const integrations = manifest.integrations;
  const pkg = parseJson(
    PackageSchema,
    readJsonText(path.join(root, "package.json")),
  );
  const fields: InferredField[] = [];
  const note = (field: string, source: InferenceSource) =>
    fields.push({ path: field, source });

  /** `true`/`false` when the capability owns paths, `null` when it owns none. */
  const owns = (id: string): boolean | null => {
    const capability = registry.capabilities.find((c) => c.id === id);
    const owned = [
      ...(capability?.packages ?? []),
      ...(capability?.files ?? []),
    ];
    return owned.length === 0 ? null : owned.every(exists);
  };
  const flag = (
    field: string,
    fromManifest: boolean | undefined,
    capability: string,
  ): boolean => {
    if (fromManifest !== undefined) {
      note(field, MANIFEST_FILE);
      return fromManifest;
    }
    const fromTree = owns(capability);
    note(field, fromTree === null ? "default" : "file tree");
    return fromTree === true;
  };
  const provider = <P extends string>(
    field: string,
    fromManifest: Switch,
    capability: string,
    on: P,
    allowed: readonly P[],
  ): P | "none" => {
    if (fromManifest !== undefined) {
      note(field, MANIFEST_FILE);
      if (fromManifest === false) return "none";
      if (fromManifest === true) return on;
      if (!fromManifest.enabled) return "none";
      return allowed.find((p) => p === fromManifest.provider) ?? on;
    }
    const fromTree = owns(capability);
    note(field, fromTree === null ? "default" : "file tree");
    return fromTree === true ? on : "none";
  };

  const pkgName = pkg.name ?? "";
  const nameFromPkg = NPM_NAME.test(pkgName) && pkgName.length <= 214;
  const name = nameFromPkg
    ? pkgName
    : path
        .basename(root)
        .toLowerCase()
        .replace(/[^a-z0-9._~-]/g, "-")
        .replace(/^[^a-z0-9]+/, "") || "app";
  note("name", nameFromPkg ? "package.json" : "file tree");
  note("displayName", "default");

  let packageScope = "@gmacko";
  if (manifest.packageScope !== undefined) {
    packageScope = manifest.packageScope;
    note("packageScope", MANIFEST_FILE);
  } else {
    const deps = Object.keys({
      ...pkg.dependencies,
      ...pkg.devDependencies,
    });
    const scoped = deps
      .map(
        (dep) =>
          /^(@[a-z0-9][a-z0-9._~-]*)\/(?:ui|config|tsconfig|api|db)$/.exec(
            dep,
          )?.[1],
      )
      .find((scope) => scope !== undefined);
    packageScope = scoped ?? "@gmacko";
    note("packageScope", scoped === undefined ? "default" : "package.json");
  }

  const preset = manifest.preset ?? "custom";
  note("preset", manifest.preset === undefined ? "default" : MANIFEST_FILE);

  const platforms = { web: exists("apps/web"), mobile: exists("apps/expo") };
  note("platforms", "file tree");

  // Analytics: the manifest's per-platform lists (newer scaffolds), else its
  // provider switches on every platform, else none. A platform the app does
  // not have gets no analytics.
  let analytics: AppSpec["analytics"];
  if (manifest.analytics !== undefined) {
    analytics = {
      web: sortedUnique(manifest.analytics.web),
      native: sortedUnique(manifest.analytics.native),
    };
    note("analytics", MANIFEST_FILE);
  } else {
    // A legacy `posthog: true` switch means the app had analytics: adopt
    // it as Dataflare.
    const on = (p: AnalyticsProvider) =>
      integrations?.[p] === true ||
      (p === "dataflare" && integrations?.posthog === true);
    const all = ANALYTICS_PROVIDERS.filter(on);
    analytics = { web: [...all], native: [...all] };
    note("analytics", integrations === undefined ? "default" : MANIFEST_FILE);
  }
  if (!platforms.web) analytics.web = [];
  if (!platforms.mobile) analytics.native = [];

  const forgegraph: AppSpec["forgegraph"] = {
    enabled: flag("forgegraph.enabled", integrations?.forgegraph, "forgegraph"),
  };
  if (forgegraph.enabled) {
    const yaml = exists(".forgegraph.yaml")
      ? fs.readFileSync(path.join(root, ".forgegraph.yaml"), "utf8")
      : "";
    const pick = (pattern: RegExp, valid: RegExp) => {
      const value = pattern.exec(yaml)?.[1]?.trim();
      return value !== undefined && valid.test(value) ? value : undefined;
    };
    const host = /^[a-z0-9.-]+\.[a-z0-9-]+$/;
    const server = pick(/^server:\s*(\S+)/m, /^https:\/\/[^\s@]+$/);
    forgegraph.server = server ?? FORGEGRAPH_PLACEHOLDERS.server;
    forgegraph.previewDomain =
      pick(/^#\s*preview domain:\s*(\S+)/m, host) ??
      FORGEGRAPH_PLACEHOLDERS.previewDomain;
    forgegraph.productionDomain =
      pick(/^#\s*production domain:\s*(\S+)/m, host) ??
      FORGEGRAPH_PLACEHOLDERS.productionDomain;
    note(
      "forgegraph.server",
      server === undefined ? "default" : ".forgegraph.yaml",
    );
  }

  const spec: AppSpec = {
    version: FOUNDRY_SPEC_VERSION,
    name,
    displayName: toTitleCase(name),
    packageScope,
    preset,
    platforms,
    integrations: {
      sentry: flag("integrations.sentry", integrations?.sentry, "sentry"),
      stripe: flag("integrations.stripe", integrations?.stripe, "stripe"),
      revenuecat: flag(
        "integrations.revenuecat",
        integrations?.revenuecat,
        "revenuecat",
      ),
      notifications: flag(
        "integrations.notifications",
        integrations?.notifications,
        "notifications",
      ),
      email: {
        provider: provider(
          "integrations.email",
          integrations?.email,
          "email",
          "resend",
          ["resend", "sendgrid"],
        ),
      },
      realtime: {
        provider: provider(
          "integrations.realtime",
          integrations?.realtime,
          "realtime",
          "redis",
          ["redis"],
        ),
      },
      storage: {
        provider: provider(
          "integrations.storage",
          integrations?.storage,
          "storage",
          "r2",
          ["r2"],
        ),
      },
    },
    analytics,
    dataflare: {},
    forgegraph,
    saas: {
      ...NO_SAAS,
      bootstrap: flag("saas.bootstrap", undefined, "saas-bootstrap"),
    },
    operatorLane: flag("operatorLane", undefined, "operator-lane"),
    aiPack: flag("aiPack", undefined, "ai-pack"),
    provisionScript: flag("provisionScript", undefined, "provision-script"),
  };
  note("saas (other layers)", "default");
  note("dataflare", "default");

  return {
    spec: validSpec(spec),
    fields: fields.sort((a, b) =>
      a.path < b.path ? -1 : a.path > b.path ? 1 : 0,
    ),
  };
}
