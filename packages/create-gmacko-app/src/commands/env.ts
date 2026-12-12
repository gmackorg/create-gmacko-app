/**
 * The env an app is configured with, as `doctor` reads it: `.env.example`
 * at the app root, overridden key by key by `.env` at the app root (the file
 * `apps/web/.env` links to). Read-only; values are only tested for being
 * non-empty and are never printed.
 */
import fs from "node:fs";
import path from "node:path";

const LINE = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/;

export function parseDotenv(text: string): Map<string, string> {
  const values = new Map<string, string>();
  for (const line of text.split(/\r?\n/)) {
    if (/^\s*#/.test(line)) continue;
    const match = LINE.exec(line);
    if (match === null) continue;
    let value = (match[2] ?? "").trim();
    const quoted = /^(['"])(.*)\1$/.exec(value);
    if (quoted !== null) value = quoted[2] ?? "";
    else value = value.replace(/\s+#.*$/, "").trim();
    values.set(match[1] ?? "", value);
  }
  return values;
}

export function appEnv(root: string): Map<string, string> {
  const merged = new Map<string, string>();
  for (const file of [".env.example", ".env"]) {
    const abs = path.join(root, file);
    if (!fs.existsSync(abs)) continue;
    for (const [key, value] of parseDotenv(fs.readFileSync(abs, "utf8"))) {
      merged.set(key, value);
    }
  }
  return merged;
}

const set = (env: Map<string, string>, key: string) =>
  (env.get(key) ?? "") !== "";

/**
 * Dataflare's configuration rule (`doctor`'s `unconfigured`):
 * - `analytics.dataflare-web` is configured when at least one capture path
 *   has both its host and project set: the browser
 *   (`VITE_DATAFLARE_HOST` + `VITE_DATAFLARE_PROJECT`) or the Worker
 *   (`DATAFLARE_HOST` + `DATAFLARE_PROJECT`);
 * - `analytics.dataflare-native` is configured when
 *   `EXPO_PUBLIC_DATAFLARE_PROJECT` is set (the Expo client uses the
 *   library's default host).
 * "Set" means a non-empty value after `.env` overrides `.env.example`.
 * Returns the missing variables, or `null` when configured or not Dataflare.
 */
export function dataflareMissing(
  capability: string,
  env: Map<string, string>,
): string[] | null {
  if (capability === "analytics.dataflare-web") {
    const browser = ["VITE_DATAFLARE_HOST", "VITE_DATAFLARE_PROJECT"];
    const worker = ["DATAFLARE_HOST", "DATAFLARE_PROJECT"];
    if (browser.every((k) => set(env, k)) || worker.every((k) => set(env, k))) {
      return null;
    }
    return [...browser, ...worker].filter((k) => !set(env, k));
  }
  if (capability === "analytics.dataflare-native") {
    return set(env, "EXPO_PUBLIC_DATAFLARE_PROJECT")
      ? null
      : ["EXPO_PUBLIC_DATAFLARE_PROJECT"];
  }
  return null;
}
