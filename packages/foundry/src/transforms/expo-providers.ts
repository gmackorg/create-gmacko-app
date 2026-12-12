import type { TransformDefinition } from "../transform.js";
import { MOBILE_APP_DIR } from "./shared.js";

export const EXPO_PROVIDERS_PATH = `${MOBILE_APP_DIR}/src/providers.tsx`;

/** What apps/expo/src/providers.tsx still wires up. */
export interface ExpoProvidersKeep {
  readonly sentry: boolean;
}

const CONFIG_IMPORT = /^import \{ integrations \} from "[^"\n]+\/config";\n/m;
const ENV_IMPORT = /^import \{ env \} from "\.\/config\/env";\n/m;
const REACT_WITH_EFFECT = 'import { useEffect, useState } from "react";';
const REACT_WITHOUT_EFFECT = 'import { useState } from "react";';
const I18N_EN_IMPORT =
  /^import en from "[^"\n]+\/i18n\/messages\/en\.json";\n/m;
const LOCALE_IMPORT = 'import { getStoredLocale } from "./utils/i18n";\n';

/**
 * The imports of apps/expo/src/providers.tsx that its regions use. The
 * Sentry/Preflight init is a marker region (`monitoring.native.*`) that the
 * engine fills or empties; what the region cannot own is the imports it
 * uses: `integrations`, `env` and `useEffect`. Unused they fail the app's
 * typecheck, so they go with the region and come back with it. Every marker stays.
 * `scope` is the app's package scope, for the config import it restores.
 */
export function settleExpoProviderImports(
  source: string,
  keep: ExpoProvidersKeep,
  scope: string,
): string {
  let out = source;
  if (!keep.sentry) {
    out = out.replace(CONFIG_IMPORT, "").replace(ENV_IMPORT, "");
  } else {
    if (!CONFIG_IMPORT.test(out)) {
      const at = I18N_EN_IMPORT.exec(out);
      if (at !== null) {
        out = `${out.slice(0, at.index)}import { integrations } from "${scope}/config";\n${out.slice(at.index)}`;
      }
    }
    if (!ENV_IMPORT.test(out) && out.includes(LOCALE_IMPORT)) {
      out = out.replace(
        LOCALE_IMPORT,
        `import { env } from "./config/env";\n${LOCALE_IMPORT}`,
      );
    }
  }
  return keep.sentry
    ? out.replace(REACT_WITHOUT_EFFECT, REACT_WITH_EFFECT)
    : out.replace(REACT_WITH_EFFECT, REACT_WITHOUT_EFFECT);
}

/**
 * Converges the shared imports of apps/expo/src/providers.tsx on what the
 * app holds. Registered on monitoring.native, so it runs whenever it is
 * created, added or removed.
 */
export const expoProviders: TransformDefinition = {
  name: "expo-providers",
  phase: "content",
  run(ctx) {
    if (!ctx.holds("platform.mobile") || !ctx.app.exists(EXPO_PROVIDERS_PATH)) {
      return;
    }
    const source = ctx.app.readText(EXPO_PROVIDERS_PATH);
    const next = settleExpoProviderImports(
      source,
      { sentry: ctx.holds("monitoring.native") },
      // At create the rename phase follows and renames the scope.
      ctx.mode === "create" ? "@gmacko" : ctx.spec.packageScope,
    );
    if (next !== source) ctx.app.writeText(EXPO_PROVIDERS_PATH, next);
  },
};
