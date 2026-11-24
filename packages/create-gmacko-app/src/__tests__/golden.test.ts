/**
 * Golden tree digests: pin the scaffolder's current output, file by file, for
 * every flag set the scaffold suite asserts on. A refactor of scaffold.ts must
 * leave every fixture unchanged unless an approved decision says otherwise.
 *
 * Update fixtures with `UPDATE_GOLDEN=1 pnpm vitest run golden`. See
 * golden/README.md for the rules.
 */
import { createHash } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import fs from "fs-extra";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  cleanupApp,
  danglingWorkspaceDeps,
  ensureCliBuilt,
  ensureTempDir,
  runCli,
  TEMPLATE_REPO,
  unusedPatchedDependencies,
} from "./helpers.js";

const GOLDEN_DIR = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "golden",
);
const UPDATE = process.env.UPDATE_GOLDEN === "1";

/** A fixed name: the app name is written into many files. */
const APP_NAME = "golden-app";

const BASE_FLAGS = ["--yes", "--no-install", "--no-git"];

/**
 * One combo per distinct whole-scaffold flag set in scaffold.test.ts. Every
 * combo starts from BASE_FLAGS. The default jj/git init case (no `--no-git`)
 * is not pinned: its VCS metadata is excluded and the rest equals `defaults`.
 */
const COMBOS: ReadonlyArray<{ name: string; flags: string[] }> = [
  { name: "defaults", flags: [] },
  { name: "forgegraph", flags: ["--forgegraph"] },
  {
    name: "forgegraph-custom-domains",
    flags: [
      "--forgegraph-server",
      "https://forge.gmac.io",
      "--forgegraph-preview-domain",
      "pr.preview.gmac.io",
      "--forgegraph-production-domain",
      "app.gmac.io",
    ],
  },
  { name: "saas-bootstrap", flags: ["--saas-bootstrap"] },
  {
    name: "saas-bootstrap-billing-support-operator-apis",
    flags: [
      "--saas-bootstrap",
      "--saas-billing",
      "--saas-support",
      "--saas-operator-apis",
    ],
  },
  {
    name: "saas-all-layers",
    flags: [
      "--saas-collaboration",
      "--saas-billing",
      "--saas-metering",
      "--saas-support",
      "--saas-launch",
      "--saas-referrals",
      "--saas-operator-apis",
    ],
  },
  { name: "saas-launch", flags: ["--saas-launch"] },
  { name: "operator-lane", flags: ["--operator-lane"] },
  { name: "no-ai", flags: ["--no-ai"] },
  { name: "web-only", flags: ["--no-mobile"] },
  { name: "mobile-only", flags: ["--no-web"] },
  {
    name: "integrations-email-resend",
    flags: ["--integrations", "email", "--email-provider", "resend"],
  },
  { name: "integrations-realtime", flags: ["--integrations", "realtime"] },
  {
    name: "integrations-sentry-dataflare-stripe",
    flags: ["--integrations", "sentry,dataflare,stripe"],
  },
  {
    name: "prune-none-web-only",
    flags: ["--no-mobile", "--no-ai", "--prune", "--integrations", ""],
  },
  {
    name: "prune-storage-web-only",
    flags: ["--no-mobile", "--no-ai", "--prune", "--integrations", "storage"],
  },
  {
    name: "prune-none-mobile-only",
    flags: ["--no-web", "--no-ai", "--prune", "--integrations", ""],
  },
  { name: "package-scope-myorg", flags: ["--package-scope", "@myorg"] },
  // Pruned with both platforms (CREA-13 GOLDEN-COVERAGE): shared Expo and
  // web host files lose some integrations' regions and keep others'.
  { name: "prune-core", flags: ["--integrations", "", "--prune"] },
  { name: "prune-defaults", flags: ["--prune"] },
  {
    name: "prune-sentry-stripe-storage-email",
    flags: [
      "--integrations",
      "sentry,stripe,storage,email",
      "--email-provider",
      "resend",
      "--prune",
    ],
  },
  {
    name: "prune-everything",
    flags: [
      "--integrations",
      "sentry,dataflare,forgegraph,stripe,revenuecat,notifications,email,realtime,storage",
      "--email-provider",
      "resend",
      "--prune",
    ],
  },
];

type Digest = Record<string, string>;

/** Directories never digested (VCS metadata, installs, build output). */
const EXCLUDED_DIRS = new Set(["node_modules", ".git", ".turbo", "dist"]);

/**
 * Every scaffold carries a copy of the scaffolder package itself. Its sources
 * change whenever the scaffolder does, and its golden fixtures change whenever
 * they are updated, so hashing them would make every fixture move with every
 * scaffolder edit. Instead the subtree is pinned as present, and only files
 * the scaffolder rewrote (they differ from the template) are listed.
 */
const SELF_COPY = "packages/create-gmacko-app/";

/**
 * Values that differ between two identical runs. Each is replaced with a
 * fixed marker before hashing. Verified by scaffolding every combo twice.
 */
function normalize(relativePath: string, content: Buffer): Buffer {
  // The lock names the CLI version (moves on every release) and, for this
  // suite's local template, a digest of the whole checkout (moves on every
  // commit). Its file and region hashes stay: they move with the files.
  if (relativePath === "app.lock.json") {
    return Buffer.from(
      content
        .toString("utf-8")
        .replace(/^  "cli": "[^"]*"/m, '  "cli": "<normalized-cli-version>"')
        .replace(
          /"templateRef": "[^"]*"/g,
          '"templateRef": "<normalized-template-ref>"',
        ),
    );
  }
  if (relativePath === "gmacko.integrations.json") {
    return Buffer.from(
      content
        .toString("utf-8")
        .replace(
          /"scaffoldedAt": "[^"]*"/,
          '"scaffoldedAt": "<normalized-timestamp>"',
        ),
    );
  }
  return content;
}

function sha256(content: Buffer | string): string {
  return createHash("sha256").update(content).digest("hex");
}

function walk(root: string, dir: string, out: string[]): void {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const absolute = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!EXCLUDED_DIRS.has(entry.name)) walk(root, absolute, out);
      continue;
    }
    out.push(path.relative(root, absolute).split(path.sep).join("/"));
  }
}

function digestEntry(appPath: string, relativePath: string): string {
  const absolute = path.join(appPath, relativePath);
  if (fs.lstatSync(absolute).isSymbolicLink()) {
    return `symlink:${fs.readlinkSync(absolute)}`;
  }
  return sha256(normalize(relativePath, fs.readFileSync(absolute)));
}

function selfCopyEntry(appPath: string, relativePath: string): string | null {
  const templateFile = path.join(TEMPLATE_REPO, relativePath);
  if (!fs.existsSync(templateFile)) return "self-copy:added";
  const output = fs.readFileSync(path.join(appPath, relativePath));
  return output.equals(fs.readFileSync(templateFile))
    ? null
    : "self-copy:modified";
}

function digestTree(appPath: string): Digest {
  const files: string[] = [];
  walk(appPath, appPath, files);
  files.sort();

  const digest: Digest = {};
  let hasSelfCopy = false;
  for (const relativePath of files) {
    if (relativePath.startsWith(SELF_COPY)) {
      hasSelfCopy = true;
      const entry = selfCopyEntry(appPath, relativePath);
      if (entry) digest[relativePath] = entry;
      continue;
    }
    digest[relativePath] = digestEntry(appPath, relativePath);
  }
  if (hasSelfCopy) digest[SELF_COPY] = "self-copy";

  return Object.fromEntries(
    Object.entries(digest).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
  );
}

const DIFF_CAP = 40;

function capped(label: string, lines: string[]): string[] {
  if (lines.length === 0) return [];
  const shown = lines.slice(0, DIFF_CAP);
  const more =
    lines.length > DIFF_CAP
      ? [`  ... and ${lines.length - DIFF_CAP} more`]
      : [];
  return [`${label} (${lines.length}):`, ...shown, ...more];
}

function describeDiff(expected: Digest, actual: Digest): string {
  const added = Object.keys(actual)
    .filter((key) => !(key in expected))
    .map((key) => `  + ${key}`);
  const removed = Object.keys(expected)
    .filter((key) => !(key in actual))
    .map((key) => `  - ${key}`);
  const changed = Object.keys(actual)
    .filter((key) => key in expected && expected[key] !== actual[key])
    .map((key) => `  ~ ${key}`);
  return [
    ...capped("Added", added),
    ...capped("Removed", removed),
    ...capped("Changed", changed),
  ].join("\n");
}

function fixturePath(name: string): string {
  return path.join(GOLDEN_DIR, `${name}.json`);
}

describe("golden scaffold tree digests", () => {
  let runDir: string;

  beforeAll(() => {
    ensureCliBuilt();
    // A private parent directory keeps the fixed APP_NAME from colliding with
    // a concurrent run or a leftover from an aborted one.
    runDir = fs.mkdtempSync(path.join(ensureTempDir(), "golden-"));
  });

  afterAll(() => {
    cleanupApp(runDir);
  }, 120000);

  for (const combo of COMBOS) {
    // The scaffold the digest test made; the install checks reuse it.
    let appPath: string | undefined;

    it(`matches golden/${combo.name}.json`, async () => {
      const result = await runCli({
        appName: APP_NAME,
        flags: [...BASE_FLAGS, ...combo.flags],
        cwd: runDir,
      });
      expect(
        result.exitCode,
        `${result.stderr}\n${result.stdout}`.slice(-2000),
      ).toBe(0);
      appPath = result.appPath;

      const actual = digestTree(result.appPath);
      const file = fixturePath(combo.name);

      if (UPDATE) {
        fs.ensureDirSync(GOLDEN_DIR);
        fs.writeFileSync(file, `${JSON.stringify(actual, null, 2)}\n`);
        return;
      }

      if (!fs.existsSync(file)) {
        throw new Error(
          `Missing fixture golden/${combo.name}.json. Run \`UPDATE_GOLDEN=1 pnpm vitest run golden\`.`,
        );
      }
      // The fixture is this suite's own JSON.stringify(Digest) output.
      const expected: Digest = fs.readJsonSync(file);
      const diff = describeDiff(expected, actual);
      if (diff) {
        throw new Error(
          [
            `Scaffold output for "${combo.name}" (flags: ${[...BASE_FLAGS, ...combo.flags].join(" ")}) differs from golden/${combo.name}.json.`,
            diff,
            "If this change is approved, run `UPDATE_GOLDEN=1 pnpm vitest run golden` and justify the fixture diff in the PR.",
          ].join("\n"),
        );
      }
    }, 120000);

    // What `pnpm install` needs from the workspace, checked without
    // installing: every `workspace:` dependency names a package the scaffold
    // kept (CREA-8 item 1: apps/web -> @gmacko/operator-core), and every
    // patched dependency is still a dependency (CREA-8 item 7:
    // ERR_PNPM_UNUSED_PATCH once packages/db is gone).
    it(`${combo.name}: installable workspace (deps and patches resolve)`, () => {
      if (!appPath) throw new Error("the digest test did not scaffold");
      expect(danglingWorkspaceDeps(appPath)).toEqual([]);
      expect(unusedPatchedDependencies(appPath)).toEqual([]);
    });
  }
});
