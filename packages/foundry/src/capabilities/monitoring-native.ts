import type { CapabilityDefinition } from "../capability.js";
import { MOBILE, MONITORING, workspaceDependency } from "./selectors.js";

/**
 * The Expo app's use of `@gmacko/monitoring/native`: the providers' Sentry and
 * Preflight init, the error boundary's reports, and the dependency entry.
 * `expo-providers` regenerates apps/expo/src/providers.tsx and
 * `expo-error-boundary` rewrites the boundary's report handler exactly as the
 * scaffolder did when the package was pruned.
 */
export const monitoringNative: CapabilityDefinition = {
  id: "monitoring.native",
  version: 1,
  description:
    "Sentry and Preflight reporting wired into the Expo app's providers and error boundary.",
  when: { allOf: [MOBILE, MONITORING] },
  requires: [{ target: "monitoring" }, { target: "platform.mobile" }],
  regions: [
    {
      kind: "marker",
      file: "apps/expo/src/providers.tsx",
      id: "monitoring.native.import",
    },
    {
      kind: "marker",
      file: "apps/expo/src/providers.tsx",
      id: "monitoring.native.init",
    },
    {
      kind: "marker",
      file: "apps/expo/src/components/error-boundary.tsx",
      id: "monitoring.native.import",
    },
    {
      kind: "marker",
      file: "apps/expo/src/components/error-boundary.tsx",
      id: "monitoring.native.report",
    },
    {
      kind: "marker",
      file: "apps/expo/src/components/error-boundary.tsx",
      id: "monitoring.native.preflight-report",
    },
    {
      kind: "json",
      file: "apps/expo/package.json",
      pointer: workspaceDependency("monitoring"),
    },
  ],
  transforms: ["expo-providers", "expo-error-boundary"],
  transformInputs: [
    "apps/expo/src/providers.tsx",
    "apps/expo/src/components/error-boundary.tsx",
  ],
  absent: { retainUnlessPruned: true },
};
