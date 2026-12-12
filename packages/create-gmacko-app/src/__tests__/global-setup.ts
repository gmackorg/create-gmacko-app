import { execSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Builds the CLI (dist/index.js) once, before any test file runs.
 *
 * The scaffold, golden, lifecycle and bin suites spawn the built CLI. Building
 * it per file raced: vitest runs files in parallel workers, and tsup's
 * `clean: true` emptied dist/ under one worker while another was spawning
 * the CLI (CI run 701: MODULE_NOT_FOUND for dist/index.js). turbo's `test`
 * task only depends on `^build`, so nothing else builds it first.
 */
export default function setup(): void {
  const root = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../..",
  );
  execSync("pnpm build", { cwd: root, stdio: "pipe" });
}
