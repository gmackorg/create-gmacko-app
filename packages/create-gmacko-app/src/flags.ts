/**
 * Command-line flags to a partial spec and partial run options. Only flags
 * the user actually passed produce a value: `--yes` fills the rest with
 * defaults, interactive mode asks for the rest. Either way an explicit flag
 * means the same thing.
 */
import type { AnalyticsProvider } from "@gmacko/foundry";
import type {
  AnalyticsInput,
  IntegrationChoices,
  RunOptions,
  SpecInput,
} from "./app-spec.js";

/**
 * The commander flags this CLI reads, in commander's camelCase. Options that
 * only take effect through another flag (`--storage-provider`, which the
 * `--integrations` list drives) are absent because nothing consumes them.
 *
 * `--no-install`, `--no-git`, `--no-ai` and `--no-provision` are declared
 * without a positive twin, so commander defaults them to `true`: only `false`
 * says the user passed the flag.
 */
export interface CliFlags {
  yes?: boolean;
  y?: boolean;
  prune?: boolean;
  install?: boolean;
  git?: boolean;
  ai?: boolean;
  provision?: boolean;
  web?: boolean;
  mobile?: boolean;
  saasCollaboration?: boolean;
  saasBilling?: boolean;
  saasMetering?: boolean;
  saasSupport?: boolean;
  saasLaunch?: boolean;
  saasReferrals?: boolean;
  saasOperatorApis?: boolean;
  saasBootstrap?: boolean;
  operatorLane?: boolean;
  integrations?: string;
  emailProvider?: string;
  forgegraph?: boolean;
  packageScope?: string;
  forgegraphServer?: string;
  forgegraphPreviewDomain?: string;
  forgegraphProductionDomain?: string;
  /** The Kanbanger project UUID `provide_feedback` files issues in. */
  kanbangerProject?: string;
  /** Print the reconcile plan and exit without writing. */
  plan?: boolean;
  /** With `plan`: canonical JSON. */
  json?: boolean;
}

/** The tokens `--integrations` accepts. */
export const INTEGRATION_TOKENS = [
  "sentry",
  "dataflare",
  "forgegraph",
  "stripe",
  "revenuecat",
  "notifications",
  "email",
  "realtime",
  "storage",
] as const;

/**
 * `--email-provider` is free text on the command line; anything other than the
 * one alternative provider falls back to the default the prompts use.
 */
function emailProviderFrom(value: string | undefined): "resend" | "sendgrid" {
  return value === "sendgrid" ? "sendgrid" : "resend";
}

export interface ParsedIntegrations {
  integrations: IntegrationChoices;
  /** The `dataflare` token, applied to every platform the app has. */
  analytics: AnalyticsInput;
  /** True when the list names `forgegraph`. */
  forgegraph: boolean;
}

/** Parses a comma-separated `--integrations` list. */
export function parseIntegrationsList(
  list: string,
  emailProvider?: string,
): ParsedIntegrations {
  const set = new Set(
    list
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean),
  );
  const providers: AnalyticsProvider[] = [];
  // `posthog` is a legacy alias: PostHog was removed (CREA-15) and the
  // token now selects Dataflare, its replacement, so old scripts still work.
  if (set.has("dataflare") || set.has("posthog")) providers.push("dataflare");
  return {
    integrations: {
      sentry: set.has("sentry"),
      stripe: set.has("stripe"),
      revenuecat: set.has("revenuecat"),
      notifications: set.has("notifications"),
      email: {
        provider: set.has("email") ? emailProviderFrom(emailProvider) : "none",
      },
      realtime: { provider: set.has("realtime") ? "redis" : "none" },
      storage: { provider: set.has("storage") ? "r2" : "none" },
    },
    analytics: { mode: "all", providers },
    forgegraph: set.has("forgegraph"),
  };
}

/** `true` when passed, otherwise "not chosen". */
function onlyIfTrue(value: boolean | undefined): true | undefined {
  return value === true ? true : undefined;
}

/** `false` when the `--no-*` flag was passed, otherwise "not chosen". */
function onlyIfFalse(value: boolean | undefined): false | undefined {
  return value === false ? false : undefined;
}

/** The part of the spec the passed flags decide. */
export function flagsToSpecInput(flags: CliFlags): SpecInput {
  const parsed =
    flags.integrations !== undefined
      ? parseIntegrationsList(flags.integrations, flags.emailProvider)
      : undefined;

  // A ForgeGraph server or domain only has a use in .forgegraph.yaml, so
  // naming one turns ForgeGraph on, as does `--forgegraph` or the
  // `forgegraph` token in `--integrations`.
  const forgegraphOn =
    flags.forgegraph === true ||
    parsed?.forgegraph === true ||
    Boolean(
      flags.forgegraphServer ||
        flags.forgegraphPreviewDomain ||
        flags.forgegraphProductionDomain,
    );

  return {
    packageScope: flags.packageScope || undefined,
    platforms: { web: flags.web, mobile: flags.mobile },
    preset: parsed ? "custom" : undefined,
    integrations: parsed?.integrations,
    analytics: parsed?.analytics,
    forgegraph: {
      // `--integrations` is the whole set: without the token, ForgeGraph is off.
      enabled: forgegraphOn ? true : parsed ? false : undefined,
      server: flags.forgegraphServer || undefined,
      previewDomain: flags.forgegraphPreviewDomain || undefined,
      productionDomain: flags.forgegraphProductionDomain || undefined,
    },
    saas: {
      collaboration: onlyIfTrue(flags.saasCollaboration),
      billing: onlyIfTrue(flags.saasBilling),
      metering: onlyIfTrue(flags.saasMetering),
      support: onlyIfTrue(flags.saasSupport),
      launch: onlyIfTrue(flags.saasLaunch),
      referrals: onlyIfTrue(flags.saasReferrals),
      operatorApis: onlyIfTrue(flags.saasOperatorApis),
      bootstrap: onlyIfTrue(flags.saasBootstrap),
    },
    operatorLane: onlyIfTrue(flags.operatorLane),
    aiPack: onlyIfFalse(flags.ai),
    provisionScript: onlyIfFalse(flags.provision),
    kanbanger: { project: flags.kanbangerProject || undefined },
  };
}

/** The run options the passed flags decide. */
export function flagsToRunInput(
  flags: CliFlags,
): Partial<Omit<RunOptions, "template">> {
  const run: Partial<Omit<RunOptions, "template">> = {};
  if (flags.prune === true) run.prune = true;
  if (flags.install === false) run.install = false;
  if (flags.git === false) run.git = false;
  return run;
}

/** Run options for `--yes`: the passed flags over the defaults. */
export function resolveRunOptions(
  input: Partial<Omit<RunOptions, "template">>,
  template: RunOptions["template"],
): RunOptions {
  return {
    install: input.install ?? true,
    git: input.git ?? true,
    prune: input.prune ?? false,
    template,
  };
}
