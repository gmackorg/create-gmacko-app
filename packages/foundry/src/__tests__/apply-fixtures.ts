import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  type ApplyMode,
  type ApplyResult,
  type AppSpec,
  applyPlan,
  type CapabilityDefinition,
  type CapabilityRegistry,
  defaultExec,
  type Exec,
  LOCK_FILE,
  type Lock,
  parseLock,
  reconcile,
  resolve,
  snapshotForPlan,
  type TransformDefinition,
  validateRegistry,
} from "../index.js";
import { spec } from "./fixtures.js";

/** A small template: core, an analytics capability and a billing one. */
export const TEMPLATE_V1 = {
  "package.json": `{
  "name": "gmacko",
  "private": true,
  "scripts": {
    "dev": "turbo dev",
    "analytics:check": "pnpm -F @gmacko/analytics check",
    "lint": "oxlint ."
  },
  "dependencies": {
    "@gmacko/analytics": "workspace:*",
    "@gmacko/emulate": "^1.0.0",
    "@gmacko/ui": "workspace:*"
  }
}
`,
  "apps/web/wrangler.jsonc": `{
  // The Worker.
  "name": "gmacko-web",
  "services": [
    { "binding": "AUTH", "service": "auth" },
    { "binding": "DATAFLARE", "service": "dataflare" },
    { "binding": "OTHER", "service": "other" }
  ]
}
`,
  "apps/web/src/main.ts": `import { Button } from "@gmacko/ui";

export const worker = "gmacko-web";
export const button = Button;
`,
  "apps/web/src/providers.tsx": `import { Button } from "@gmacko/ui";
// gmacko:begin analytics
import { AnalyticsProvider } from "@gmacko/analytics";
// gmacko:end analytics
// gmacko:begin billing
import { BillingProvider } from "@gmacko/billing";
// gmacko:end billing

export function Providers() {
  return (
    <div>
      {/* gmacko:begin analytics.provider */}
      <AnalyticsProvider />
      {/* gmacko:end analytics.provider */}
      <Button />
    </div>
  );
}
`,
  "apps/web/src/lib/analytics.ts": `export { track } from "@gmacko/analytics";
`,
  "packages/analytics/package.json": `{ "name": "@gmacko/analytics" }
`,
  "packages/analytics/src/index.ts": `export function track(event: string): string {
  return event;
}
`,
  "packages/billing/package.json": `{ "name": "@gmacko/billing" }
`,
  "packages/billing/src/index.ts": `export const plans = ["free", "pro"];
`,
  ".env.example": `APP_URL=http://localhost:3000
# gmacko:begin analytics
VITE_ANALYTICS_KEY=
# gmacko:end analytics
`,
  "README.md": `# Gmacko

<!-- gmacko:begin billing -->
Billing runs on Stripe (\`@gmacko/billing\`).
<!-- gmacko:end billing -->
`,
  "apps/expo/app.config.ts": `export const name = () => {
  return "Gmacko";
} satisfies Record<string, string>;
`,
  "assets/logo.bin": "gmacko-web @gmacko/ui binary-ish\n",
};

/** v2 of the template: analytics and billing changed. */
export const TEMPLATE_V2 = {
  ...TEMPLATE_V1,
  "packages/analytics/src/index.ts": `export function track(event: string): string {
  return event.trim();
}
`,
  "packages/billing/src/index.ts": `export const plans = ["free", "pro", "team"];
`,
  "README.md": `# Gmacko

<!-- gmacko:begin billing -->
Billing runs on Stripe (\`@gmacko/billing\`), with teams.
<!-- gmacko:end billing -->
`,
} satisfies Record<string, string>;

export const STUBS = {
  "analytics-noop": `// Analytics is off. \`create-gmacko-app add analytics\` restores @gmacko/analytics.
export function track(event: string): string {
  return event;
}
`,
} satisfies Record<string, string>;

export function capabilities(
  versions: { analytics?: number; billing?: number } = {},
): CapabilityDefinition[] {
  return [
    {
      id: "analytics",
      version: versions.analytics ?? 1,
      description: "Product analytics",
      when: { path: "analytics.web", contains: "acme" },
      packages: ["packages/analytics"],
      files: ["apps/web/src/lib/analytics.ts"],
      regions: [
        {
          kind: "json",
          file: "package.json",
          pointer: "/dependencies/@gmacko~1analytics",
        },
        {
          kind: "json",
          file: "package.json",
          pointer: "/scripts/analytics:check",
        },
        {
          kind: "json",
          file: "apps/web/wrangler.jsonc",
          pointer: "/services",
          select: { key: "binding", value: "DATAFLARE" },
        },
        { kind: "marker", file: "apps/web/src/providers.tsx", id: "analytics" },
        {
          kind: "marker",
          file: "apps/web/src/providers.tsx",
          id: "analytics.provider",
        },
        { kind: "marker", file: ".env.example", id: "analytics" },
      ],
      absent: {
        stubs: [
          { path: "apps/web/src/lib/analytics.ts", stub: "analytics-noop" },
        ],
      },
    },
    {
      id: "billing",
      version: versions.billing ?? 1,
      description: "Billing",
      when: { path: "saas.billing", equals: true },
      packages: ["packages/billing"],
      regions: [
        { kind: "marker", file: "apps/web/src/providers.tsx", id: "billing" },
        { kind: "marker", file: "README.md", id: "billing" },
      ],
      transforms: ["billing-note"],
    },
    {
      id: "core",
      version: 1,
      description: "The web app",
      files: ["apps/web/src/main.ts"],
    },
  ];
}

export const BILLING_NOTE: TransformDefinition = {
  name: "billing-note",
  phase: "content",
  run(context) {
    if (context.mode === "remove") return;
    context.app.writeText(
      "packages/billing/NOTE.md",
      context.render(`Generated for @gmacko/billing (${context.mode}).\n`),
    );
  },
};

export function transformTable(
  overrides: Partial<Record<string, TransformDefinition>> = {},
): ReadonlyMap<string, TransformDefinition> {
  const note = overrides["billing-note"] ?? BILLING_NOTE;
  return new Map([[note.name, note]]);
}

export function registryOf(
  versions: { analytics?: number; billing?: number } = {},
): CapabilityRegistry {
  return validateRegistry(
    { capabilities: capabilities(versions), stubs: STUBS },
    ["billing-note"],
  );
}

export function tmpDir(label: string): string {
  return fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), `foundry-${label}-`)),
  );
}

export function writeTree(
  root: string,
  files: Readonly<Record<string, string>>,
): void {
  for (const [rel, text] of Object.entries(files)) {
    const abs = path.join(root, ...rel.split("/"));
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, text);
  }
}

export function makeTemplate(
  files: Readonly<Record<string, string>> = TEMPLATE_V1,
): string {
  const dir = tmpDir("template");
  writeTree(dir, files);
  return dir;
}

/** Every file under `root` (excluding .git) → content. */
export function readTree(root: string): Record<string, string> {
  const out: Record<string, string> = {};
  const visit = (abs: string, rel: string) => {
    for (const entry of fs.readdirSync(abs, { withFileTypes: true })) {
      if (entry.name === ".git") continue;
      const childRel = rel === "" ? entry.name : `${rel}/${entry.name}`;
      const childAbs = path.join(abs, entry.name);
      if (entry.isDirectory()) visit(childAbs, childRel);
      else out[childRel] = fs.readFileSync(childAbs, "utf8");
    }
  };
  visit(root, "");
  return Object.fromEntries(
    Object.entries(out).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
  );
}

const GIT_ID = [
  "-c",
  "user.email=foundry@example.com",
  "-c",
  "user.name=foundry",
  "-c",
  "core.hooksPath=/dev/null",
  "-c",
  "commit.gpgsign=false",
  "-c",
  "tag.gpgsign=false",
];

export function git(root: string, ...args: string[]): string {
  return execFileSync("git", [...GIT_ID, ...args], {
    cwd: root,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

export function commitAll(root: string, message = "snapshot"): void {
  if (!fs.existsSync(path.join(root, ".git"))) {
    git(root, "init", "-q", "-b", "main");
  }
  git(root, "add", "-A");
  git(root, "commit", "-q", "--allow-empty", "-m", message);
}

export function readLock(root: string): Lock | null {
  const abs = path.join(root, LOCK_FILE);
  return fs.existsSync(abs) ? parseLock(fs.readFileSync(abs, "utf8")) : null;
}

export interface RunOptions {
  readonly root: string;
  readonly mode: ApplyMode;
  readonly template: string;
  readonly spec?: AppSpec;
  readonly registry?: CapabilityRegistry;
  readonly transforms?: ReadonlyMap<string, TransformDefinition>;
  readonly templateRef?: string;
  readonly install?: boolean;
  readonly force?: boolean;
  readonly exec?: Exec;
  readonly log?: (message: string) => void;
}

/** spec(): analytics on (acme, a fictional provider), billing off; `withBilling` turns it on. */
export function appSpec(
  options: { analytics?: boolean; billing?: boolean } = {},
): AppSpec {
  return spec((draft) => {
    draft.preset = "custom";
    draft.analytics.web = options.analytics === false ? [] : ["acme"];
    draft.analytics.native = [];
    draft.saas.billing = options.billing === true;
  });
}

/** resolve → snapshot → reconcile → applyPlan, as the CLI will. */
export function run(options: RunOptions): ApplyResult {
  const registry = options.registry ?? registryOf();
  const appSpecValue = options.spec ?? appSpec();
  const lock = options.mode === "create" ? null : readLock(options.root);
  const desired = resolve(appSpecValue, registry);
  const snapshot =
    lock === null
      ? { files: {}, regions: {} }
      : snapshotForPlan({
          root: options.root,
          spec: appSpecValue,
          registry,
          stubs: STUBS,
          lock,
        });
  const plan = reconcile(desired, lock, snapshot);
  return applyPlan({
    root: options.root,
    mode: options.mode,
    spec: appSpecValue,
    desired,
    plan,
    lock,
    registry,
    transforms: options.transforms ?? transformTable(),
    stubs: STUBS,
    source: { kind: "local", dir: options.template },
    templateRef: options.templateRef ?? "template-v0.3.0",
    cliVersion: "0.3.0",
    install: options.install ?? false,
    force: options.force ?? false,
    exec: options.exec ?? defaultExec,
    log: options.log ?? (() => {}),
  });
}

/** Runs `fn` and returns the error it throws, checked to be a `kind`. */
export function thrown<T extends Error>(
  fn: () => void,
  kind: new (...args: never[]) => T,
): T {
  try {
    fn();
  } catch (error) {
    if (error instanceof kind) return error;
    throw error;
  }
  throw new Error(`expected a ${kind.name}`);
}

/** `create` into a fresh dir and commit it, ready for add/remove/upgrade. */
export function createApp(
  template: string,
  appSpecValue: AppSpec = appSpec(),
): string {
  const root = path.join(tmpDir("app"), "app");
  run({ root, mode: "create", template, spec: appSpecValue });
  commitAll(root, "create");
  return root;
}
