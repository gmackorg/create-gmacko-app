import type { TransformDefinition } from "../transform.js";
import { MOBILE_APP_DIR, restoreFromTemplate } from "./shared.js";

/** apps/expo files that carry other capabilities' regions (owned by nobody). */
export const MOBILE_HOST_FILES = [
  `${MOBILE_APP_DIR}/app.config.ts`,
  `${MOBILE_APP_DIR}/package.json`,
  `${MOBILE_APP_DIR}/src/app/index.tsx`,
  `${MOBILE_APP_DIR}/src/components/error-boundary.tsx`,
  `${MOBILE_APP_DIR}/src/providers.tsx`,
] as const;

/**
 * The parts of platform.mobile that are not owned paths: on remove whatever
 * is left of apps/expo goes; on add the host files come back from the
 * template, named by the engine's renderer.
 */
export const mobileAppShell: TransformDefinition = {
  name: "mobile-app-shell",
  phase: "structure",
  run(ctx) {
    if (ctx.mode === "remove") {
      if (ctx.app.exists(MOBILE_APP_DIR)) ctx.app.remove(MOBILE_APP_DIR);
      return;
    }
    if (ctx.mode === "add") restoreFromTemplate(ctx, MOBILE_HOST_FILES);
  },
};
