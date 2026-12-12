import type { CapabilityDefinition } from "../capability.js";
import type { RegistrySource } from "../registry.js";
import { aiPack } from "./ai-pack.js";
import { analytics } from "./analytics.js";
import { analyticsDataflareNative } from "./analytics-dataflare-native.js";
import { analyticsDataflareWeb } from "./analytics-dataflare-web.js";
import { analyticsNative } from "./analytics-native.js";
import { analyticsWeb } from "./analytics-web.js";
import { appBase } from "./app-base.js";
import { email } from "./email.js";
import { emailResend } from "./email-resend.js";
import { forgegraph } from "./forgegraph.js";
import { monitoring } from "./monitoring.js";
import { monitoringNative } from "./monitoring-native.js";
import { notifications } from "./notifications.js";
import { operatorCore } from "./operator-core.js";
import { operatorLane } from "./operator-lane.js";
import { pairingNative } from "./pairing-native.js";
import { pairingWeb } from "./pairing-web.js";
import { platformMobile } from "./platform-mobile.js";
import { platformWeb } from "./platform-web.js";
import { provisionScript } from "./provision-script.js";
import { realtime } from "./realtime.js";
import { revenuecat } from "./revenuecat.js";
import { saasBootstrap } from "./saas-bootstrap.js";
import { sentry } from "./sentry.js";
import { storage } from "./storage.js";
import { storageWeb } from "./storage-web.js";
import { stripe } from "./stripe.js";
import { stripeWeb } from "./stripe-web.js";
import { STUBS } from "./stubs.js";

/**
 * Every capability of the template. Each maps one user choice in today's
 * CLI (or the part of one that lives in a given app) onto owned paths,
 * regions, stubs and transforms.
 */
export const CAPABILITIES: readonly CapabilityDefinition[] = [
  aiPack,
  analytics,
  analyticsDataflareNative,
  analyticsDataflareWeb,
  analyticsNative,
  analyticsWeb,
  appBase,
  email,
  emailResend,
  forgegraph,
  monitoring,
  monitoringNative,
  notifications,
  operatorCore,
  operatorLane,
  pairingNative,
  pairingWeb,
  platformMobile,
  platformWeb,
  provisionScript,
  realtime,
  revenuecat,
  saasBootstrap,
  sentry,
  storage,
  storageWeb,
  stripe,
  stripeWeb,
];

/** What `validateRegistry(registrySource, KNOWN_TRANSFORMS)` checks. */
export const registrySource: RegistrySource = {
  capabilities: CAPABILITIES,
  stubs: STUBS,
};

/** Transform names the engine registers (`transformTable`'s keys). */
export const KNOWN_TRANSFORMS = [
  "bootstrap-playbook",
  "claude-bootstrap-block",
  "expo-error-boundary",
  "expo-providers",
  "forgegraph-config",
  "integrations-config",
  "mobile-app-shell",
  "operator-mcp-entry",
  "readme-profile",
  "scaffolder-tooling",
  "storage-web-bindings",
  "unused-patches",
  "web-app-shell",
] as const;

export { STUBS } from "./stubs.js";
