import path from "node:path";
import type { AppSpec } from "../spec.js";

/**
 * Template → app naming, ported from create-gmacko-app's scaffold
 * (`updatePackageScope`, `renameWorkerNames`, `applyAppIdentity`,
 * `configureExpoApp`, the root package name) as pure text functions so
 * `create` (the global rename phase) and `add`/`upgrade`
 * (render incoming content before inserting it) produce the same bytes.
 */

export interface RenderNames {
  /** `@scope`, e.g. `@acme`. */
  readonly packageScope: string;
  /** The unscoped npm app name, e.g. `acme-app`. */
  readonly appName: string;
  readonly displayName: string;
}

/** The template's own names. */
export const TEMPLATE_SCOPE = "@gmacko";
export const TEMPLATE_WORKER_NAME = "gmacko-web";

/**
 * Files the rename rules apply to; the scaffold's list, unchanged. Content
 * in any other file is copied verbatim at create, so add/upgrade copy it
 * verbatim too.
 */
export const TEXT_EXTENSIONS: ReadonlySet<string> = new Set([
  ".json",
  ".jsonc",
  ".ts",
  ".tsx",
  ".js",
  ".mjs",
  ".css",
  ".md",
  ".yml",
  ".yaml",
  ".sh",
]);

export function namesFromSpec(spec: AppSpec): RenderNames {
  return {
    packageScope: spec.packageScope,
    appName: spec.name,
    displayName: spec.displayName,
  };
}

/** `<app>-web`: the Worker and D1 base name (scaffold `workerName`). */
export function workerNameFor(appName: string): string {
  return `${appName.replace(/^@[^/]+\//, "").replace(/[^a-z0-9-]/g, "-")}-web`;
}

/** True when the rename rules apply to a file at this repo path. */
export function isRenderedPath(repoPath: string): boolean {
  return TEXT_EXTENSIONS.has(path.posix.extname(repoPath));
}

/** A JS/JSON string-literal body for `value` (quotes and backslashes escaped). */
function literalBody(value: string): string {
  return JSON.stringify(value).slice(1, -1);
}

/** The template's local dev name: `portless gmacko` → https://gmacko.localhost. */
export const TEMPLATE_DEV_NAME = "gmacko";

/** The template root package.json's `name`. */
export const TEMPLATE_ROOT_NAME = "create-gmacko-app";

/**
 * Files outside `TEXT_EXTENSIONS` that spell out the local dev host. Only
 * the dev-host rule applies to them.
 */
export const DEV_HOST_FILES: ReadonlySet<string> = new Set([
  ".env.example",
  "flake.nix",
]);

/**
 * The app's local dev name (`portless <name>`, `https://<name>.localhost`):
 * the app name as one DNS label.
 */
export function localDevName(appName: string): string {
  const label = appName
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 63)
    .replace(/-$/, "");
  return label || "app";
}

/**
 * The local dev host: every `gmacko.localhost` (emulate's OAuth redirect
 * URIs and seed emails, docs, tests) and `portless gmacko`, which must agree
 * or emulated sign-in breaks.
 */
function renderDevHost(text: string, names: RenderNames): string {
  const devName = localDevName(names.appName);
  if (devName === TEMPLATE_DEV_NAME) return text;
  return text
    .replace(
      new RegExp(`\\b${TEMPLATE_DEV_NAME}\\.localhost\\b`, "g"),
      () => `${devName}.localhost`,
    )
    .replace(
      new RegExp(`\\bportless ${TEMPLATE_DEV_NAME}\\b`, "g"),
      () => `portless ${devName}`,
    );
}

/**
 * Applies the app's names to template text:
 * - `@gmacko/<pkg>` → `<scope>/<pkg>`, except the external published
 *   `@gmacko/emulate` and `@gmacko/cloudfault`;
 * - the word `gmacko-web` → `<app>-web`;
 * - the local dev host (`gmacko.localhost`, `portless gmacko`);
 * - the web app's page title (`const TITLE = "…";`), and the template
 *   author's Twitter handle lines are dropped: an app sets its own.
 * Idempotent for the template's own names; pure. Path-specific rules (the
 * Expo identity, portless and root package names) are `renderFile`'s.
 */
export function renderText(text: string, names: RenderNames): string {
  let out = text;
  const worker = workerNameFor(names.appName);
  if (worker !== TEMPLATE_WORKER_NAME) {
    out = out.replace(
      new RegExp(`\\b${TEMPLATE_WORKER_NAME}\\b`, "g"),
      () => worker,
    );
  }
  if (names.packageScope !== TEMPLATE_SCOPE) {
    out = out.replace(
      /@gmacko\/(?!(?:emulate|cloudfault)\b)/g,
      () => `${names.packageScope}/`,
    );
  }
  return renderDevHost(out, names)
    .replace(
      /^const TITLE = "[^"\n]*";$/gm,
      () => `const TITLE = ${JSON.stringify(names.displayName)};`,
    )
    .replace(
      /^[ \t]*\{ name: "twitter:(?:site|creator)", content: "@jullerino" \},\n/gm,
      "",
    );
}

/** The Expo identity: bundle id segment, display names, slug and scheme. */
function renderExpoConfig(text: string, names: RenderNames): string {
  const sanitizedId = names.appName.replace(/[^a-z0-9-]/gi, "").toLowerCase();
  const bundleSegment = sanitizedId.replace(/-/g, "");
  const display = literalBody(names.displayName);
  return text
    .replace(
      /const base = "com\.gmacko\.app";/g,
      () => `const base = "com.gmacko.${bundleSegment}";`,
    )
    .replace(/return "Gmacko";/g, () => `return "${display}";`)
    .replace(
      /return "Gmacko \(Preview\)";/g,
      () => `return "${display} (Preview)";`,
    )
    .replace(/return "Gmacko \(Dev\)";/g, () => `return "${display} (Dev)";`)
    .replace(/slug: "gmacko",/g, () => `slug: "${sanitizedId}",`)
    .replace(/scheme: "gmacko",/g, () => `scheme: "${sanitizedId}",`);
}

/** The Preflight OTA manifest URL is keyed by the Expo slug. */
function renderOtaUrl(text: string, names: RenderNames): string {
  const sanitizedId = names.appName.replace(/[^a-z0-9-]/gi, "").toLowerCase();
  return text.replace(
    /\/api\/preflight\/v1\/ota\/gmacko"/g,
    () => `/api/preflight/v1/ota/${sanitizedId}"`,
  );
}

/** A naming rule for one template file. */
type PathRule = (text: string, names: RenderNames) => string;

/** Rules that apply to one template file only, by repo path. */
const PATH_RULES: ReadonlyMap<string, PathRule> = new Map<string, PathRule>([
  ["apps/expo/app.config.ts", renderExpoConfig],
  ["apps/expo/preflight/build-profiles.json", renderOtaUrl],
  // portless's app and route names are the local dev name.
  [
    "portless.json",
    (text, names) =>
      text.replace(
        new RegExp(`"name": "${TEMPLATE_DEV_NAME}"`, "g"),
        () => `"name": ${JSON.stringify(localDevName(names.appName))}`,
      ),
  ],
  // The workspace root is the app.
  [
    "package.json",
    (text, names) =>
      text.replace(
        new RegExp(`^(\\s*)"name": "${TEMPLATE_ROOT_NAME}"`, "m"),
        (_match, indent: string) =>
          `${indent}"name": ${JSON.stringify(names.appName)}`,
      ),
  ],
]);

/** True when `renderFile` may change a file at this repo path. */
export function isNamedPath(repoPath: string): boolean {
  return (
    isRenderedPath(repoPath) ||
    DEV_HOST_FILES.has(path.posix.basename(repoPath))
  );
}

/**
 * Renders a template file's content (or a part of it) for the app at
 * `repoPath`: `renderText` for text files plus that path's own rules, only
 * the dev-host rule for `DEV_HOST_FILES`, nothing for any other file.
 */
export function renderFile(
  repoPath: string,
  text: string,
  names: RenderNames | null,
): string {
  if (names === null) return text;
  if (DEV_HOST_FILES.has(path.posix.basename(repoPath))) {
    return renderDevHost(text, names);
  }
  if (!isRenderedPath(repoPath)) return text;
  const rule = PATH_RULES.get(repoPath);
  const out = renderText(text, names);
  return rule === undefined ? out : rule(out, names);
}
