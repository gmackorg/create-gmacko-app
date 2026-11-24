/**
 * `add <name>`: the user-facing names `add` accepts, each a spec edit. The
 * spec stays the only source of what is installed; `add` edits it and the
 * engine installs whatever the edited spec resolves to. Platform switches
 * (`web`, `mobile`) are not offered: adding a whole app to an existing one
 * is not a safe in-place edit.
 *
 * | name                         | spec edit                                              |
 * | ---------------------------- | ------------------------------------------------------ |
 * | dataflare                    | analytics.web/native += dataflare (platforms the app has) |
 * | analytics.dataflare-web      | analytics.web += dataflare                             |
 * | analytics.dataflare-native   | analytics.native += dataflare                          |
 * | sentry                       | integrations.sentry = true                             |
 * | stripe                       | integrations.stripe = true                             |
 * | revenuecat                   | integrations.revenuecat = true                         |
 * | notifications                | integrations.notifications = true                      |
 * | email, email-resend          | integrations.email.provider = resend                   |
 * | realtime                     | integrations.realtime.provider = redis                 |
 * | storage                      | integrations.storage.provider = r2                     |
 * | forgegraph                   | forgegraph.enabled = true (+ placeholder server/domains) |
 * | operator-lane                | operatorLane = true                                    |
 * | ai, ai-pack                  | aiPack = true                                          |
 * | saas-bootstrap               | saas.bootstrap = true                                  |
 * | provision, provision-script  | provisionScript = true                                 |
 */
import type { AnalyticsProvider, AppSpec } from "@gmacko/foundry";
import { FORGEGRAPH_PLACEHOLDERS } from "../app-spec.js";
import { CommandError, EXIT } from "./exit.js";

type Edit = (spec: AppSpec) => void;

function addAnalytics(
  provider: AnalyticsProvider,
  where: "both" | "web" | "native",
): Edit {
  return (spec) => {
    const lanes: ("web" | "native")[] = [];
    if (where !== "native" && spec.platforms.web) lanes.push("web");
    if (where !== "web" && spec.platforms.mobile) lanes.push("native");
    if (lanes.length === 0) {
      throw new CommandError(
        EXIT.invalid,
        `${provider} ${where === "both" ? "" : `(${where}) `}needs the ${where === "native" ? "mobile" : "web"} platform, which this app does not have.`,
      );
    }
    for (const lane of lanes) {
      const list = spec.analytics[lane];
      if (!list.includes(provider)) list.push(provider);
      list.sort();
    }
  };
}

const FEATURES = new Map<string, Edit>([
  ["dataflare", addAnalytics("dataflare", "both")],
  ["analytics.dataflare-web", addAnalytics("dataflare", "web")],
  ["analytics.dataflare-native", addAnalytics("dataflare", "native")],
  [
    "sentry",
    (s) => {
      s.integrations.sentry = true;
    },
  ],
  [
    "stripe",
    (s) => {
      s.integrations.stripe = true;
    },
  ],
  [
    "revenuecat",
    (s) => {
      s.integrations.revenuecat = true;
    },
  ],
  [
    "notifications",
    (s) => {
      s.integrations.notifications = true;
    },
  ],
  [
    "email",
    (s) => {
      if (s.integrations.email.provider === "none") {
        s.integrations.email.provider = "resend";
      }
    },
  ],
  [
    "email-resend",
    (s) => {
      s.integrations.email.provider = "resend";
    },
  ],
  [
    "realtime",
    (s) => {
      s.integrations.realtime.provider = "redis";
    },
  ],
  [
    "storage",
    (s) => {
      s.integrations.storage.provider = "r2";
    },
  ],
  [
    "forgegraph",
    (s) => {
      s.forgegraph = {
        ...s.forgegraph,
        enabled: true,
        server: s.forgegraph.server ?? FORGEGRAPH_PLACEHOLDERS.server,
        previewDomain:
          s.forgegraph.previewDomain ?? FORGEGRAPH_PLACEHOLDERS.previewDomain,
        productionDomain:
          s.forgegraph.productionDomain ??
          FORGEGRAPH_PLACEHOLDERS.productionDomain,
      };
    },
  ],
  [
    "operator-lane",
    (s) => {
      s.operatorLane = true;
    },
  ],
  [
    "ai",
    (s) => {
      s.aiPack = true;
    },
  ],
  [
    "ai-pack",
    (s) => {
      s.aiPack = true;
    },
  ],
  [
    "saas-bootstrap",
    (s) => {
      s.saas.bootstrap = true;
    },
  ],
  [
    "provision",
    (s) => {
      s.provisionScript = true;
    },
  ],
  [
    "provision-script",
    (s) => {
      s.provisionScript = true;
    },
  ],
]);

export const FEATURE_NAMES: readonly string[] = [...FEATURES.keys()].sort();

/** Throws CommandError (exit 2) unless `add` knows `name`. */
export function assertFeature(name: string): Edit {
  const edit = FEATURES.get(name);
  if (edit === undefined && /posthog/i.test(name)) {
    throw new CommandError(
      EXIT.invalid,
      `PostHog is no longer part of the template: product analytics and feature flags run on Dataflare. Run "add dataflare" instead.`,
    );
  }
  if (edit === undefined) {
    throw new CommandError(
      EXIT.invalid,
      `Unknown capability or feature "${name}". add accepts: ${FEATURE_NAMES.join(", ")}.`,
    );
  }
  return edit;
}

/** The spec with `name` added. Throws CommandError for an unknown name. */
export function specWithFeature(spec: AppSpec, name: string): AppSpec {
  const edit = assertFeature(name);
  const next = structuredClone(spec);
  // `preset` records what the app was created from and is left as it was.
  edit(next);
  return next;
}
