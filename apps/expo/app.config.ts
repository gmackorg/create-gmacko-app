import { existsSync } from "node:fs";
import path from "node:path";

import type { ConfigContext, ExpoConfig } from "expo/config";

// Three build variants (development / preview / production). `APP_VARIANT` is set
// per Preflight lane in preflight/build-profiles.json (internal → preview,
// beta/store → production), or inline for local expo commands. Each variant
// gets its own bundle id + name so all three install side-by-side; store builds
// are produced by Preflight (.forgejo/workflows/mobile-production.yml or
// `pnpm build:prod`). See docs/mobile/preflight-release.md.
const APP_VARIANT = process.env.APP_VARIANT ?? "development";
const API_URL = process.env.API_URL ?? "http://localhost:3001";
const ASSOCIATED_DOMAIN =
  process.env.EXPO_PUBLIC_APP_DOMAIN ?? "change-me.example.com";

const SENTRY_DSN = process.env.SENTRY_DSN;

// Preflight (builds, OTA updates, native push). PREFLIGHT_PUSH_REGISTER_KEY is
// the app's public `pfpr_` key: it can only register this app's device tokens,
// so it is safe to ship in the binary. Never put the `pfps_` send key here.
const PREFLIGHT_URL =
  process.env.PREFLIGHT_URL ?? "https://preflight.forgegraf.com";
const PREFLIGHT_APP_ID = process.env.PREFLIGHT_APP_ID;
const PREFLIGHT_PUSH_REGISTER_KEY = process.env.PREFLIGHT_PUSH_REGISTER_KEY;

/**
 * OTA updates from Preflight's Expo Updates manifest route:
 *
 *   PREFLIGHT_OTA_URL = https://preflight.forgegraf.com/api/preflight/v1/ota/<expo-slug>
 *
 * The route picks the update by the `expo-channel-name` header (one channel
 * per variant: development / preview / production), `expo-platform` and
 * `expo-runtime-version` (the appVersion policy below). With
 * `certs/ota-code-signing.pem` present (from
 * POST /api/preflight/v1/apps/:id/ota/code-signing), the binary only accepts
 * updates Preflight signed with that key (keyid "main", rsa-v1_5-sha256).
 * The URL, channel and certificate are compiled into the binary: changing
 * them needs a new store build.
 */
export const OTA_CODE_SIGNING_CERTIFICATE = "./certs/ota-code-signing.pem";

export const getUpdatesConfig = (
  projectRoot: string,
  variant: string = APP_VARIANT,
  otaUrl: string | undefined = process.env.PREFLIGHT_OTA_URL,
): ExpoConfig["updates"] => {
  const channel =
    variant === "production" || variant === "preview" ? variant : "development";
  const hasCodeSigning = existsSync(
    path.join(projectRoot, OTA_CODE_SIGNING_CERTIFICATE),
  );
  const updates: NonNullable<ExpoConfig["updates"]> = {
    enabled: Boolean(otaUrl),
    fallbackToCacheTimeout: 0,
    requestHeaders: { "expo-channel-name": channel },
  };
  if (otaUrl) {
    updates.url = otaUrl;
  }
  if (hasCodeSigning) {
    updates.codeSigningCertificate = OTA_CODE_SIGNING_CERTIFICATE;
    updates.codeSigningMetadata = { keyid: "main", alg: "rsa-v1_5-sha256" };
  }
  return updates;
};

const getAppName = (): string => {
  switch (APP_VARIANT) {
    case "production":
      return "Gmacko";
    case "preview":
      return "Gmacko (Preview)";
    default:
      return "Gmacko (Dev)";
  }
};

const getBundleId = (): string => {
  // Scaffold note: replace these app identifiers and domains before store submission.
  const base = "com.gmacko.app";
  switch (APP_VARIANT) {
    case "production":
      return base;
    case "preview":
      return `${base}.preview`;
    default:
      return `${base}.dev`;
  }
};

/** One entry of `ExpoConfig["plugins"]`: a plugin id, optionally with options. */
type ExpoPlugin = NonNullable<ExpoConfig["plugins"]>[number];

const getSentryConfig = (): ExpoPlugin | null => {
  if (!SENTRY_DSN) return null;

  return [
    "@sentry/react-native/expo",
    {
      organization: process.env.SENTRY_ORG,
      project: process.env.SENTRY_PROJECT,
    },
  ];
};

export default ({ config, projectRoot }: ConfigContext): ExpoConfig => {
  const sentryPlugin = getSentryConfig();
  const plugins: ExpoConfig["plugins"] = [
    "expo-apple-authentication",
    // gmacko:begin pairing.native.camera
    [
      "expo-camera",
      {
        cameraPermission:
          "Allow $(PRODUCT_NAME) to use the camera to scan sign-in QR codes.",
      },
    ],
    // gmacko:end pairing.native.camera
    "expo-localization",
    "expo-router",
    // Raises pod targets below the app's iOS floor; Xcode 27.2 rejects
    // anything under 15.0 (FORGE-442).
    "./plugins/with-ios-pod-deployment-target",
    "expo-secure-store",
    "expo-web-browser",
    [
      "expo-splash-screen",
      {
        backgroundColor: "#E4E4E7",
        image: "./assets/icon-light.png",
        dark: {
          backgroundColor: "#18181B",
          image: "./assets/icon-dark.png",
        },
      },
    ],
  ];

  if (sentryPlugin) {
    plugins.push(sentryPlugin);
  }

  return {
    ...config,
    name: getAppName(),
    slug: "gmacko",
    scheme: "gmacko",
    version: "0.1.0",
    orientation: "portrait",
    icon: "./assets/icon-light.png",
    userInterfaceStyle: "automatic",
    updates: getUpdatesConfig(projectRoot),
    runtimeVersion: {
      policy: "appVersion",
    },
    assetBundlePatterns: ["**/*"],
    ios: {
      bundleIdentifier: getBundleId(),
      supportsTablet: true,
      usesAppleSignIn: true,
      associatedDomains: [`applinks:${ASSOCIATED_DOMAIN}`],
      icon: {
        light: "./assets/icon-light.png",
        dark: "./assets/icon-dark.png",
      },
      infoPlist: {
        CFBundleDisplayName: getAppName(),
      },
    },
    android: {
      package: getBundleId(),
      intentFilters: [
        {
          action: "VIEW",
          autoVerify: true,
          data: [
            {
              scheme: "https",
              host: ASSOCIATED_DOMAIN,
              pathPrefix: "/",
            },
          ],
          category: ["BROWSABLE", "DEFAULT"],
        },
      ],
      adaptiveIcon: {
        foregroundImage: "./assets/icon-light.png",
        backgroundColor: "#1F104A",
      },
    },
    extra: {
      APP_VARIANT,
      API_URL,
      SENTRY_DSN,
      PREFLIGHT_URL,
      PREFLIGHT_APP_ID,
      PREFLIGHT_PUSH_REGISTER_KEY,
    },
    experiments: {
      tsconfigPaths: true,
      typedRoutes: true,
      reactCanary: true,
      reactCompiler: true,
    },
    plugins,
  };
};
