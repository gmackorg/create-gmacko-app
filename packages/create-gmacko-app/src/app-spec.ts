/**
 * toSpec: every way this CLI is driven (`--yes` flags, interactive prompts,
 * or both) ends in one validated `AppSpec`, the desired state of the app.
 * Everything that is not desired state (install, repository init, prune, the
 * template to copy) is a `RunOptions` of this one invocation.
 */
import {
  type AnalyticsProvider,
  type AppSpec,
  canonicalJson,
  FOUNDRY_SPEC_VERSION,
  type JsonValue,
  parseSpec,
} from "@gmacko/foundry";

export type Preset = AppSpec["preset"];
export type IntegrationChoices = AppSpec["integrations"];
export type SaasChoices = AppSpec["saas"];

/** One CLI invocation's settings; none of them is recorded in the spec. */
export interface RunOptions {
  /** Run `pnpm install` after scaffolding. */
  install: boolean;
  /** Initialize a jj (or git) repository. */
  git: boolean;
  /**
   * Delete the packages (and web wiring) of integrations that are off.
   * Without it they stay, inert behind their `integrations.*` flags: the
   * engine's `prune` option (capabilities marked `retainUnlessPruned`).
   */
  prune: boolean;
  /**
   * Where the template comes from: a local directory or a git URL, and for
   * git the branch or tag to clone (default `template-v<CLI version>`; see
   * template-source.ts).
   */
  template: { source: string; ref?: string | undefined };
}

export const DEFAULT_TEMPLATE_REPO =
  "https://github.com/gmackorg/create-gmacko-app.git";

/**
 * The template source: `CREATE_GMACKO_APP_TEMPLATE_REPO` (a git URL or a
 * local checkout, which the tests use) and `CREATE_GMACKO_APP_TEMPLATE_REF`
 * (a branch or tag; git sources only; unset clones this CLI's
 * `template-v<version>` tag).
 */
export function templateFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): RunOptions["template"] {
  return {
    source: env.CREATE_GMACKO_APP_TEMPLATE_REPO ?? DEFAULT_TEMPLATE_REPO,
    ref: env.CREATE_GMACKO_APP_TEMPLATE_REF || undefined,
  };
}

/** How an analytics choice was made before the platforms are known. */
export type AnalyticsInput =
  /** These providers on every platform the app has (`--integrations`). */
  | { readonly mode: "all"; readonly providers: readonly AnalyticsProvider[] }
  /** An explicit list per platform (the custom picker). */
  | {
      readonly mode: "per-platform";
      readonly web: readonly AnalyticsProvider[];
      readonly native: readonly AnalyticsProvider[];
    };

/**
 * A partial answer to "what app?": flags give some fields, prompts others.
 * `undefined` means "not chosen"; `toSpec` fills it from the preset or the
 * default.
 */
export interface SpecInput {
  displayName?: string | undefined;
  packageScope?: string | undefined;
  platforms?: { web?: boolean | undefined; mobile?: boolean | undefined };
  preset?: Preset | undefined;
  /** The full integration set; set only for a custom choice. */
  integrations?: IntegrationChoices | undefined;
  analytics?: AnalyticsInput | undefined;
  forgegraph?: {
    enabled?: boolean | undefined;
    server?: string | undefined;
    previewDomain?: string | undefined;
    productionDomain?: string | undefined;
  };
  saas?: Partial<SaasChoices>;
  operatorLane?: boolean | undefined;
  aiPack?: boolean | undefined;
  provisionScript?: boolean | undefined;
  /** The Kanbanger project `provide_feedback` files issues in (a UUID). */
  kanbanger?: { project?: string | undefined };
}

function deepFreeze<T extends object>(value: T): T {
  for (const member of Object.values(value)) {
    if (member instanceof Object) deepFreeze(member);
  }
  return Object.freeze(value);
}

const NO_INTEGRATIONS: IntegrationChoices = deepFreeze({
  sentry: false,
  stripe: false,
  revenuecat: false,
  notifications: false,
  email: { provider: "none" },
  realtime: { provider: "none" },
  storage: { provider: "none" },
});

/** The integration set each named preset selects. Frozen: copy before use. */
export const PRESET_INTEGRATIONS: Readonly<
  Record<Exclude<Preset, "custom">, IntegrationChoices>
> = deepFreeze({
  core: NO_INTEGRATIONS,
  recommended: { ...NO_INTEGRATIONS, sentry: true },
  everything: {
    sentry: true,
    stripe: true,
    revenuecat: true,
    notifications: true,
    email: { provider: "resend" },
    realtime: { provider: "redis" },
    storage: { provider: "r2" },
  },
});

/** The analytics providers each named preset puts on every platform. */
export const PRESET_ANALYTICS: Readonly<
  Record<Exclude<Preset, "custom">, readonly AnalyticsProvider[]>
> = deepFreeze({
  core: [],
  // Dataflare is the only analytics provider (PostHog was removed, CREA-15).
  recommended: ["dataflare"],
  everything: ["dataflare"],
});

export const NO_SAAS: SaasChoices = deepFreeze({
  collaboration: false,
  billing: false,
  metering: false,
  support: false,
  launch: false,
  referrals: false,
  operatorApis: false,
  bootstrap: false,
});

/** ForgeGraph placeholders, written when ForgeGraph is on and no flag names one. */
export const FORGEGRAPH_PLACEHOLDERS = deepFreeze({
  server: "https://forge.example.com",
  previewDomain: "change-me.preview.example.com",
  productionDomain: "change-me.example.com",
});

/** Whether ForgeGraph is on when neither a flag nor a prompt chose. */
export const FORGEGRAPH_DEFAULT = false;

/** A fresh, mutable copy of a preset's integrations. */
export function presetIntegrations(
  preset: Exclude<Preset, "custom">,
): IntegrationChoices {
  return structuredClone(PRESET_INTEGRATIONS[preset]);
}

export function toTitleCase(str: string): string {
  return str
    .split(/[-_]/)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");
}

function sortedUnique(list: readonly AnalyticsProvider[]): AnalyticsProvider[] {
  return [...new Set(list)].sort();
}

function resolveAnalytics(
  input: AnalyticsInput | undefined,
  preset: Preset,
  platforms: AppSpec["platforms"],
): AppSpec["analytics"] {
  const choice: AnalyticsInput = input ?? {
    mode: "all",
    providers: preset === "custom" ? [] : PRESET_ANALYTICS[preset],
  };
  const web = choice.mode === "all" ? choice.providers : choice.web;
  const native = choice.mode === "all" ? choice.providers : choice.native;
  // A platform the app does not have gets no analytics, whatever was asked.
  return {
    web: platforms.web ? sortedUnique(web) : [],
    native: platforms.mobile ? sortedUnique(native) : [],
  };
}

/** The members of `value` that are not `undefined`. */
function defined<T extends object>(value: T | undefined): Partial<T> {
  // SAFETY: dropping `undefined` members of a T leaves a Partial<T>.
  return Object.fromEntries(
    Object.entries(value ?? {}).filter(([, v]) => v !== undefined),
  ) as Partial<T>;
}

/** Field-by-field merge: a value in `over` wins over one in `base`. */
export function mergeSpecInput(base: SpecInput, over: SpecInput): SpecInput {
  return {
    ...base,
    ...defined(over),
    platforms: { ...base.platforms, ...defined(over.platforms) },
    forgegraph: { ...base.forgegraph, ...defined(over.forgegraph) },
    saas: { ...base.saas, ...defined(over.saas) },
    kanbanger: { ...base.kanbanger, ...defined(over.kanbanger) },
  };
}

/**
 * Builds and validates the spec. Unchosen fields take the preset's (default
 * `recommended`) or the CLI's defaults. Throws foundry's
 * `SpecValidationError` when the result is not a valid AppSpec.
 */
export function toSpec(appName: string, input: SpecInput = {}): AppSpec {
  const preset = input.preset ?? "recommended";
  const platforms = {
    web: input.platforms?.web ?? true,
    mobile: input.platforms?.mobile ?? true,
  };
  const integrations =
    input.integrations !== undefined
      ? structuredClone(input.integrations)
      : presetIntegrations(preset === "custom" ? "core" : preset);
  const saas: SaasChoices = { ...NO_SAAS, ...defined(input.saas) };
  const forgegraphEnabled = input.forgegraph?.enabled ?? FORGEGRAPH_DEFAULT;
  const forgegraph: AppSpec["forgegraph"] = { enabled: forgegraphEnabled };
  if (forgegraphEnabled) {
    forgegraph.server =
      input.forgegraph?.server ?? FORGEGRAPH_PLACEHOLDERS.server;
    forgegraph.previewDomain =
      input.forgegraph?.previewDomain ?? FORGEGRAPH_PLACEHOLDERS.previewDomain;
    forgegraph.productionDomain =
      input.forgegraph?.productionDomain ??
      FORGEGRAPH_PLACEHOLDERS.productionDomain;
  }

  const spec: AppSpec = {
    version: FOUNDRY_SPEC_VERSION,
    name: appName,
    displayName: input.displayName ?? toTitleCase(appName),
    packageScope: input.packageScope ?? "@gmacko",
    preset,
    platforms,
    integrations,
    analytics: resolveAnalytics(input.analytics, preset, platforms),
    dataflare: {},
    forgegraph,
    saas,
    // --saas-operator-apis needs the lane that serves them.
    operatorLane: (input.operatorLane ?? false) || saas.operatorApis,
    aiPack: input.aiPack ?? true,
    provisionScript: input.provisionScript ?? true,
  };
  // Optional in the spec: absent unless a project was chosen, so specs
  // written without it stay byte-for-byte the same.
  const kanbangerProject = input.kanbanger?.project?.trim().toLowerCase();
  if (kanbangerProject) spec.kanbanger = { project: kanbangerProject };
  // The one path to an AppSpec is through foundry's validator.
  return parseSpec(canonicalJson(spec));
}

/** `app.spec.json`: the validated spec, sorted keys, no timestamps. */
export function serializeSpec(spec: AppSpec): string {
  return formatJson(JSON.parse(canonicalJson(spec)));
}

const LINE_WIDTH = 80;

/**
 * JSON laid out the way the generated app's `biome check` formats it, so a
 * file the scaffolder writes passes the app's own `pnpm format:check`:
 * two-space indent, objects expanded, an array of scalars on one line when
 * it fits in 80 columns.
 */
export function formatJson(value: JsonValue): string {
  return `${formatValue(value, "", 0)}\n`;
}

function formatValue(value: JsonValue, indent: string, prefix: number): string {
  if (Array.isArray(value)) {
    if (value.length === 0) return "[]";
    const scalars = value.every((item) => !(item instanceof Object));
    const inline = `[${value.map((item) => JSON.stringify(item)).join(", ")}]`;
    // `prefix` is the text before the value on its line; +1 for a comma.
    if (scalars && indent.length + prefix + inline.length + 1 <= LINE_WIDTH) {
      return inline;
    }
    const inner = `${indent}  `;
    return `[\n${value
      .map((item) => `${inner}${formatValue(item, inner, 0)}`)
      .join(",\n")}\n${indent}]`;
  }
  if (value instanceof Object) {
    const entries = Object.entries(value).filter(
      ([, member]) => member !== undefined,
    );
    if (entries.length === 0) return "{}";
    const inner = `${indent}  `;
    return `{\n${entries
      .map(([key, member]) => {
        const label = `${JSON.stringify(key)}: `;
        // SAFETY: `undefined` members were filtered out above.
        return `${inner}${label}${formatValue(member as JsonValue, inner, label.length)}`;
      })
      .join(",\n")}\n${indent}}`;
  }
  return JSON.stringify(value);
}
