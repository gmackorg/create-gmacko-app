/**
 * A small template and capability registry shaped like the real ones (same
 * ids and spec selectors for what the tests touch), and apps created from
 * them with foundry's `create` apply, so these tests do not depend on how
 * `create-gmacko-app <name>` scaffolds today.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  type AppSpec,
  applyPlan,
  type CapabilityDefinition,
  LOCK_FILE,
  type Lock,
  parseLock,
  reconcile,
  resolve,
  type TransformDefinition,
  validateRegistry,
} from "@gmacko/foundry";
import { toSpec } from "../../app-spec.js";
import type { CommandContext, Toolkit } from "../../commands/context.js";
import { SPEC_FILE, specText } from "../../commands/context.js";

export const TEMPLATE_V1 = {
  "package.json": `{
  "name": "gmacko",
  "private": true,
  "dependencies": {
    "@gmacko/analytics": "workspace:*",
    "@gmacko/ui": "workspace:*"
  }
}
`,
  "apps/web/src/main.ts": `import { Button } from "@gmacko/ui";

export const worker = "gmacko-web";
export const button = Button;
`,
  "apps/web/src/lib/analytics.ts": `import { track } from "@gmacko/analytics";

export const trackEvent = (event: string) => track(event);
`,
  "apps/web/src/providers.tsx": `import { Button } from "@gmacko/ui";
// gmacko:begin analytics.web
import { AnalyticsProvider } from "@gmacko/analytics";
// gmacko:end analytics.web

export const providers = [Button];
`,
  "apps/web/src/billing.ts": `export const checkout = "stripe";
`,
  "packages/analytics/package.json": `{ "name": "@gmacko/analytics" }
`,
  "packages/analytics/src/index.ts": `export function track(event: string): string {
  return event;
}
`,
  "packages/payments/package.json": `{ "name": "@gmacko/payments" }
`,
  "packages/payments/src/index.ts": `export const plans = ["free", "pro"];
export const currency = "usd";
export const trialDays = 14;
`,
  ".env.example": `APP_URL=http://localhost:3000
# gmacko:begin analytics.dataflare-web
VITE_DATAFLARE_HOST=
VITE_DATAFLARE_PROJECT=
# gmacko:end analytics.dataflare-web
`,
  "README.md": `# Gmacko

<!-- gmacko:begin stripe -->
Billing runs on Stripe (\`@gmacko/payments\`).
<!-- gmacko:end stripe -->
`,
  "scripts/provision.sh": "#!/bin/sh\necho provision\n",
  "AGENTS.md": "# Agents\n",
} satisfies Record<string, string>;

export const TEMPLATE_V2 = {
  ...TEMPLATE_V1,
  "packages/analytics/src/index.ts": `export function track(event: string): string {
  return event.trim();
}
`,
  "packages/payments/src/index.ts": `export const plans = ["free", "pro", "team"];
export const currency = "usd";
export const trialDays = 14;
`,
  "apps/web/src/billing.ts": `export const checkout = "stripe-v2";
`,
} satisfies Record<string, string>;

export const FIXTURE_STUBS = {
  "analytics.web.lib": `// Analytics is off; \`add dataflare\` restores it.
export const trackEvent = (_event: string) => {};
`,
};

const ANY_WEB_ANALYTICS = {
  anyOf: [{ path: "analytics.web", contains: "dataflare" }],
} as const;

export interface FixtureVersions {
  readonly analytics?: number;
  readonly stripe?: number;
}

export function fixtureCapabilities(
  versions: FixtureVersions = {},
  options: { readonly boom?: boolean } = {},
): CapabilityDefinition[] {
  const stripe = versions.stripe ?? 1;
  return [
    {
      id: "ai-pack",
      version: 1,
      description: "Agent docs",
      when: { path: "aiPack", equals: true },
      files: ["AGENTS.md"],
    },
    {
      id: "analytics",
      version: versions.analytics ?? 1,
      description: "@gmacko/analytics",
      when: ANY_WEB_ANALYTICS,
      packages: ["packages/analytics"],
      regions: [
        {
          kind: "json",
          file: "package.json",
          pointer: "/dependencies/@gmacko~1analytics",
        },
      ],
    },
    {
      id: "analytics.dataflare-web",
      version: 1,
      description: "Dataflare in the web app",
      when: { path: "analytics.web", contains: "dataflare" },
      requires: [{ target: "analytics.web" }],
      regions: [
        {
          kind: "marker",
          file: ".env.example",
          id: "analytics.dataflare-web",
        },
      ],
      transforms: options.boom ? ["boom"] : [],
    },
    {
      id: "analytics.web",
      version: 1,
      description: "The web app's analytics facade",
      when: ANY_WEB_ANALYTICS,
      requires: [{ target: "analytics" }],
      files: ["apps/web/src/lib/analytics.ts"],
      regions: [
        {
          kind: "marker",
          file: "apps/web/src/providers.tsx",
          id: "analytics.web",
        },
      ],
      absent: {
        stubs: [
          { path: "apps/web/src/lib/analytics.ts", stub: "analytics.web.lib" },
        ],
      },
    },
    {
      id: "app.base",
      version: 1,
      description: "The web app",
      files: ["apps/web/src/main.ts"],
    },
    {
      id: "provision-script",
      version: 1,
      description: "Provisioning",
      when: { path: "provisionScript", equals: true },
      files: ["scripts/provision.sh"],
    },
    {
      id: "stripe",
      version: stripe,
      description: "Payments",
      when: { path: "integrations.stripe", equals: true },
      packages: ["packages/payments"],
      regions: [{ kind: "marker", file: "README.md", id: "stripe" }],
    },
    {
      id: "stripe.web",
      version: stripe,
      description: "Checkout in the web app",
      when: { path: "integrations.stripe", equals: true },
      requires: [{ target: "stripe", minVersion: stripe }],
      files: ["apps/web/src/billing.ts"],
    },
  ];
}

export const BOOM: TransformDefinition = {
  name: "boom",
  phase: "content",
  run(context) {
    context.app.writeText("apps/web/src/boom.ts", "export {};\n");
    throw new Error("injected failure");
  },
};

export function fixtureToolkit(
  versions: FixtureVersions = {},
  options: { readonly boom?: boolean } = {},
): Toolkit {
  return {
    registrySource: {
      capabilities: fixtureCapabilities(versions, options),
      stubs: FIXTURE_STUBS,
    },
    knownTransforms: ["boom"],
    transforms: new Map([[BOOM.name, BOOM]]),
    stubs: FIXTURE_STUBS,
  };
}

export function tmpDir(label: string): string {
  return fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), `cga-${label}-`)),
  );
}

export function writeTree(root: string, files: Record<string, string>): void {
  for (const [rel, text] of Object.entries(files)) {
    const abs = path.join(root, ...rel.split("/"));
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, text);
  }
}

export function makeTemplate(
  files: Record<string, string> = TEMPLATE_V1,
): string {
  const dir = tmpDir("template");
  writeTree(dir, files);
  return dir;
}

const GIT_ID = [
  "-c",
  "user.email=cga@example.com",
  "-c",
  "user.name=cga",
  "-c",
  "core.hooksPath=/dev/null",
  "-c",
  "commit.gpgsign=false",
];

export function git(root: string, ...args: string[]): string {
  return execFileSync("git", [...GIT_ID, ...args], {
    cwd: root,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

export function commitAll(root: string, message = "snapshot"): void {
  if (!fs.existsSync(path.join(root, ".git")))
    git(root, "init", "-q", "-b", "main");
  git(root, "add", "-A");
  git(root, "commit", "-q", "--allow-empty", "-m", message);
}

/** `core`-preset web app (AI pack + provision script on, no analytics). */
export function coreSpec(edit?: (spec: AppSpec) => void): AppSpec {
  const spec = toSpec("demo-app", {
    preset: "core",
    packageScope: "@acme",
    platforms: { web: true, mobile: false },
  });
  edit?.(spec);
  return spec;
}

export const CREATE_REF = "template-v0.1.0";

/** Creates an app with foundry's create apply, writes its spec, commits. */
export function createFixtureApp(
  template: string,
  spec: AppSpec = coreSpec(),
): string {
  const root = path.join(tmpDir("app"), "demo-app");
  const toolkit = fixtureToolkit();
  const registry = validateRegistry(
    toolkit.registrySource,
    toolkit.knownTransforms,
  );
  const desired = resolve(spec, registry);
  applyPlan({
    root,
    mode: "create",
    spec,
    desired,
    plan: reconcile(desired, null, { files: {}, regions: {} }),
    lock: null,
    registry,
    transforms: toolkit.transforms,
    stubs: toolkit.stubs,
    source: { kind: "local", dir: template },
    templateRef: CREATE_REF,
    cliVersion: "0.1.0",
    install: false,
  });
  fs.writeFileSync(path.join(root, SPEC_FILE), specText(spec));
  commitAll(root, "create");
  return root;
}

export function readLock(root: string): Lock {
  return parseLock(fs.readFileSync(path.join(root, LOCK_FILE), "utf8"));
}

export const read = (root: string, rel: string) =>
  fs.readFileSync(path.join(root, ...rel.split("/")), "utf8");

export const exists = (root: string, rel: string) =>
  fs.existsSync(path.join(root, ...rel.split("/")));

/**
 * A fixture template directory stands for the release tag the fixture
 * apps record (`template-v<version>`); without a ref a local directory
 * would be pinned by its content digest, as `create` pins one.
 */
function templateEnv(
  template: string | undefined,
  extra: NodeJS.ProcessEnv | undefined,
  version: string,
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    CREATE_GMACKO_APP_TEMPLATE_REF: `template-v${version}`,
    ...extra,
  };
  if (template !== undefined) env.CREATE_GMACKO_APP_TEMPLATE_REPO = template;
  return env;
}

export interface Harness {
  readonly context: CommandContext;
  stdout(): string;
  stderr(): string;
}

/** A command context over `cwd` that captures output. */
export function harness(options: {
  readonly cwd: string;
  readonly template?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly toolkit?: Toolkit;
  readonly version?: string;
  readonly confirm?: boolean | null;
  readonly bin?: string;
}): Harness {
  let out = "";
  let err = "";
  const answer = options.confirm === undefined ? null : options.confirm;
  const version = options.version ?? "0.2.0";
  return {
    context: {
      bin: options.bin ?? "create-gmacko-app",
      version,
      toolkit: options.toolkit ?? fixtureToolkit(),
      io: {
        cwd: options.cwd,
        env: templateEnv(options.template, options.env, version),
        stdout: (text) => {
          out += text;
        },
        stderr: (text) => {
          err += text;
        },
        confirm: answer === null ? null : async () => answer,
      },
    },
    stdout: () => out,
    stderr: () => err,
  };
}

const ANSI = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g");

/** Strips ANSI colours. */
export const plain = (text: string) => text.replace(ANSI, "");
