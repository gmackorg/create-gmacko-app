import type { TransformDefinition } from "../transform.js";
import {
  parsePackageJson,
  restoreFromTemplate,
  WEB_APP_DIR,
  writeJson,
} from "./shared.js";

/** apps/web files that carry other capabilities' regions (owned by nobody). */
export const WEB_HOST_FILES = [
  `${WEB_APP_DIR}/package.json`,
  `${WEB_APP_DIR}/src/routes/settings.tsx`,
  `${WEB_APP_DIR}/vitest.fault.config.ts`,
  `${WEB_APP_DIR}/wrangler.jsonc`,
] as const;

/** Without a web app, `pnpm dev` runs the emulators alone. */
export const DEV_WITHOUT_WEB = "pnpm dev:emulate";

const ROOT_PACKAGE = "package.json";

/**
 * The parts of platform.web that are not owned paths or regions. On remove:
 * whatever is left of apps/web (the host files, stubs other capabilities
 * wrote) goes, and the root `dev` script stops starting the web app
 * (scaffold.ts `removeWebApp`). On add: the host files and the template's
 * `dev` script come back.
 */
export const webAppShell: TransformDefinition = {
  name: "web-app-shell",
  phase: "content",
  run(ctx) {
    if (ctx.mode === "remove") {
      if (ctx.app.exists(WEB_APP_DIR)) ctx.app.remove(WEB_APP_DIR);
      if (ctx.app.exists(ROOT_PACKAGE)) {
        const root = parsePackageJson(ctx.app.readText(ROOT_PACKAGE));
        root.scripts = { ...root.scripts, dev: DEV_WITHOUT_WEB };
        writeJson(ctx, ROOT_PACKAGE, root);
      }
      return;
    }
    if (ctx.mode !== "add") return;
    restoreFromTemplate(ctx, WEB_HOST_FILES);
    if (!ctx.app.exists(ROOT_PACKAGE) || !ctx.template.exists(ROOT_PACKAGE)) {
      return;
    }
    const dev = parsePackageJson(ctx.template.readText(ROOT_PACKAGE)).scripts
      ?.dev;
    if (dev === undefined) return;
    const root = parsePackageJson(ctx.app.readText(ROOT_PACKAGE));
    root.scripts = { ...root.scripts, dev: ctx.render(dev) };
    writeJson(ctx, ROOT_PACKAGE, root);
  },
};
