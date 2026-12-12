import * as p from "@clack/prompts";
import { exec, execSync } from "child_process";
import { existsSync, readFileSync, writeFileSync } from "fs";
import path from "path";
import pc from "picocolors";
import { promisify } from "util";

import { type DataflareUi, provisionDataflare } from "./dataflare.js";

const execAsync = promisify(exec);

export interface ProvisionConfig {
  projectPath: string;
  appName: string;
  /** Human-readable app name (Preflight's display name); defaults to appName. */
  displayName?: string;
  /** The workspace package scope (`--package-scope`), e.g. "@acme"; defaults to "@gmacko". */
  packageScope?: string;
  /** The production domain from .forgegraph.yaml, when one was given. */
  productionDomain?: string;
  platforms: {
    web: boolean;
    mobile: boolean;
  };
}

interface CliTool {
  name: string;
  command: string;
  installHint: string;
}

const CLI_TOOLS = {
  gh: {
    name: "GitHub CLI",
    command: "gh",
    installHint: "brew install gh",
  },
  tea: {
    name: "Gitea CLI (tea)",
    command: "tea",
    installHint: "brew install tea",
  },
  preflight: {
    name: "Preflight CLI",
    command: "preflight",
    installHint:
      "go install github.com/gmackorg/preflight/cmd/preflight@latest",
  },
} satisfies Record<string, CliTool>;

function isCliInstalled(command: string): boolean {
  try {
    execSync(`which ${command}`, { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

function isCliAuthenticated(command: string): boolean {
  try {
    switch (command) {
      case "gh":
        execSync("gh auth status", { stdio: "ignore" });
        return true;
      default:
        return false;
    }
  } catch {
    return false;
  }
}

/**
 * A failed `exec` rejects with an Error whose message already carries the
 * command line and the child's exit status.
 */
function commandFailureMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

async function runCommand(
  command: string,
  cwd: string,
): Promise<{ success: boolean; output: string }> {
  try {
    const { stdout, stderr } = await execAsync(command, { cwd });
    return { success: true, output: stdout || stderr };
  } catch (error) {
    return { success: false, output: commandFailureMessage(error) };
  }
}

async function provisionGitRepo(config: ProvisionConfig): Promise<boolean> {
  const hasGh = isCliInstalled("gh");
  const hasTea = isCliInstalled("tea");

  if (!hasGh && !hasTea) {
    p.log.warn(
      "No Git hosting CLI found. Install GitHub CLI (gh) or Gitea CLI (tea)",
    );
    return false;
  }

  const options: { value: string; label: string }[] = [];
  if (hasGh) options.push({ value: "gh", label: "GitHub" });
  if (hasTea) options.push({ value: "tea", label: "Gitea" });
  options.push({ value: "skip", label: "Skip" });

  const provider = await p.select({
    message: "Where would you like to host your repository?",
    options,
  });

  if (p.isCancel(provider) || provider === "skip") {
    return false;
  }

  const visibility = await p.select({
    message: "Repository visibility?",
    options: [
      { value: "private", label: "Private" },
      { value: "public", label: "Public" },
    ],
    initialValue: "private",
  });

  if (p.isCancel(visibility)) {
    return false;
  }

  const spinner = p.spinner();
  spinner.start("Creating repository...");

  let result: { success: boolean; output: string };

  if (provider === "gh") {
    if (!isCliAuthenticated("gh")) {
      spinner.stop("Not authenticated");
      p.log.warn("Please run `gh auth login` first");
      return false;
    }
    result = await runCommand(
      `gh repo create ${config.appName} --${visibility} --source=. --remote=origin --push`,
      config.projectPath,
    );
  } else {
    result = await runCommand(
      `tea repo create --name ${config.appName} --${visibility === "private" ? "private" : "public"}`,
      config.projectPath,
    );
  }

  if (result.success) {
    spinner.stop("Repository created!");
    return true;
  } else {
    spinner.stop("Failed to create repository");
    p.log.error(result.output);
    return false;
  }
}

/**
 * Deployment guidance for the web lane: one Cloudflare Worker and one D1 per
 * stage, orchestrated by ForgeGraph (docs/DEPLOYMENT.md in the generated app).
 */
async function provisionForgeGraph(config: ProvisionConfig): Promise<boolean> {
  if (!config.platforms.web) {
    return false;
  }

  const shouldSetup = await p.confirm({
    message: "Show ForgeGraph + Cloudflare deployment steps?",
    initialValue: true,
  });

  if (p.isCancel(shouldSetup) || !shouldSetup) {
    return false;
  }

  const forgeGraphPath = path.resolve(config.projectPath, "../ForgeGraph");
  const hasLocalReference = existsSync(forgeGraphPath);
  const worker = workerName(config.appName);

  p.log.info("Deployment guidance (Cloudflare Workers + D1 via ForgeGraph):");
  p.log.message(
    pc.cyan(
      `1. Create the stage databases once and paste their ids into apps/web/wrangler.jsonc:\n   pnpm -F @gmacko/web exec wrangler d1 create ${worker}-staging\n   pnpm -F @gmacko/web exec wrangler d1 create ${worker}\n   pnpm -F @gmacko/web exec wrangler d1 create ${worker}-preview`,
    ),
  );
  p.log.message(
    pc.cyan(
      `2. Put the stage secrets in ForgeGraph (forge secret set KEY --stage staging), then push them: pnpm secrets:push --stage staging`,
    ),
  );
  p.log.message(
    pc.cyan(
      `3. Deploy: pnpm deploy:staging (applies the pending D1 migrations, then wrangler deploy); ForgeGraph runs the same script from .forgegraph.yaml.`,
    ),
  );
  if (hasLocalReference) {
    p.log.message(
      pc.cyan(
        `4. Use the local ForgeGraph repo at ${forgeGraphPath} and register the app with forge.`,
      ),
    );
    p.log.message(
      pc.cyan(
        `   Example flow: forge login --server <forgegraph-url> --token <token>`,
      ),
    );
    p.log.message(
      pc.cyan(
        `   Then: pnpm forge:apply && forge deploy create staging --wait`,
      ),
    );
  }

  return true;
}

export const DEFAULT_PREFLIGHT_URL = "https://preflight.forgegraf.com";
const MOBILE_DIR = "apps/expo";
const BUILD_PROFILES_FILE = `${MOBILE_DIR}/preflight/build-profiles.json`;

/** The Preflight app record for the generated Expo app (POST /apps body). */
export interface PreflightAppRegistration {
  workspaceId: string;
  displayName: string;
  packageName: string;
  packagePath: string;
  expoSlug: string;
  iosBundleId: string;
  androidPackage: string;
}

/**
 * Reads the generated app's identity from apps/expo (package.json and
 * app.config.ts, after the scaffolder renamed them), so the Preflight record
 * matches what the store builds will produce.
 */
export function preflightAppRegistration(
  projectPath: string,
  workspaceId: string,
  displayName: string,
): PreflightAppRegistration {
  const packageJson = readFileSync(
    path.join(projectPath, MOBILE_DIR, "package.json"),
    "utf-8",
  );
  const appConfig = readFileSync(
    path.join(projectPath, MOBILE_DIR, "app.config.ts"),
    "utf-8",
  );
  const packageName = /"name":\s*"([^"]+)"/.exec(packageJson)?.[1] ?? "expo";
  const expoSlug = /slug: "([^"]+)"/.exec(appConfig)?.[1] ?? "app";
  const bundleId = /const base = "([^"]+)";/.exec(appConfig)?.[1] ?? "";
  return {
    workspaceId,
    displayName,
    packageName,
    packagePath: MOBILE_DIR,
    expoSlug,
    iosBundleId: bundleId,
    androidPackage: bundleId,
  };
}

/** One build-profiles PUT body per lane, from apps/expo/preflight/build-profiles.json. */
interface BuildProfileBody {
  lane: string;
  environment: Record<string, string>;
}

function readBuildProfiles(projectPath: string): BuildProfileBody[] {
  const file = path.join(projectPath, BUILD_PROFILES_FILE);
  if (!existsSync(file)) return [];
  const parsed: BuildProfileBody[] = JSON.parse(readFileSync(file, "utf-8"));
  return Array.isArray(parsed) ? parsed : [];
}

/** Writes PREFLIGHT_APP_ID into every lane's build env. */
export function setBuildProfilesAppId(
  projectPath: string,
  appId: string,
): void {
  const profiles = readBuildProfiles(projectPath);
  if (profiles.length === 0) return;
  for (const profile of profiles) {
    profile.environment = { ...profile.environment, PREFLIGHT_APP_ID: appId };
  }
  writeFileSync(
    path.join(projectPath, BUILD_PROFILES_FILE),
    `${JSON.stringify(profiles, null, 2)}\n`,
  );
}

export interface PreflightConnection {
  baseUrl: string;
  token: string;
  workspaceId: string;
  fetch?: typeof fetch;
}

/** Preflight's response envelope, as far as provisioning reads it. */
interface PreflightEnvelope {
  data?: { app?: { id?: string } };
  error?: { message?: string };
}

/** Preflight answers `{ data: … }` on success and `{ error: { message } }` otherwise. */
async function preflightRequest(
  connection: PreflightConnection,
  method: "POST" | "PUT",
  route: string,
  body: PreflightAppRegistration | BuildProfileBody,
): Promise<PreflightEnvelope> {
  const fetchImpl = connection.fetch ?? fetch;
  const response = await fetchImpl(
    `${connection.baseUrl.replace(/\/$/, "")}/api/preflight/v1${route}`,
    {
      method,
      headers: {
        authorization: `Bearer ${connection.token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
    },
  );
  const text = await response.text();
  let json: PreflightEnvelope = {};
  try {
    json = text ? JSON.parse(text) : {};
  } catch {
    json = {};
  }
  if (!response.ok) {
    throw new Error(
      `${method} ${route} failed (${response.status}): ${json.error?.message ?? text.slice(0, 200)}`,
    );
  }
  return json;
}

/**
 * Registers the Expo app with Preflight and uploads its build profiles.
 * Returns the Preflight app id. Does not touch signing credentials.
 */
export async function registerWithPreflight(
  connection: PreflightConnection,
  projectPath: string,
  displayName: string,
): Promise<string> {
  const registration = preflightAppRegistration(
    projectPath,
    connection.workspaceId,
    displayName,
  );
  const created = await preflightRequest(
    connection,
    "POST",
    "/apps",
    registration,
  );
  const appId = created.data?.app?.id;
  if (!appId) {
    throw new Error("Preflight did not return an app id");
  }
  setBuildProfilesAppId(projectPath, appId);
  for (const profile of readBuildProfiles(projectPath)) {
    await preflightRequest(
      connection,
      "PUT",
      `/apps/${encodeURIComponent(appId)}/build-profiles`,
      profile,
    );
  }
  return appId;
}

/** The steps a developer runs once Preflight has the app (or without a token). */
export function preflightNextSteps(appId: string | null): string[] {
  const app = appId ?? "$PREFLIGHT_APP_ID";
  const steps = [
    "Mobile release runs through Preflight (docs/mobile/preflight-release.md):",
  ];
  if (!appId) {
    steps.push(
      "1. Export PREFLIGHT_TOKEN and PREFLIGHT_WORKSPACE_ID, then re-run provisioning, or register the app in Preflight and set PREFLIGHT_APP_ID in apps/expo/preflight/build-profiles.json.",
      `2. Upload the build profiles: cd ${MOBILE_DIR} && pnpm preflight:profiles`,
    );
  }
  steps.push(
    `- Signing: preflight credentials doctor --app ${app} --fix`,
    `- Push keys: POST /api/preflight/v1/apps/${app}/push/keys {"scope":"push:register"} (public, into PREFLIGHT_PUSH_REGISTER_KEY) and {"scope":"push:send"} (backend secret PREFLIGHT_PUSH_SEND_KEY)`,
    `- OTA code signing: POST /api/preflight/v1/apps/${app}/ota/code-signing, save the certificate as ${MOBILE_DIR}/certs/ota-code-signing.pem`,
    `- Store build: cd ${MOBILE_DIR} && PREFLIGHT_APP_ID=${app} pnpm build:beta`,
  );
  return steps;
}

async function provisionPreflight(config: ProvisionConfig): Promise<boolean> {
  if (!config.platforms.mobile) {
    return false;
  }

  const token = process.env.PREFLIGHT_TOKEN?.trim();
  const workspaceId = process.env.PREFLIGHT_WORKSPACE_ID?.trim();
  if (!token || !workspaceId) {
    p.log.warn(
      "PREFLIGHT_TOKEN / PREFLIGHT_WORKSPACE_ID not set; skipping Preflight registration.",
    );
    for (const step of preflightNextSteps(null)) p.log.message(pc.cyan(step));
    return false;
  }

  const shouldSetup = await p.confirm({
    message:
      "Register the mobile app with Preflight and upload its build profiles?",
    initialValue: true,
  });
  if (p.isCancel(shouldSetup) || !shouldSetup) {
    return false;
  }

  const connection: PreflightConnection = {
    baseUrl: process.env.PREFLIGHT_URL?.trim() || DEFAULT_PREFLIGHT_URL,
    token,
    workspaceId,
  };
  const spinner = p.spinner();
  spinner.start("Registering with Preflight...");
  let appId: string;
  try {
    appId = await registerWithPreflight(
      connection,
      config.projectPath,
      config.displayName ?? config.appName,
    );
  } catch (error) {
    spinner.stop("Preflight registration failed");
    p.log.error(commandFailureMessage(error));
    return false;
  }
  spinner.stop(`Registered Preflight app ${appId}; build profiles uploaded`);

  if (isCliInstalled("preflight")) {
    const doctor = await runCommand(
      `preflight credentials doctor --app ${appId} --fix`,
      config.projectPath,
    );
    if (doctor.success) {
      p.log.info(doctor.output);
    } else {
      p.log.warn(`Credentials doctor reported problems:\n${doctor.output}`);
    }
  } else {
    p.log.warn(
      `Preflight CLI not found (${CLI_TOOLS.preflight.installHint}); run the credentials doctor later.`,
    );
  }

  for (const step of preflightNextSteps(appId)) p.log.message(pc.cyan(step));
  return true;
}

/** The pnpm filter for the generated app's db package (`<scope>/db`). */
export function dbPackageName(
  config: Pick<ProvisionConfig, "packageScope">,
): string {
  const scope = config.packageScope?.trim() || "@gmacko";
  return `${scope.startsWith("@") ? scope : `@${scope}`}/db`;
}

/** The commands the local D1 step runs, in order. */
export function localDatabaseCommands(
  config: Pick<ProvisionConfig, "packageScope">,
): string[] {
  return [`pnpm -F ${dbPackageName(config)} migrate:local`, "pnpm db:seed"];
}

/**
 * The local D1: apply the checked-in migrations and seed the defaults. No
 * service to start; Miniflare keeps the database in apps/web/.wrangler/state.
 */
async function provisionLocalDatabase(
  config: ProvisionConfig,
): Promise<boolean> {
  if (!config.platforms.web) {
    return false;
  }

  const shouldSetup = await p.confirm({
    message: "Set up the local D1 database (migrate + seed)?",
    initialValue: true,
  });

  if (p.isCancel(shouldSetup) || !shouldSetup) {
    return false;
  }

  const spinner = p.spinner();
  spinner.start("Applying D1 migrations to the local database...");

  const [migrateCommand, seedCommand] = localDatabaseCommands(config);
  const migrate = await runCommand(migrateCommand ?? "", config.projectPath);
  if (!migrate.success) {
    spinner.stop("Failed to migrate the local D1");
    p.log.error(migrate.output);
    return false;
  }

  const seed = await runCommand(seedCommand ?? "", config.projectPath);
  if (!seed.success) {
    spinner.stop("Migrated, but the seed failed");
    p.log.error(seed.output);
    return false;
  }

  spinner.stop("Local D1 ready");
  p.log.info(
    "The web app reads the repo-root .env (no DATABASE_URL); `pnpm dev` starts emulate and the app.",
  );

  return true;
}

/** Worker and D1 base name for an app (wrangler names are lowercase, digits and dashes). */
export function workerName(appName: string): string {
  return `${appName.replace(/^@[^/]+\//, "").replace(/[^a-z0-9-]/g, "-")}-web`;
}

/** The provisioning steps the picker offers, in prompt order. */
export type ProvisionService =
  | "git"
  | "database"
  | "forgegraph"
  | "dataflare"
  | "preflight";

export interface ProvisionServiceOption {
  value: ProvisionService;
  label: string;
  hint: string;
}

/**
 * Builds the service picker's options. `isInstalled` is the PATH probe seam:
 * it only decides a hint, so tests pass a fixed probe instead of shelling out.
 */
export function provisionServiceOptions(
  config: ProvisionConfig,
  isInstalled: (command: string) => boolean = isCliInstalled,
): ProvisionServiceOption[] {
  return [
    {
      value: "git",
      label: "Git Repository (GitHub/Gitea)",
      hint:
        isInstalled("gh") || isInstalled("tea") ? "available" : "CLI not found",
    },
    {
      value: "database",
      label: "Local D1 database (migrate + seed)",
      hint: config.platforms.web ? "recommended" : "web not selected",
    },
    {
      value: "forgegraph",
      label: "ForgeGraph + Cloudflare deployment",
      hint: config.platforms.web ? "recommended" : "web not selected",
    },
    {
      value: "dataflare",
      label: "Dataflare analytics (find or set up a deployment)",
      hint: "needs a Cloudflare login (wrangler)",
    },
    {
      value: "preflight",
      label: "Preflight (mobile builds, signing, OTA, push)",
      hint: config.platforms.mobile
        ? isInstalled("preflight")
          ? "available"
          : "CLI not found"
        : "mobile not selected",
    },
  ];
}

/** The Dataflare flow's prompts, on @clack/prompts. */
const clackDataflareUi: DataflareUi = {
  async select(message, options) {
    const value = await p.select({ message, options });
    return p.isCancel(value) ? null : String(value);
  },
  async confirm(message) {
    const value = await p.confirm({ message, initialValue: false });
    return !p.isCancel(value) && value === true;
  },
  async text(message, initialValue, validate) {
    const value = await p.text({
      message,
      initialValue,
      validate: validate ? (v) => validate(v ?? "") : undefined,
    });
    return p.isCancel(value) ? null : value;
  },
  async password(message) {
    const value = await p.password({ message, mask: "*" });
    return p.isCancel(value) ? null : value;
  },
  info: (message) => p.log.info(message),
  warn: (message) => p.log.warn(message),
  error: (message) => p.log.error(message),
  step: (message) => p.log.step(message),
};

export async function runProvisioning(config: ProvisionConfig): Promise<void> {
  p.intro(pc.bgMagenta(pc.white(" Provisioning Services ")));

  const selectedServices = await p.multiselect<ProvisionService>({
    message: "Which services would you like to set up?",
    options: provisionServiceOptions(config),
    required: false,
  });

  if (p.isCancel(selectedServices) || selectedServices.length === 0) {
    p.outro("Provisioning skipped");
    return;
  }

  const results: Record<string, boolean> = {};

  if (selectedServices.includes("git")) {
    results.git = await provisionGitRepo(config);
  }

  if (selectedServices.includes("database")) {
    results.database = await provisionLocalDatabase(config);
  }

  if (selectedServices.includes("forgegraph")) {
    results.forgegraph = await provisionForgeGraph(config);
  }

  if (selectedServices.includes("dataflare")) {
    results.dataflare = await provisionDataflare(
      {
        projectPath: config.projectPath,
        appName: config.appName,
        productionDomain: config.productionDomain,
      },
      { ui: clackDataflareUi, isTTY: Boolean(process.stdout.isTTY) },
    );
  }

  if (selectedServices.includes("preflight")) {
    results.preflight = await provisionPreflight(config);
  }

  p.outro("Provisioning complete!");

  const successful = Object.entries(results)
    .filter(([, success]) => success)
    .map(([name]) => name);
  const failed = Object.entries(results)
    .filter(([, success]) => !success)
    .map(([name]) => name);

  if (successful.length > 0) {
    p.log.success(`Set up: ${successful.join(", ")}`);
  }
  if (failed.length > 0) {
    p.log.warn(`Skipped/failed: ${failed.join(", ")}`);
  }
}
