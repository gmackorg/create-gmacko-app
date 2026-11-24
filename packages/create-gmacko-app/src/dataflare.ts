/**
 * Dataflare (observe analytics) provisioning: find a Dataflare Worker that is
 * already deployed in the user's Cloudflare account, or set one up with
 * `dataflare init`, then point the generated app at it.
 *
 * Everything here is a pure function or takes its side effects (fetch,
 * process execution, prompts) as arguments, so the flow is testable without
 * a network or a TTY. The orchestration with prompts is `provisionDataflare`
 * at the bottom.
 *
 * Secrets: the Cloudflare token and the Dataflare admin key are held in
 * memory only. They are never printed, never written to a file, and only
 * passed on to the one child process that needs the Cloudflare token
 * (`dataflare init`), through its environment.
 */
import { execFileSync } from "child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "fs";
import { applyEdits, modify, type ParseError, parse } from "jsonc-parser";
import path from "path";
import { z } from "zod";

/** The dataflare-cli release `dataflare init` runs (latest published). */
export const DATAFLARE_CLI_VERSION = "0.8.4";
const CLOUDFLARE_API = "https://api.cloudflare.com/client/v4";
const HEALTH_TIMEOUT_MS = 3000;
const API_TIMEOUT_MS = 15000;

/** Worker names a Dataflare install uses: `glass`, `glass-<project>`, `dataflare-observe`. */
const DATAFLARE_SCRIPT = /^(glass|dataflare)(-|$)/;

export function isDataflareScript(name: string): boolean {
  return DATAFLARE_SCRIPT.test(name);
}

/** An expected, user-facing failure. `kind` decides the message and whether a rerun helps. */
export class DataflareError extends Error {
  constructor(
    message: string,
    readonly kind: "auth" | "unavailable" | "invalid" | "failed",
  ) {
    super(message);
    this.name = "DataflareError";
  }
}

function errorMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

async function fetchWithTimeout(
  fetchImpl: typeof fetch,
  url: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<Response> {
  return fetchImpl(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
}

/* ------------------------------------------------------------------ */
/* Cloudflare token                                                    */
/* ------------------------------------------------------------------ */

export type ExecFile = (
  file: string,
  args: string[],
  options: {
    cwd: string;
    env?: NodeJS.ProcessEnv;
    timeout?: number;
    stdio?: ("ignore" | "pipe" | "inherit")[];
  },
) => string;

export const defaultExecFile: ExecFile = (file, args, options) =>
  execFileSync(file, args, { ...options, encoding: "utf-8" });

/** `wrangler auth token --json`: `{ type, token }`. */
const WranglerToken = z.object({ token: z.string().min(1) });

export interface CloudflareToken {
  token: string;
  /** Where it came from, for messages; never the token itself. */
  source: "CLOUDFLARE_API_TOKEN" | "wrangler login";
}

/**
 * The Cloudflare API token: `CLOUDFLARE_API_TOKEN` when set, otherwise the
 * wrangler OAuth login through `wrangler auth token --json` (wrangler 4.x).
 * Uses the app's own wrangler when it is installed. Returns null when neither
 * is available; the token is never logged.
 */
export function cloudflareToken(
  projectPath: string,
  env: NodeJS.ProcessEnv = process.env,
  exec: ExecFile = defaultExecFile,
): CloudflareToken | null {
  const fromEnv = env.CLOUDFLARE_API_TOKEN?.trim();
  if (fromEnv) return { token: fromEnv, source: "CLOUDFLARE_API_TOKEN" };

  const webDir = path.join(projectPath, "apps/web");
  const localWrangler = path.join(webDir, "node_modules/.bin/wrangler");
  const [file, args] = existsSync(localWrangler)
    ? [localWrangler, ["auth", "token", "--json"]]
    : ["npx", ["--yes", "wrangler@4", "auth", "token", "--json"]];
  try {
    const stdout = exec(file, args, {
      cwd: existsSync(webDir) ? webDir : projectPath,
      timeout: 60_000,
      stdio: ["ignore", "pipe", "ignore"],
    });
    const parsed = jsonIn(stdout, WranglerToken);
    return parsed ? { token: parsed.token, source: "wrangler login" } : null;
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ */
/* Discovery (read-only)                                               */
/* ------------------------------------------------------------------ */

export interface CloudflareApi {
  token: string;
  fetch?: typeof fetch;
  baseUrl?: string;
}

/** Cloudflare's v4 envelope, around a `result` decoded by the caller's schema. */
const CloudflareEnvelope = z.object({
  success: z.boolean().nullish(),
  result: z.unknown(),
  // Some endpoints (workers/domains) answer `errors: null` on success.
  errors: z.array(z.looseObject({ message: z.string().nullish() })).nullish(),
});

async function cloudflareGet<S extends z.ZodType>(
  api: CloudflareApi,
  route: string,
  result: S,
): Promise<z.infer<S>> {
  const response = await fetchWithTimeout(
    api.fetch ?? fetch,
    `${api.baseUrl ?? CLOUDFLARE_API}${route}`,
    { headers: { authorization: `Bearer ${api.token}` } },
    API_TIMEOUT_MS,
  );
  const body = CloudflareEnvelope.safeParse(
    await response.json().catch(() => null),
  );
  const decoded = body.success ? result.safeParse(body.data.result) : null;
  if (
    !response.ok ||
    !body.success ||
    body.data.success === false ||
    !decoded?.success
  ) {
    const detail =
      (body.success &&
        body.data.errors
          ?.map((e) => e.message)
          .filter(Boolean)
          .join("; ")) ||
      `HTTP ${response.status}`;
    throw new Error(`Cloudflare GET ${route} failed: ${detail}`);
  }
  return decoded.data;
}

const CloudflareAccounts = z.array(
  z.object({ id: z.string(), name: z.string() }),
);
const WorkerScripts = z.array(z.object({ id: z.string() }));
const WorkerDomains = z.array(
  z.object({
    hostname: z.string(),
    service: z.string(),
    environment: z.string().optional(),
  }),
);
const WorkersSubdomain = z.object({ subdomain: z.string().optional() });

export interface CloudflareAccount {
  id: string;
  name: string;
}

export function listAccounts(api: CloudflareApi): Promise<CloudflareAccount[]> {
  return cloudflareGet(api, "/accounts?per_page=50", CloudflareAccounts);
}

export interface WorkerDomain {
  hostname: string;
  service: string;
  environment?: string;
}

/**
 * The public URL of a Worker script: a custom domain attached to it when
 * there is one (production first), otherwise its workers.dev address.
 */
export function resolveWorkerUrl(
  script: string,
  domains: WorkerDomain[],
  workersDevSubdomain: string | null,
): string | null {
  const attached = domains.filter((d) => d.service === script);
  const domain =
    attached.find((d) => !d.environment || d.environment === "production") ??
    attached[0];
  if (domain) return `https://${domain.hostname}`;
  if (workersDevSubdomain)
    return `https://${script}.${workersDevSubdomain}.workers.dev`;
  return null;
}

export type HealthStatus =
  | { state: "healthy"; version?: string }
  | { state: "unhealthy"; status: number }
  | { state: "unreachable"; reason: string };

/** Dataflare's `/health` body, as far as the picker shows it. */
const HealthBody = z.object({ version: z.string() });

/** GET <url>/health with a short timeout; never throws. */
export async function probeHealth(
  url: string,
  fetchImpl: typeof fetch = fetch,
  timeoutMs = HEALTH_TIMEOUT_MS,
): Promise<HealthStatus> {
  try {
    const response = await fetchWithTimeout(
      fetchImpl,
      `${url.replace(/\/+$/, "")}/health`,
      {},
      timeoutMs,
    );
    if (!response.ok) return { state: "unhealthy", status: response.status };
    const body = HealthBody.safeParse(await response.json().catch(() => null));
    return body.success
      ? { state: "healthy", version: body.data.version }
      : { state: "healthy" };
  } catch (error) {
    const timedOut =
      error instanceof Error &&
      (error.name === "TimeoutError" || error.name === "AbortError");
    return {
      state: "unreachable",
      reason: timedOut
        ? `no answer within ${timeoutMs}ms`
        : error instanceof Error
          ? error.message
          : String(error),
    };
  }
}

export function describeHealth(health: HealthStatus): string {
  switch (health.state) {
    case "healthy":
      return health.version ? `healthy, v${health.version}` : "healthy";
    case "unhealthy":
      return `unhealthy (HTTP ${health.status})`;
    case "unreachable":
      return `unreachable (${health.reason})`;
  }
}

export interface DataflareCandidate {
  name: string;
  account: CloudflareAccount;
  url: string | null;
  health: HealthStatus | null;
}

export interface DiscoveryResult {
  accounts: CloudflareAccount[];
  candidates: DataflareCandidate[];
  /** Per-account read failures (e.g. a token without Workers read access). */
  warnings: string[];
}

/**
 * Lists every account's Worker scripts, keeps the Dataflare ones, resolves
 * their public URL and probes `/health`. Read-only.
 */
export async function discoverDataflare(
  api: CloudflareApi,
  timeoutMs = HEALTH_TIMEOUT_MS,
): Promise<DiscoveryResult> {
  const accounts = await listAccounts(api);
  const candidates: DataflareCandidate[] = [];
  const warnings: string[] = [];
  for (const account of accounts) {
    const base = `/accounts/${encodeURIComponent(account.id)}/workers`;
    let scripts: z.infer<typeof WorkerScripts>;
    try {
      scripts = await cloudflareGet(api, `${base}/scripts`, WorkerScripts);
    } catch (error) {
      warnings.push(`${account.name}: ${errorMessage(error)}`);
      continue;
    }
    const names = scripts.map((s) => s.id).filter(isDataflareScript);
    if (names.length === 0) continue;
    const noDomains: WorkerDomain[] = [];
    const domains = await cloudflareGet(
      api,
      `${base}/domains`,
      WorkerDomains,
    ).catch(() => noDomains);
    const subdomain = await cloudflareGet(
      api,
      `${base}/subdomain`,
      WorkersSubdomain,
    )
      .then((r) => r.subdomain ?? null)
      .catch(() => null);
    for (const name of names) {
      const url = resolveWorkerUrl(name, domains, subdomain);
      candidates.push({
        name,
        account,
        url,
        health: url ? await probeHealth(url, api.fetch, timeoutMs) : null,
      });
    }
  }
  return { accounts, candidates, warnings };
}

/* ------------------------------------------------------------------ */
/* Registration on an existing deployment                              */
/* ------------------------------------------------------------------ */

const PROJECT_ID = /^[a-z0-9_-]+$/;

/** Dataflare project ids: lowercase letters, digits, `-` and `_`. */
export function validateProjectId(id: string): string | undefined {
  return PROJECT_ID.test(id)
    ? undefined
    : "Use lowercase letters, digits, - and _ only.";
}

/** The default project id: the app name without a scope, made valid. */
export function defaultProjectId(appName: string): string {
  return (
    appName
      .replace(/^@[^/]+\//, "")
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, "-")
      .replace(/^-+|-+$/g, "") || "app"
  );
}

/** Refuses anything but an https origin; returns it without a trailing slash. */
export function assertHttpsHost(host: string): string {
  let url: URL;
  try {
    url = new URL(host);
  } catch {
    throw new DataflareError(`${host} is not a URL.`, "invalid");
  }
  if (url.protocol !== "https:") {
    throw new DataflareError(
      `Refusing to send the admin key to ${host}: the Dataflare host must be https.`,
      "invalid",
    );
  }
  return url.origin;
}

export interface DataflareConnection {
  host: string;
  /** The deployment's admin key (GLASS_API_KEY); held in memory only. */
  adminKey: string;
  fetch?: typeof fetch;
}

export interface ProjectRegistration {
  id: string;
  allowed_origins?: string[];
}

/** Dataflare's error body: `{ error, hint }`. */
const DataflareErrorBody = z.object({ error: z.string() });

async function dataflareRequest<S extends z.ZodType>(
  connection: DataflareConnection,
  method: "GET" | "POST",
  route: string,
  decode: S,
  body?: ProjectRegistration,
): Promise<z.infer<S>> {
  const host = assertHttpsHost(connection.host);
  const headers = new Headers({
    authorization: `Bearer ${connection.adminKey}`,
  });
  if (body) headers.set("content-type", "application/json");
  let response: Response;
  try {
    response = await fetchWithTimeout(
      connection.fetch ?? fetch,
      `${host}${route}`,
      { method, headers, body: body ? JSON.stringify(body) : undefined },
      API_TIMEOUT_MS,
    );
  } catch (cause) {
    throw new DataflareError(
      `Dataflare at ${host} is unavailable (${errorMessage(cause)}). Rerunning is safe: registration only creates the project if it is missing.`,
      "unavailable",
    );
  }
  if (response.status === 401 || response.status === 403) {
    throw new DataflareError(
      `Dataflare at ${host} rejected the admin key (HTTP ${response.status}). Set GLASS_API_KEY to that deployment's admin key (\`npx dataflare-cli key\` in its deployment repo) and rerun.`,
      "auth",
    );
  }
  if (response.status >= 500) {
    throw new DataflareError(
      `Dataflare at ${host} is unavailable (HTTP ${response.status}). Rerunning is safe: registration only creates the project if it is missing.`,
      "unavailable",
    );
  }
  const json = await response.json().catch(() => null);
  if (!response.ok) {
    const failure = DataflareErrorBody.safeParse(json);
    throw new DataflareError(
      `${method} ${route} failed (HTTP ${response.status})${failure.success ? `: ${failure.data.error}` : ""}`,
      "failed",
    );
  }
  const decoded = decode.safeParse(json);
  if (!decoded.success) {
    throw new DataflareError(
      `${method} ${route}: unexpected response from ${host}.`,
      "failed",
    );
  }
  return decoded.data;
}

const ProjectList = z.object({
  projects: z.array(z.object({ id: z.string() })),
});
const Ignored = z.unknown();

export type EnsureProjectResult = "exists" | "created" | "declined";

/**
 * Registers `project` on the deployment if it is missing: `GET /api/projects`,
 * then `POST /api/projects` only when absent and only after `confirm` approves
 * the exact body (origins are only asked for, through a function, when the
 * project is missing). An existing project is left untouched (POST is an upsert
 * that would replace its name and origins). No retries.
 */
export async function ensureProject(
  connection: DataflareConnection,
  project: string,
  allowedOrigins: string[] | (() => Promise<string[]>),
  confirm: (body: ProjectRegistration) => Promise<boolean>,
): Promise<EnsureProjectResult> {
  const invalid = validateProjectId(project);
  if (invalid) throw new DataflareError(invalid, "invalid");
  const { projects } = await dataflareRequest(
    connection,
    "GET",
    "/api/projects",
    ProjectList,
  );
  if (projects.some((p) => p.id === project)) return "exists";
  const origins = Array.isArray(allowedOrigins)
    ? allowedOrigins
    : await allowedOrigins();
  const body: ProjectRegistration = origins.length
    ? { id: project, allowed_origins: origins }
    : { id: project };
  if (!(await confirm(body))) return "declined";
  await dataflareRequest(connection, "POST", "/api/projects", Ignored, body);
  return "created";
}

/* ------------------------------------------------------------------ */
/* App configuration (no secrets)                                      */
/* ------------------------------------------------------------------ */

/**
 * The variables the app reads. apps/expo has no host variable (its client
 * uses the library's default host), so only its project id is set.
 */
export type DataflareEnvVars = {
  VITE_DATAFLARE_HOST: string;
  VITE_DATAFLARE_PROJECT: string;
  DATAFLARE_HOST: string;
  DATAFLARE_PROJECT: string;
  EXPO_PUBLIC_DATAFLARE_PROJECT: string;
};

export function dataflareEnvVars(
  host: string,
  project: string,
): DataflareEnvVars {
  return {
    VITE_DATAFLARE_HOST: host,
    VITE_DATAFLARE_PROJECT: project,
    DATAFLARE_HOST: host,
    DATAFLARE_PROJECT: project,
    EXPO_PUBLIC_DATAFLARE_PROJECT: project,
  };
}

function envLineKey(line: string): string | null {
  return (
    /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/.exec(line)?.[1] ?? null
  );
}

/**
 * Sets `vars` in a dotenv text: replaces an existing assignment in place and
 * appends the rest under a comment. Every other line is kept as it was.
 */
export interface EnvMerge {
  text: string;
  /** The keys whose value was added or changed. */
  changed: string[];
}

export function mergeEnv(
  text: string,
  vars: Readonly<Record<string, string>>,
): EnvMerge {
  const lines = text === "" ? [] : text.replace(/\n$/, "").split("\n");
  const remaining = new Map(Object.entries(vars));
  const changed: string[] = [];
  const merged = lines.map((line) => {
    const key = envLineKey(line);
    if (!key || !remaining.has(key)) return line;
    const value = remaining.get(key) ?? "";
    remaining.delete(key);
    const next = `${key}=${value}`;
    if (line !== next) changed.push(key);
    return next;
  });
  if (remaining.size > 0) {
    if (merged.length > 0 && merged[merged.length - 1] !== "") merged.push("");
    merged.push("# Dataflare analytics (written by create-gmacko-app)");
    for (const [key, value] of remaining) {
      merged.push(`${key}=${value}`);
      changed.push(key);
    }
  }
  return { text: `${merged.join("\n")}\n`, changed };
}

/** Whether the repo-root .gitignore ignores `.env`. */
export function envIsGitIgnored(projectPath: string): boolean {
  const file = path.join(projectPath, ".gitignore");
  if (!existsSync(file)) return false;
  return readFileSync(file, "utf-8")
    .split("\n")
    .map((l) => l.trim())
    .some((l) => l === ".env" || l === "/.env" || l === ".env*");
}

/** Writes the Dataflare variables into the app's repo-root `.env` (never `.dev.vars`). */
export function writeDataflareEnv(
  projectPath: string,
  host: string,
  project: string,
): string[] {
  if (!envIsGitIgnored(projectPath)) {
    throw new DataflareError(
      ".env is not git-ignored in this app; not writing it.",
      "invalid",
    );
  }
  const file = path.join(projectPath, ".env");
  const current = existsSync(file) ? readFileSync(file, "utf-8") : "";
  const { text, changed } = mergeEnv(current, dataflareEnvVars(host, project));
  if (changed.length > 0) writeFileSync(file, text);
  return changed;
}

export const DATAFLARE_BINDING = "DATAFLARE";

interface ServiceBinding {
  binding: string;
  service: string;
}

/** The parts of wrangler.jsonc the binding edit reads. */
const ServiceList = z.array(
  z.looseObject({
    binding: z.string().optional(),
    service: z.string().optional(),
  }),
);
const WranglerServices = z.looseObject({
  services: ServiceList.optional(),
  env: z
    .record(z.string(), z.looseObject({ services: ServiceList.optional() }))
    .optional(),
});

interface BindingTarget {
  label: string;
  path: string[];
  services: z.infer<typeof ServiceList> | undefined;
}

export interface BindingEdit {
  text: string;
  /** "top level" or "env.<name>" for every place the binding was added. */
  added: string[];
  /** Places that already bind DATAFLARE to another service (left alone). */
  conflicts: string[];
}

/**
 * Adds `{ binding: "DATAFLARE", service }` to `services` at the top level of
 * a wrangler.jsonc and in every named environment (environments do not
 * inherit bindings). Existing entries are matched by binding name; a second
 * run changes nothing. Comments and formatting are preserved.
 */
export function addDataflareServiceBinding(
  text: string,
  service: string,
): BindingEdit {
  const errors: ParseError[] = [];
  const decoded = WranglerServices.safeParse(
    parse(text, errors, { allowTrailingComma: true }),
  );
  if (errors.length > 0 || !decoded.success) {
    throw new DataflareError(
      "apps/web/wrangler.jsonc could not be parsed; not editing it.",
      "invalid",
    );
  }
  const config = decoded.data;
  const targets: BindingTarget[] = [
    { label: "top level", path: [], services: config.services },
  ];
  for (const [name, env] of Object.entries(config.env ?? {})) {
    targets.push({
      label: `env.${name}`,
      path: ["env", name],
      services: env.services,
    });
  }

  const entry: ServiceBinding = { binding: DATAFLARE_BINDING, service };
  const formattingOptions = {
    insertSpaces: !/^\t/m.test(text),
    tabSize: 2,
    eol: "\n",
  };
  let next = text;
  const added: string[] = [];
  const conflicts: string[] = [];
  for (const target of targets) {
    const { services } = target;
    if (services) {
      const existing = services.find((s) => s.binding === DATAFLARE_BINDING);
      if (existing) {
        if (existing.service !== service) conflicts.push(target.label);
        continue;
      }
      next = applyEdits(
        next,
        modify(next, [...target.path, "services", services.length], entry, {
          isArrayInsertion: true,
          formattingOptions,
        }),
      );
    } else {
      next = applyEdits(
        next,
        modify(next, [...target.path, "services"], [entry], {
          formattingOptions,
        }),
      );
    }
    added.push(target.label);
  }
  return { text: next, added, conflicts };
}

const WranglerAccount = z.looseObject({
  account_id: z.string().min(1).optional(),
});

/** The Cloudflare account apps/web deploys to, when it can be known. */
export function deployAccountId(
  projectPath: string,
  accounts: CloudflareAccount[],
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  const file = path.join(projectPath, "apps/web/wrangler.jsonc");
  if (existsSync(file)) {
    const config = WranglerAccount.safeParse(
      parse(readFileSync(file, "utf-8")),
    );
    if (config.success && config.data.account_id) {
      return config.data.account_id;
    }
  }
  const fromEnv = env.CLOUDFLARE_ACCOUNT_ID?.trim();
  if (fromEnv) return fromEnv;
  return accounts.length === 1 ? (accounts[0]?.id ?? null) : null;
}

/* ------------------------------------------------------------------ */
/* New deployment: dataflare init                                      */
/* ------------------------------------------------------------------ */

/** What `dataflare init` creates, shown before asking to run it. */
export function dataflareInitSummary(project: string): string[] {
  const name = `glass-${project}`;
  return [
    `dataflare init deploys a Dataflare install into your Cloudflare account:`,
    `- Worker ${name} (https://${name}.<your-subdomain>.workers.dev), with its admin key, read key and salt as Worker secrets`,
    `- D1 database ${name} (events) and R2 bucket ${name}-replays (session replays, skipped if R2 is off)`,
    `- project "${project}" registered on it, and a test event`,
    `The Cloudflare token needs: Workers Scripts Edit, D1 Edit, Workers R2 Storage Edit, Account Settings Read.`,
  ];
}

/** A new directory next to the app (init writes `.glass/` and refuses client repos). */
export function dataflareDeploymentDir(
  projectPath: string,
  project: string,
): string {
  return path.join(
    path.dirname(path.resolve(projectPath)),
    `${project}-dataflare`,
  );
}

export function dataflareInitArgs(
  project: string,
  accountId: string | null,
): string[] {
  return [
    "--yes",
    `dataflare-cli@${DATAFLARE_CLI_VERSION}`,
    "init",
    "--project",
    project,
    "--no-ci",
    "--no-agent-files",
    "--json",
    ...(accountId ? ["--account", accountId] : []),
  ];
}

/** The command to show (and to rerun by hand); never includes the token. */
export function dataflareInitCommandLine(
  dir: string,
  project: string,
  accountId: string | null,
): string {
  return `cd ${JSON.stringify(dir)} && npx ${dataflareInitArgs(project, accountId).join(" ")}`;
}

/**
 * Prepares the deployment directory: outside the app repo, not inside another
 * Dataflare repo, and either new/empty or an earlier Dataflare deployment
 * (init is safe to rerun). Writes a minimal package.json so dataflare's
 * project-root search stops there instead of walking into a parent repo.
 */
export function prepareDeploymentDir(dir: string, projectPath: string): void {
  const resolved = path.resolve(dir);
  const app = path.resolve(projectPath);
  if (resolved === app || resolved.startsWith(`${app}${path.sep}`)) {
    throw new DataflareError(
      `${resolved} is inside the app repo; dataflare init must run outside it.`,
      "invalid",
    );
  }
  for (
    let parent = path.dirname(resolved);
    parent !== path.dirname(parent);
    parent = path.dirname(parent)
  ) {
    if (
      existsSync(path.join(parent, ".glass/config.json")) ||
      existsSync(path.join(parent, ".glass/client.json"))
    ) {
      throw new DataflareError(
        `${parent} is already a Dataflare repo; choose a directory outside it.`,
        "invalid",
      );
    }
  }
  if (existsSync(path.join(resolved, ".glass/client.json"))) {
    throw new DataflareError(
      `${resolved} is a Dataflare client repo; dataflare init refuses it.`,
      "invalid",
    );
  }
  if (existsSync(resolved)) {
    const isDeployment = existsSync(path.join(resolved, ".glass/config.json"));
    const entries = readdirSync(resolved).filter(
      (e) => e !== "package.json" && e !== ".DS_Store",
    );
    if (!isDeployment && entries.length > 0) {
      throw new DataflareError(
        `${resolved} already exists and is not a Dataflare deployment; move it or choose another project id.`,
        "invalid",
      );
    }
  } else {
    mkdirSync(resolved, { recursive: true });
  }
  const pkg = path.join(resolved, "package.json");
  if (!existsSync(pkg)) {
    writeFileSync(
      pkg,
      `${JSON.stringify({ name: path.basename(resolved), private: true }, null, 2)}\n`,
    );
  }
}

/** Parses `dataflare init --json` output: `{ host, project, ... }`. */
export interface DataflareInstall {
  host: string;
  project: string;
}

const InitOutput = z.object({ host: z.string(), project: z.string() });
const InitFailure = z.object({ error: z.string() });
const ExecFailure = z.object({
  stdout: z.union([z.string(), z.instanceof(Buffer)]),
});

/** Decodes the `{...}` JSON object in a command's output, or null. */
function jsonIn<S extends z.ZodType>(
  output: string,
  schema: S,
): z.infer<S> | null {
  const start = output.indexOf("{");
  const end = output.lastIndexOf("}");
  if (start < 0 || end < start) return null;
  try {
    const decoded = schema.safeParse(JSON.parse(output.slice(start, end + 1)));
    return decoded.success ? decoded.data : null;
  } catch {
    return null;
  }
}

export function parseInitOutput(stdout: string): DataflareInstall {
  const parsed = jsonIn(stdout, InitOutput);
  if (!parsed) {
    throw new DataflareError(
      "dataflare init did not report a host and project.",
      "failed",
    );
  }
  return {
    host: assertHttpsHost(parsed.host),
    project: parsed.project,
  };
}

/**
 * Runs `npx dataflare-cli@<version> init` in `dir` (args array, no shell).
 * The Cloudflare token goes to the child through its environment only.
 */
export interface DataflareInitOptions {
  dir: string;
  project: string;
  accountId: string | null;
  token: string;
  exec?: ExecFile;
  env?: NodeJS.ProcessEnv;
}

export function runDataflareInit(
  options: DataflareInitOptions,
): DataflareInstall {
  const exec = options.exec ?? defaultExecFile;
  let stdout: string;
  try {
    stdout = exec(
      "npx",
      dataflareInitArgs(options.project, options.accountId),
      {
        cwd: options.dir,
        env: {
          ...(options.env ?? process.env),
          CLOUDFLARE_API_TOKEN: options.token,
        },
        timeout: 10 * 60_000,
        stdio: ["ignore", "pipe", "inherit"],
      },
    );
  } catch (error) {
    const failed = ExecFailure.safeParse(error);
    const reported = failed.success
      ? jsonIn(String(failed.data.stdout), InitFailure)
      : null;
    const message = reported?.error ?? "";
    throw new DataflareError(
      `dataflare init failed${message ? `: ${message}` : ""}.`,
      "failed",
    );
  }
  return parseInitOutput(stdout);
}

/** How to check that events arrive, printed after setup. */
export function dataflareVerifySteps(
  host: string,
  project: string,
  deploymentDir?: string,
): string[] {
  return [
    `Health: ${host}/health`,
    deploymentDir
      ? `Events: cd ${JSON.stringify(deploymentDir)} && npx dataflare-cli@${DATAFLARE_CLI_VERSION} events`
      : `Events: GLASS_HOST=${host} GLASS_PROJECT=${project} GLASS_API_KEY=<admin key> npx dataflare-cli@${DATAFLARE_CLI_VERSION} events`,
  ];
}

/* ------------------------------------------------------------------ */
/* Orchestration                                                       */
/* ------------------------------------------------------------------ */

/** The prompts and log lines the flow needs; provision.ts adapts @clack/prompts. */
export interface DataflareUi {
  /** Returns the chosen value, or null when cancelled. */
  select(
    message: string,
    options: { value: string; label: string; hint?: string }[],
  ): Promise<string | null>;
  /** False when declined or cancelled. */
  confirm(message: string): Promise<boolean>;
  /** Null when cancelled. */
  text(
    message: string,
    initialValue: string,
    validate?: (value: string) => string | undefined,
  ): Promise<string | null>;
  /** Masked input, never echoed; null when cancelled. */
  password(message: string): Promise<string | null>;
  info(message: string): void;
  warn(message: string): void;
  error(message: string): void;
  step(message: string): void;
}

export interface DataflareProvisionConfig {
  projectPath: string;
  appName: string;
  /** The app's production domain, when known (not a change-me placeholder). */
  productionDomain?: string;
}

export interface DataflareDeps {
  ui: DataflareUi;
  isTTY: boolean;
  env?: NodeJS.ProcessEnv;
  fetch?: typeof fetch;
  exec?: ExecFile;
  healthTimeoutMs?: number;
}

/** `https://<domain>` for a real production domain; none for a placeholder. */
export function defaultAllowedOrigins(productionDomain?: string): string[] {
  const domain = productionDomain?.trim().replace(/^https?:\/\//, "");
  if (!domain || /(^|\.)example\.com$|change-me/.test(domain)) return [];
  return [`https://${domain.replace(/\/.*$/, "")}`];
}

function parseOrigins(value: string): string[] {
  return value
    .split(",")
    .map((o) => o.trim())
    .filter(Boolean);
}

/**
 * Find an existing Dataflare deployment or set one up, register the app's
 * project and write its (non-secret) configuration. Returns true when the app
 * ends up configured. Every mutation is confirmed first; nothing runs without
 * a TTY.
 */
export async function provisionDataflare(
  config: DataflareProvisionConfig,
  deps: DataflareDeps,
): Promise<boolean> {
  const { ui } = deps;
  const env = deps.env ?? process.env;
  if (!deps.isTTY || env.CI) {
    ui.warn("Dataflare setup needs an interactive terminal; skipped.");
    return false;
  }

  const cf = cloudflareToken(config.projectPath, env, deps.exec);
  if (!cf) {
    ui.warn(
      "No Cloudflare login found. Run `npx wrangler login` (or set CLOUDFLARE_API_TOKEN) and rerun provisioning.",
    );
    return false;
  }
  const api: CloudflareApi = { token: cf.token, fetch: deps.fetch };

  ui.step(
    `Looking for Dataflare deployments (Cloudflare token from ${cf.source})...`,
  );
  let discovery: DiscoveryResult;
  try {
    discovery = await discoverDataflare(api, deps.healthTimeoutMs);
  } catch (error) {
    ui.error(`Could not list Cloudflare accounts: ${errorMessage(error)}`);
    return false;
  }
  for (const warning of discovery.warnings) ui.warn(warning);

  const choice = await ui.select(
    discovery.candidates.length > 0
      ? "Use which Dataflare deployment?"
      : "No Dataflare deployment found in your Cloudflare account(s).",
    dataflareChoices(discovery.candidates),
  );
  if (choice === null || choice === "skip") return false;

  const project = await ui.text(
    "Dataflare project id for this app",
    defaultProjectId(config.appName),
    validateProjectId,
  );
  if (project === null) return false;

  let host: string;
  let script: string;
  let accountId: string | null;
  let deploymentDir: string | undefined;

  if (choice === "setup") {
    const setup = await setUpDeployment(config, deps, discovery, cf, project);
    if (!setup) return false;
    ({ host, deploymentDir, accountId } = setup);
    script = `glass-${setup.project}`;
  } else {
    const candidate = discovery.candidates[Number(choice)];
    if (!candidate?.url) {
      ui.error(
        "That Worker has no public URL (no custom domain or workers.dev).",
      );
      return false;
    }
    try {
      host = assertHttpsHost(candidate.url);
    } catch (error) {
      ui.error(errorMessage(error));
      return false;
    }
    script = candidate.name;
    accountId = candidate.account.id;
    if (!(await registerOnExisting(config, deps, host, project))) return false;
  }

  if (
    await ui.confirm(
      `Write the Dataflare settings to .env?\n${Object.entries(
        dataflareEnvVars(host, project),
      )
        .map(([k, v]) => `  ${k}=${v}`)
        .join("\n")}`,
    )
  ) {
    try {
      const changed = writeDataflareEnv(config.projectPath, host, project);
      ui.info(
        changed.length > 0
          ? `.env: set ${changed.join(", ")}`
          : ".env already had these settings.",
      );
    } catch (error) {
      ui.error(errorMessage(error));
    }
  }

  await offerServiceBinding(config, deps, discovery, script, accountId);

  for (const line of dataflareVerifySteps(host, project, deploymentDir)) {
    ui.info(line);
  }
  return true;
}

export function dataflareChoices(
  candidates: DataflareCandidate[],
): { value: string; label: string; hint?: string }[] {
  return [
    ...candidates.map((c, i) => ({
      value: String(i),
      label: `${c.name} — ${c.url ?? "no public URL"}`,
      hint: `${c.account.name}; ${c.health ? describeHealth(c.health) : "not probed"}`,
    })),
    { value: "setup", label: "Set up a new Dataflare deployment" },
    { value: "skip", label: "Skip" },
  ];
}

async function registerOnExisting(
  config: DataflareProvisionConfig,
  deps: DataflareDeps,
  host: string,
  project: string,
): Promise<boolean> {
  const { ui } = deps;
  const env = deps.env ?? process.env;
  let adminKey = env.GLASS_API_KEY?.trim();
  if (adminKey) {
    ui.info("Using the admin key from GLASS_API_KEY.");
  } else {
    adminKey =
      (await ui.password(
        `Admin key for ${host} (GLASS_API_KEY; not stored)`,
      )) ?? undefined;
  }
  if (!adminKey) return false;

  try {
    const result = await ensureProject(
      { host, adminKey, fetch: deps.fetch },
      project,
      async () => {
        const origins = await ui.text(
          "Allowed browser origins (comma-separated, blank for none)",
          defaultAllowedOrigins(config.productionDomain).join(","),
        );
        return parseOrigins(origins ?? "");
      },
      (body) =>
        ui.confirm(
          `Project ${project} is not registered on ${host}. Send POST ${host}/api/projects ${JSON.stringify(body)}?`,
        ),
    );
    if (result === "declined") {
      ui.warn(`Project ${project} not registered; nothing was sent.`);
      return false;
    }
    ui.info(
      result === "created"
        ? `Registered project ${project} on ${host}.`
        : `Project ${project} already exists on ${host}; left unchanged.`,
    );
    return true;
  } catch (error) {
    ui.error(errorMessage(error));
    return false;
  }
}

async function setUpDeployment(
  config: DataflareProvisionConfig,
  deps: DataflareDeps,
  discovery: DiscoveryResult,
  cf: CloudflareToken,
  project: string,
): Promise<{
  host: string;
  project: string;
  deploymentDir: string;
  accountId: string | null;
} | null> {
  const { ui } = deps;
  let accountId: string | null = discovery.accounts[0]?.id ?? null;
  if (discovery.accounts.length > 1) {
    accountId = await ui.select(
      "Deploy Dataflare into which Cloudflare account?",
      discovery.accounts.map((a) => ({
        value: a.id,
        label: a.name,
        hint: a.id,
      })),
    );
    if (accountId === null) return null;
  }

  const dir = dataflareDeploymentDir(
    config.projectPath,
    defaultProjectId(config.appName),
  );
  const commandLine = dataflareInitCommandLine(dir, project, accountId);
  for (const line of dataflareInitSummary(project)) ui.info(line);
  if (
    !(await ui.confirm(
      `Create ${dir} (outside the app repo) and run:\n  ${commandLine}\n(Cloudflare token from ${cf.source}, passed via CLOUDFLARE_API_TOKEN.)`,
    ))
  ) {
    ui.warn("Dataflare setup skipped; nothing was created.");
    return null;
  }

  try {
    prepareDeploymentDir(dir, config.projectPath);
    ui.step(
      "Running dataflare init (this deploys a Worker; it can take a minute)...",
    );
    const result = runDataflareInit({
      dir,
      project,
      accountId,
      token: cf.token,
      exec: deps.exec,
      env: deps.env,
    });
    ui.info(
      `Dataflare deployed at ${result.host}. Commit ${dir}/.glass (its credentials.json stays git-ignored).`,
    );
    return { ...result, deploymentDir: dir, accountId };
  } catch (error) {
    ui.error(errorMessage(error));
    ui.info(
      `Rerun it yourself (with CLOUDFLARE_API_TOKEN set, or after \`npx wrangler login\`):\n  ${commandLine}`,
    );
    return null;
  }
}

async function offerServiceBinding(
  config: DataflareProvisionConfig,
  deps: DataflareDeps,
  discovery: DiscoveryResult,
  script: string,
  accountId: string | null,
): Promise<void> {
  const { ui } = deps;
  const file = path.join(config.projectPath, "apps/web/wrangler.jsonc");
  if (!existsSync(file)) return;
  const deployAccount = deployAccountId(
    config.projectPath,
    discovery.accounts,
    deps.env ?? process.env,
  );
  const manual = `To call it from the Worker without a public hop, add { "binding": "${DATAFLARE_BINDING}", "service": "${script}" } to "services" in apps/web/wrangler.jsonc (top level and every env) once both Workers share an account.`;
  if (!accountId || !deployAccount || deployAccount !== accountId) {
    ui.info(
      deployAccount
        ? `${script} is not in the account apps/web deploys to; no service binding. ${manual}`
        : `Cannot tell which account apps/web deploys to (set account_id or CLOUDFLARE_ACCOUNT_ID). ${manual}`,
    );
    return;
  }
  let edit: BindingEdit;
  try {
    edit = addDataflareServiceBinding(readFileSync(file, "utf-8"), script);
  } catch (error) {
    ui.error(errorMessage(error));
    return;
  }
  for (const where of edit.conflicts) {
    ui.warn(
      `apps/web/wrangler.jsonc ${where} already binds ${DATAFLARE_BINDING} to another service; left alone.`,
    );
  }
  if (edit.added.length === 0) return;
  if (
    await ui.confirm(
      `Add the service binding { binding: "${DATAFLARE_BINDING}", service: "${script}" } to apps/web/wrangler.jsonc (${edit.added.join(", ")})?`,
    )
  ) {
    writeFileSync(file, edit.text);
    ui.info(
      `apps/web/wrangler.jsonc: ${DATAFLARE_BINDING} bound in ${edit.added.join(", ")}.`,
    );
  }
}
