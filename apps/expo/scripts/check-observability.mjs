#!/usr/bin/env node
/**
 * Pre-build observability gate.
 *
 * A store build (Preflight lanes internal / beta / store) must not ship with
 * crash reporting or analytics silently disabled, or with its API pointed at
 * the scaffold placeholder host. This is the build-time companion to the
 * runtime boot guard in `src/config/env-validation.ts` (which throws at app
 * launch in preview/production): it fails fast *before* a Preflight store
 * build is queued, so a developer running `pnpm build:prod` with a
 * half-configured profile finds out in seconds instead of after a runner build.
 *
 * Where the values come from: `preflight/build-profiles.json` is the build
 * environment Preflight hands the runner (`pnpm preflight:profiles` uploads
 * it), so the gate checks that lane's `environment` first. API_URL,
 * SENTRY_DSN and EXPO_PUBLIC_DATAFLARE_PROJECT are public values and belong there; only
 * SENTRY_AUTH_TOKEN-style secrets live in Preflight build_environment secrets.
 * Process env (the same keys, or the legacy EXPO_PUBLIC_* names) fills any key
 * the profile leaves empty.
 *
 * Analytics (Dataflare) is not gated: a build without
 * EXPO_PUBLIC_DATAFLARE_PROJECT simply reports nothing.
 *
 * Keep PLACEHOLDER_API_HOSTS in sync with `src/config/env-validation.ts`.
 *
 * Usage: node scripts/check-observability.mjs <lane-or-variant>
 *   internal | preview | staging      → the internal lane (APP_VARIANT preview)
 *   beta | store | production         → that lane (APP_VARIANT production)
 *   development / anything else       → skipped (local builds only)
 * SKIP_OBSERVABILITY_CHECK=1 skips the gate.
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

// Keep in sync with PLACEHOLDER_API_HOSTS in src/config/env-validation.ts.
const PLACEHOLDER_API_HOSTS = ["api.yourapp.com", "staging-api.yourapp.com"];

const LANE_FOR_TARGET = {
  internal: "internal",
  preview: "internal",
  staging: "internal",
  beta: "beta",
  store: "store",
  production: "store",
};

const target =
  process.argv[2] ??
  process.env.APP_VARIANT ??
  process.env.APP_ENV ??
  "production";
const lane = LANE_FOR_TARGET[target];

if (!lane) {
  console.log(`Observability gate: skipped for non-store variant "${target}".`);
  process.exit(0);
}

if (process.env.SKIP_OBSERVABILITY_CHECK === "1") {
  console.warn("Observability gate: SKIPPED via SKIP_OBSERVABILITY_CHECK=1.");
  process.exit(0);
}

const isProd = lane !== "internal";
const profilesPath = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../preflight/build-profiles.json",
);

/** The lane's non-secret build env from preflight/build-profiles.json. */
function readProfileEnvironment() {
  if (!existsSync(profilesPath)) return {};
  const profiles = JSON.parse(readFileSync(profilesPath, "utf-8"));
  const profile = Array.isArray(profiles)
    ? profiles.find((entry) => entry?.lane === lane)
    : undefined;
  return profile?.environment ?? {};
}

const profileEnv = readProfileEnvironment();

/** First non-empty value: the profile key, then process env keys in order. */
const pick = (profileKey, ...envKeys) => {
  // Profile env values are strings (the build-profiles PUT route rejects
  // anything else); absent keys read as "".
  const fromProfile = String(profileEnv[profileKey] ?? "");
  if (fromProfile.trim() !== "") {
    return fromProfile;
  }
  for (const key of [profileKey, ...envKeys]) {
    const value = process.env[key];
    if (value && value.trim() !== "") return value;
  }
  return undefined;
};

const apiUrl = pick(
  "API_URL",
  isProd ? "EXPO_PUBLIC_PRODUCTION_API_URL" : "EXPO_PUBLIC_STAGING_API_URL",
);
const sentryDsn = pick(
  "SENTRY_DSN",
  isProd ? "EXPO_PUBLIC_SENTRY_DSN_PROD" : "EXPO_PUBLIC_SENTRY_DSN_STAGING",
  "EXPO_PUBLIC_SENTRY_DSN",
);

const errors = [];

if (!apiUrl) {
  errors.push(`API URL is not set (environment.API_URL of the ${lane} lane).`);
} else {
  let host;
  try {
    const u = new URL(apiUrl);
    host = u.hostname;
    if (u.protocol !== "https:") {
      errors.push(`API URL must use HTTPS: ${apiUrl}`);
    }
  } catch {
    errors.push(`API URL is not a valid URL: ${apiUrl}`);
  }
  // Exact array membership on the already-parsed hostname (not a URL substring).
  // gmacko-standards-disable-next-line exact-host-check
  if (host && PLACEHOLDER_API_HOSTS.includes(host)) {
    errors.push(
      `API URL still points at the scaffold placeholder host: ${host}`,
    );
  }
}

if (!sentryDsn) {
  errors.push(
    "Sentry DSN is not set (environment.SENTRY_DSN; crash reporting would be disabled).",
  );
}

if (errors.length > 0) {
  console.error(`Observability gate FAILED for the ${lane} lane:`);
  for (const e of errors) {
    console.error(`  - ${e}`);
  }
  console.error(
    "\nFill in the lane's environment in apps/expo/preflight/build-profiles.json " +
      "(then `pnpm preflight:profiles`), or re-run with SKIP_OBSERVABILITY_CHECK=1.",
  );
  process.exit(1);
}

console.log(`Observability gate passed for the ${lane} lane.`);
