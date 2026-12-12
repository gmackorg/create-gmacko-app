import * as p from "@clack/prompts";
import type { AnalyticsProvider } from "@gmacko/foundry";
import pc from "picocolors";

import {
  type AnalyticsInput,
  FORGEGRAPH_DEFAULT,
  type IntegrationChoices,
  mergeSpecInput,
  type Preset,
  presetIntegrations,
  type RunOptions,
  type SaasChoices,
  type SpecInput,
  toTitleCase,
} from "./app-spec.js";

/** Printed whenever the realtime integration is on; see packages/realtime/README.md. */
export const REALTIME_WARNING =
  "Realtime (Redis + BullMQ) is Node-only: the web app runs on Cloudflare Workers and cannot use it. packages/realtime is kept for a separately deployed Node service (a queue consumer, a bot) that owns its own Redis.";

type RunInput = Partial<Omit<RunOptions, "template">>;

export interface PromptAnswers {
  spec: SpecInput;
  run: Omit<RunOptions, "template">;
}

interface Choice<T extends string> {
  value: T;
  label: string;
  hint?: string;
}

/**
 * The questions the CLI asks, as an interface so a test can answer them
 * without a terminal. `clackUi` is the real one.
 */
const KANBANGER_PROJECT =
  /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

export interface PromptUi {
  intro(title: string): void;
  warn(message: string): void;
  text(question: {
    message: string;
    placeholder?: string;
    defaultValue: string;
    validate?: (value: string | undefined) => string | undefined;
  }): Promise<string>;
  multiselect<T extends string>(question: {
    message: string;
    options: Choice<T>[];
    initialValues: T[];
    required: boolean;
  }): Promise<T[]>;
  select<T extends string>(question: {
    message: string;
    options: Choice<T>[];
    initialValue: T;
  }): Promise<T>;
  confirm(question: {
    message: string;
    initialValue: boolean;
  }): Promise<boolean>;
}

function cancelled(): never {
  p.cancel("Operation cancelled.");
  process.exit(0);
}

/** Unwraps a clack answer, exiting on Ctrl-C. */
function answer<T>(value: T): Exclude<T, symbol> {
  if (p.isCancel(value)) cancelled();
  // SAFETY: `p.isCancel` is the only way clack signals a non-answer (its
  // cancel `unique symbol`), and it returned false, so `value` is the answer
  // the prompt was asked for.
  return value as Exclude<T, symbol>;
}

/**
 * clack's `Option<T>` is a conditional type that TypeScript cannot resolve
 * for a generic `T`.
 */
function clackOptions<T extends string>(options: Choice<T>[]): p.Option<T>[] {
  // SAFETY: for any `T extends string` (a primitive), clack's `Option<T>` is
  // `{ value: T; label?: string; hint?: string; disabled?: boolean }`, which
  // every `Choice<T>` satisfies.
  return options as p.Option<T>[];
}

export const clackUi: PromptUi = {
  intro: (title) => p.intro(title),
  warn: (message) => p.log.warn(message),
  text: async (question) => answer(await p.text(question)),
  multiselect: async (question) =>
    answer(
      await p.multiselect({
        ...question,
        options: clackOptions(question.options),
      }),
    ),
  select: async (question) =>
    answer(
      await p.select({ ...question, options: clackOptions(question.options) }),
    ),
  confirm: async (question) => answer(await p.confirm(question)),
};

/**
 * Asks for everything the flags did not decide. `pre` holds what the flags
 * did: each of those questions is skipped, and the flag's value is the
 * answer, exactly as under `--yes`.
 */
export async function runPrompts(
  appName: string,
  pre: SpecInput = {},
  preRun: RunInput = {},
  ui: PromptUi = clackUi,
): Promise<PromptAnswers> {
  ui.intro(pc.bgCyan(pc.black(" create-gmacko-app ")));
  const confirm = (message: string, initialValue: boolean) =>
    ui.confirm({ message, initialValue });

  const asked: SpecInput = {};

  asked.displayName = await ui.text({
    message: "What is your app display name?",
    placeholder: toTitleCase(appName),
    defaultValue: toTitleCase(appName),
    validate: (value) => {
      if (value === undefined) return "Display name is required";
      if (value.length === 0) return "Display name is required";
      if (value.length > 50)
        return "Display name must be 50 characters or less";
    },
  });

  const preWeb = pre.platforms?.web;
  const preMobile = pre.platforms?.mobile;
  if (preWeb === undefined && preMobile === undefined) {
    const platforms = await ui.multiselect({
      message: "Which platforms?",
      options: [
        {
          value: "web",
          label: "Web (TanStack Start + Effect on Cloudflare Workers, D1)",
          hint: "recommended",
        },
        { value: "mobile", label: "Mobile (Expo)", hint: "recommended" },
      ],
      initialValues: ["web", "mobile"],
      required: true,
    });
    asked.platforms = {
      web: platforms.includes("web"),
      mobile: platforms.includes("mobile"),
    };
  }
  // A platform flag answers the question; the other platform keeps its
  // default (on), as under --yes.
  const platforms = {
    web: preWeb ?? asked.platforms?.web ?? true,
    mobile: preMobile ?? asked.platforms?.mobile ?? true,
  };

  if (pre.packageScope === undefined) {
    asked.packageScope = await ui.text({
      message: "Package scope for workspace packages?",
      placeholder: "@gmacko",
      defaultValue: "@gmacko",
      validate: (value) => {
        if (value === undefined) return "Scope must start with @";
        if (!value.startsWith("@")) return "Scope must start with @";
        if (value.includes(" ")) return "Scope cannot contain spaces";
      },
    });
  }

  // `--integrations` is a full custom choice: no preset, no picker.
  if (pre.integrations === undefined) {
    const preset = await ui.select<Preset>({
      message: "Choose an integration preset",
      options: [
        {
          value: "core",
          label: "Core only",
          hint: "No optional integrations",
        },
        {
          value: "recommended",
          label: "Recommended",
          hint: "Sentry + Dataflare analytics",
        },
        {
          value: "everything",
          label: "Everything",
          hint: "All integrations enabled (realtime is Node-only)",
        },
        {
          value: "custom",
          label: "Custom",
          hint: "Choose individually",
        },
      ],
      initialValue: "recommended",
    });
    asked.preset = preset;
    if (preset === "custom") {
      asked.integrations = await promptCustomIntegrations(ui);
      if (pre.analytics === undefined) {
        asked.analytics = await promptAnalytics(ui, platforms);
      }
    }
  }

  if (pre.forgegraph?.enabled === undefined) {
    asked.forgegraph = {
      enabled: await confirm(
        "Enable ForgeGraph deployment (.forgegraph.yaml, forge:* scripts)?",
        FORGEGRAPH_DEFAULT,
      ),
    };
  }

  if (platforms.web && pre.kanbanger?.project === undefined) {
    const project = await ui.text({
      message:
        "Kanbanger project UUID for agent feedback (provide_feedback)? Leave blank to set it up later",
      placeholder: "blank: feedback answers 503 until configured",
      defaultValue: "",
      validate: (value) => {
        const trimmed = value?.trim() ?? "";
        if (trimmed !== "" && !KANBANGER_PROJECT.test(trimmed)) {
          return "Paste the project's UUID (kanbanger project list --json), or leave blank";
        }
      },
    });
    if (project.trim() !== "") asked.kanbanger = { project: project.trim() };
  }

  const integrations =
    pre.integrations ??
    asked.integrations ??
    presetIntegrations(
      asked.preset === undefined || asked.preset === "custom"
        ? "core"
        : asked.preset,
    );
  if (integrations.realtime.provider !== "none") {
    ui.warn(REALTIME_WARNING);
  }

  asked.saas = await promptSaasLayers(ui, pre.saas ?? {});
  if (asked.saas.operatorApis === true) asked.operatorLane = true;

  if (pre.aiPack === undefined) {
    asked.aiPack = await confirm("Include Gmacko AI workflow system?", true);
  }
  const aiPack = pre.aiPack ?? asked.aiPack ?? true;

  if (pre.saas?.bootstrap === undefined && aiPack) {
    asked.saas.bootstrap = await confirm(
      "Add the optional Claude SaaS bootstrap pack (office-hours -> autoplan -> design-consultation + local follow-up skills)?",
      false,
    );
  }

  if (pre.provisionScript === undefined) {
    asked.provisionScript = await confirm("Include provisioning script?", true);
  }

  const prune =
    preRun.prune ??
    (await confirm("Prune unused integrations from the repo?", false));
  const install = preRun.install ?? (await confirm("Run pnpm install?", true));
  const git =
    preRun.git ?? (await confirm("Initialize a git repository?", true));

  return {
    // Flags last: an explicit flag always wins over an answer.
    spec: mergeSpecInput(asked, pre),
    run: { prune, install, git },
  };
}

const SAAS_QUESTIONS: ReadonlyArray<
  readonly [Exclude<keyof SaasChoices, "bootstrap">, string]
> = [
  ["collaboration", "Add collaboration layers (members and invites)?"],
  ["billing", "Add billing and plans?"],
  ["metering", "Add metering and usage rollups?"],
  ["support", "Add support surfaces (contact, tickets, FAQ, changelog)?"],
  [
    "launch",
    "Add launch controls (maintenance, signup, allowlists, waitlist)?",
  ],
  ["referrals", "Add referral and invite growth tools?"],
  [
    "operatorApis",
    "Add operator APIs (shared CLI + MCP wrappers over the HTTP API, admin-scoped keys)?",
  ],
];

async function promptSaasLayers(
  ui: PromptUi,
  pre: Partial<SaasChoices>,
): Promise<Partial<SaasChoices>> {
  const asked: Partial<SaasChoices> = {};
  for (const [key, message] of SAAS_QUESTIONS) {
    if (pre[key] !== undefined) continue;
    asked[key] = await ui.confirm({ message, initialValue: false });
  }
  return asked;
}

async function promptCustomIntegrations(
  ui: PromptUi,
): Promise<IntegrationChoices> {
  const selected = await ui.multiselect({
    message: "Enable integrations",
    options: [
      { value: "sentry", label: "Sentry (monitoring)", hint: "recommended" },
      { value: "stripe", label: "Stripe (payments)", hint: "web" },
      {
        value: "revenuecat",
        label: "RevenueCat (mobile IAP)",
        hint: "mobile",
      },
      { value: "notifications", label: "Push Notifications", hint: "mobile" },
      { value: "email", label: "Email" },
      {
        value: "realtime",
        label: "Realtime + Jobs (Redis + BullMQ)",
        hint: "Node services only; not supported on the Workers web app",
      },
      { value: "storage", label: "Storage (Cloudflare R2)" },
    ],
    initialValues: ["sentry"],
    required: false,
  });

  const selectedSet = new Set(selected);

  let emailProvider: "resend" | "sendgrid" | "none" = "none";
  if (selectedSet.has("email")) {
    emailProvider = await ui.select<"resend" | "sendgrid">({
      message: "Email provider?",
      options: [
        { value: "resend", label: "Resend" },
        { value: "sendgrid", label: "SendGrid" },
      ],
      initialValue: "resend",
    });
  }

  return {
    sentry: selectedSet.has("sentry"),
    stripe: selectedSet.has("stripe"),
    revenuecat: selectedSet.has("revenuecat"),
    notifications: selectedSet.has("notifications"),
    email: { provider: emailProvider },
    realtime: { provider: selectedSet.has("realtime") ? "redis" : "none" },
    // R2 is the only provider: it is a binding on the app's own Worker, so
    // there is nothing to sign up for and no key to paste.
    storage: { provider: selectedSet.has("storage") ? "r2" : "none" },
  };
}

type AnalyticsPick = "none" | "dataflare";

const ANALYTICS_PICKS: Readonly<
  Record<AnalyticsPick, readonly AnalyticsProvider[]>
> = {
  none: [],
  dataflare: ["dataflare"],
};

async function pickAnalytics(
  ui: PromptUi,
  platform: string,
): Promise<AnalyticsProvider[]> {
  const pick = await ui.select<AnalyticsPick>({
    message: `Analytics for ${platform}?`,
    options: [
      { value: "none", label: "None" },
      {
        value: "dataflare",
        label: "Dataflare",
        hint: "recommended; cookieless, observe.gmac.io",
      },
    ],
    initialValue: "dataflare",
  });
  return [...ANALYTICS_PICKS[pick]];
}

/** The custom preset's per-platform analytics picker. */
async function promptAnalytics(
  ui: PromptUi,
  platforms: {
    web: boolean;
    mobile: boolean;
  },
): Promise<AnalyticsInput> {
  return {
    mode: "per-platform",
    web: platforms.web ? await pickAnalytics(ui, "the web app") : [],
    native: platforms.mobile ? await pickAnalytics(ui, "the mobile app") : [],
  };
}
