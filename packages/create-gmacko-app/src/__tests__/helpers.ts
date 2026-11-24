import { execSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import fs from "fs-extra";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
/** The repo root: runCli() scaffolds from this local copy of the template. */
export const TEMPLATE_REPO = path.resolve(__dirname, "../../../../");

export interface ScaffoldOptions {
  appName?: string;
  flags?: string[];
  cwd?: string;
  timeout?: number;
}

export interface ScaffoldResult {
  appName: string;
  appPath: string;
  exitCode: number;
  stdout: string;
  stderr: string;
}

export function getCliPath(): string {
  return path.join(__dirname, "../../dist/index.js");
}

const CLI_PACKAGE_ROOT = path.resolve(__dirname, "..", "..");
let cliBuilt = false;

/**
 * Make sure the CLI (dist/index.js) that the scaffold/e2e suites spawn via
 * runCli() exists. The vitest globalSetup (global-setup.ts) builds it once
 * before any file runs; this only builds when it is still missing (a file run
 * outside those configs). It never rebuilds an existing dist: tsup's
 * `clean: true` would empty it under a parallel worker that is spawning it.
 */
export function ensureCliBuilt(): void {
  if (cliBuilt || fs.existsSync(getCliPath())) {
    cliBuilt = true;
    return;
  }
  execSync("pnpm build", { cwd: CLI_PACKAGE_ROOT, stdio: "pipe" });
  cliBuilt = true;
}

/**
 * Whether a command is on PATH. Used to keep tests robust to tools that may not
 * be installed on every runner (e.g. `jj` is absent on CI ubuntu images).
 */
export function isCommandAvailable(command: string): boolean {
  try {
    execSync(`command -v ${command}`, { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

/**
 * Generate a unique app name for testing
 */
export function generateAppName(prefix = "test-app"): string {
  const suffix = randomBytes(4).toString("hex");
  return `${prefix}-${suffix}`;
}

/**
 * Get a temp directory for test output
 */
export function getTempDir(): string {
  const tempBase = process.env.RUNNER_TEMP || "/tmp";
  return path.join(tempBase, "create-gmacko-app-tests");
}

/**
 * Ensure temp directory exists
 */
export function ensureTempDir(): string {
  const tempDir = getTempDir();
  fs.ensureDirSync(tempDir);
  return tempDir;
}

/**
 * Clean up a test app directory
 */
export function cleanupApp(appPath: string): void {
  if (fs.existsSync(appPath)) {
    fs.removeSync(appPath);
  }
}

/**
 * Run the CLI with given options.
 *
 * Each scaffold is a full copy of this repo. Keeping every copy until
 * `afterAll` fills a small CI disk after about a dozen apps, and every later
 * scaffold then exits 1. Drop the previous app once the next one starts;
 * the calling test has already read the previous result.
 */
let previousAppPath: string | undefined;

export async function runCli(
  options: ScaffoldOptions = {},
): Promise<ScaffoldResult> {
  if (previousAppPath) {
    cleanupApp(previousAppPath);
    previousAppPath = undefined;
  }
  const appName = options.appName || generateAppName();
  const cwd = options.cwd || ensureTempDir();
  const appPath = path.join(cwd, appName);
  const cliPath = getCliPath();
  const timeout = options.timeout || 300000; // 5 minutes default

  const args = [cliPath, appName, ...(options.flags || [])];

  return new Promise((resolve, reject) => {
    let stdout = "";
    let stderr = "";

    const child = spawn("node", args, {
      cwd,
      env: {
        ...process.env,
        CI: "true",
        CREATE_GMACKO_APP_TEMPLATE_REPO: TEMPLATE_REPO,
      },
      stdio: ["pipe", "pipe", "pipe"],
    });

    const timer = setTimeout(() => {
      child.kill("SIGTERM");
      reject(new Error(`CLI timed out after ${timeout}ms`));
    }, timeout);

    child.stdout?.on("data", (data) => {
      stdout += data.toString();
    });

    child.stderr?.on("data", (data) => {
      stderr += data.toString();
    });

    child.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });

    child.on("close", (code) => {
      clearTimeout(timer);
      previousAppPath = appPath;
      resolve({
        appName,
        appPath,
        exitCode: code ?? 1,
        stdout,
        stderr,
      });
    });

    // Answer prompts with defaults by piping 'n' for provisioning question
    child.stdin?.write("n\n");
    child.stdin?.end();
  });
}

export interface CommandResult {
  success: boolean;
  stdout: string;
  stderr: string;
}

export interface RunInAppOptions {
  timeout?: number;
  env?: Record<string, string>;
}

/**
 * `execSync` with piped stdio throws an Error carrying the child's captured
 * `stdout`/`stderr` (strings here, since the call sets `encoding: "utf-8"`).
 * Both are optional, so a throw from anywhere else reads as empty output.
 */
interface ExecFailure extends Error {
  stdout?: string;
  stderr?: string;
}

function execFailure(cause: unknown): ExecFailure {
  // SAFETY: `stdout`/`stderr` are optional on ExecFailure, so this widening of
  // an Error can only ever produce `undefined` for a throw that did not come
  // from execSync — never a wrong string.
  return cause instanceof Error
    ? (cause as ExecFailure)
    : new Error(String(cause));
}

/**
 * Run a command in the generated app directory
 */
export function runInApp(
  appPath: string,
  command: string,
  options: RunInAppOptions = {},
): CommandResult {
  const timeout = options.timeout || 600000; // 10 minutes default

  try {
    const stdout = execSync(command, {
      cwd: appPath,
      timeout,
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env, CI: "true", ...options.env },
      encoding: "utf-8",
    });

    return { success: true, stdout: stdout || "", stderr: "" };
  } catch (error) {
    const failure = execFailure(error);
    return {
      success: false,
      stdout: failure.stdout || "",
      stderr: failure.stderr || "",
    };
  }
}

/**
 * Check if a file exists in the generated app
 */
export function fileExists(appPath: string, relativePath: string): boolean {
  return fs.existsSync(path.join(appPath, relativePath));
}

/**
 * Read a file from the generated app
 */
export function readFile(appPath: string, relativePath: string): string {
  return fs.readFileSync(path.join(appPath, relativePath), "utf-8");
}

/**
 * Read JSON from the generated app
 */
export function readJson<T = unknown>(
  appPath: string,
  relativePath: string,
): T {
  return fs.readJsonSync(path.join(appPath, relativePath));
}

/**
 * Create a mock .env for a generated app. Mirrors the keys `.env.example`
 * documents: the web lane reads these as Worker bindings (no DATABASE_URL,
 * the database is a local D1), Expo reads the EXPO_PUBLIC_* values, and the
 * operator lane reads GMACKO_API_*.
 */
export function createMockEnv(appPath: string): void {
  const envContent = `
# Mock environment for testing
STAGE="development"
APP_URL="http://localhost:3001"
AUTH_SECRET="test-secret-key-for-testing-only-32-chars"
AUTH_GITHUB_ID="test-github-client-id"
AUTH_GITHUB_SECRET="test-github-client-secret"
AUTH_GOOGLE_ID="test-google-client-id"
AUTH_GOOGLE_SECRET="test-google-client-secret"
BYPASS_MAGIC_LINK="true"
EXPO_PUBLIC_SENTRY_DSN_DEV="https://test@example.ingest.sentry.io/123"
EXPO_PUBLIC_SENTRY_DSN_STAGING="https://test@example.ingest.sentry.io/456"
EXPO_PUBLIC_SENTRY_DSN_PROD="https://test@example.ingest.sentry.io/789"
CLOUDFLARE_ACCOUNT_ID="test-cloudflare-account"
CLOUDFLARE_API_TOKEN="test-cloudflare-token"
GMACKO_API_URL="http://localhost:3001"
GMACKO_API_KEY="test-gmacko-api-key"
`;

  fs.writeFileSync(path.join(appPath, ".env"), envContent.trim());
}

/**
 * Expected file structure for different configurations
 */
export const EXPECTED_FILES = {
  core: [
    "package.json",
    "pnpm-workspace.yaml",
    "turbo.json",
    ".env.example",
    "packages/domain/package.json",
    "packages/api/package.json",
    "packages/api-client/package.json",
    "packages/db/package.json",
    "packages/db/migrations",
    "packages/auth/package.json",
    "packages/config/package.json",
    "packages/ui/package.json",
  ],
  withWeb: [
    "apps/web/package.json",
    "apps/web/vite.config.ts",
    "apps/web/wrangler.jsonc",
    "apps/web/src/server/worker.ts",
    "apps/web/src/server/runtime.ts",
    "apps/web/src/routes/__root.tsx",
    "apps/web/e2e",
  ],
  withStorybook: [
    "packages/ui/.storybook/main.ts",
    "packages/ui/.storybook/preview.tsx",
    "packages/ui/src/button.stories.tsx",
  ],
  withMobile: ["apps/expo/package.json", "apps/expo/app.config.ts"],
  withSentry: ["packages/monitoring/package.json"],
  withAnalytics: ["packages/analytics/package.json"],
  withAi: [
    ".opencode",
    "opencode.json",
    "CLAUDE.md",
    ".claude/skills/gstack/setup",
    ".claude/skills/create-gmacko-app-workflow/SKILL.md",
    "docs/ai/INITIAL_PROPOSAL.md",
  ],
  /** Never present in a scaffold: the pre-migration stack. */
  legacy: [
    "apps/nextjs",
    "packages/legacy-api",
    "packages/legacy-db",
    "packages/legacy-auth",
    "docker-compose.yml",
    "Dockerfile",
    ".dockerignore",
  ],
} as const;

/** The dependency fields of a workspace `package.json` this suite reads. */
interface WorkspacePackage {
  name?: string;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
}

const DEPENDENCY_FIELDS = [
  "dependencies",
  "devDependencies",
  "optionalDependencies",
  "peerDependencies",
] as const;

/**
 * Every workspace manifest of a generated app: the root plus each directory
 * `pnpm-workspace.yaml`'s `packages` globs name (`dir/*` or a plain path).
 */
export function workspaceManifests(
  appPath: string,
): Array<{ path: string; manifest: WorkspacePackage }> {
  const found: Array<{ path: string; manifest: WorkspacePackage }> = [];
  const add = (relativeDir: string) => {
    const file = path.join(appPath, relativeDir, "package.json");
    if (!fs.existsSync(file)) return;
    found.push({
      path: path.posix.join(relativeDir, "package.json"),
      manifest: fs.readJsonSync(file),
    });
  };
  add("");
  const workspace = fs.readFileSync(
    path.join(appPath, "pnpm-workspace.yaml"),
    "utf-8",
  );
  const block = /^packages:\n((?:[ \t]+-[^\n]*\n)+)/m.exec(workspace);
  const globs = (block?.[1] ?? "")
    .split("\n")
    .map((line) =>
      line
        .replace(/^\s*-\s*/, "")
        .replace(/["']/g, "")
        .trim(),
    )
    .filter(Boolean);
  for (const glob of globs) {
    if (!glob.endsWith("/*")) {
      add(glob);
      continue;
    }
    const base = glob.slice(0, -2);
    const dir = path.join(appPath, base);
    if (!fs.existsSync(dir)) continue;
    for (const entry of fs.readdirSync(dir).sort()) {
      add(path.posix.join(base, entry));
    }
  }
  return found;
}

/**
 * `workspace:` dependencies that name a package the scaffold does not have.
 * Each one fails `pnpm install` with ERR_PNPM_WORKSPACE_PKG_NOT_FOUND.
 */
export function danglingWorkspaceDeps(appPath: string): string[] {
  const manifests = workspaceManifests(appPath);
  const names = new Set(
    manifests.flatMap(({ manifest }) => (manifest.name ? [manifest.name] : [])),
  );
  const dangling: string[] = [];
  for (const { path: file, manifest } of manifests) {
    for (const field of DEPENDENCY_FIELDS) {
      for (const [dep, spec] of Object.entries(manifest[field] ?? {})) {
        if (spec.startsWith("workspace:") && !names.has(dep)) {
          dangling.push(`${file} ${field}: ${dep}`);
        }
      }
    }
  }
  return dangling;
}

/**
 * `patchedDependencies` entries (pnpm-workspace.yaml or the root
 * package.json's `pnpm` field) whose package no workspace manifest depends
 * on, or whose patch file is missing. pnpm fails the install on either
 * (ERR_PNPM_UNUSED_PATCH, ENOENT).
 */
export function unusedPatchedDependencies(appPath: string): string[] {
  const patches: Array<[string, string]> = [];
  const workspace = fs.readFileSync(
    path.join(appPath, "pnpm-workspace.yaml"),
    "utf-8",
  );
  const block = /^patchedDependencies:\n((?:[ \t]+[^\n]*\n?)+)/m.exec(
    workspace,
  );
  for (const line of (block?.[1] ?? "").split("\n")) {
    const entry =
      /^\s+["']?([^"':\s][^"']*?)["']?:\s*["']?([^"'\s]+)["']?\s*$/.exec(line);
    if (entry?.[1] && entry[2]) patches.push([entry[1], entry[2]]);
  }
  const rootPackage: {
    pnpm?: { patchedDependencies?: Record<string, string> };
  } = fs.readJsonSync(path.join(appPath, "package.json"));
  patches.push(...Object.entries(rootPackage.pnpm?.patchedDependencies ?? {}));

  const deps = new Set(
    workspaceManifests(appPath).flatMap(({ manifest }) =>
      DEPENDENCY_FIELDS.flatMap((field) => Object.keys(manifest[field] ?? {})),
    ),
  );
  const unused: string[] = [];
  for (const [key, file] of patches) {
    const at = key.lastIndexOf("@");
    const name = at > 0 ? key.slice(0, at) : key;
    if (!deps.has(name))
      unused.push(`${key}: no workspace package depends on ${name}`);
    if (!fs.existsSync(path.join(appPath, file)))
      unused.push(`${key}: ${file} is missing`);
  }
  return unused;
}
