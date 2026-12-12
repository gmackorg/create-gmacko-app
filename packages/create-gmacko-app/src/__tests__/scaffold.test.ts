import { execFileSync } from "node:child_process";
import path from "node:path";
import {
  parseLock,
  parseSpec,
  removeWorkflowSteps,
  SCAFFOLDER_RELEASE_STEPS,
  shouldCopyTemplatePath,
} from "@gmacko/foundry";
import fs from "fs-extra";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { serializeSpec, toSpec } from "../app-spec.js";
import type { IntegrationConfig, PlatformConfig } from "../types.js";
import {
  cleanupApp,
  EXPECTED_FILES,
  ensureCliBuilt,
  ensureTempDir,
  fileExists,
  generateAppName,
  getCliPath,
  isCommandAvailable,
  readFile,
  readJson,
  runCli,
} from "./helpers.js";

const FLEET_SETUP_ACTION =
  /uses: https:\/\/git\.forgegraf\.com\/gmackie\/ci-actions\/fleet\/setup@[a-f0-9]{40}\n/;

/** The `biome.json` fields the formatting assertions read. */
interface BiomeConfigView {
  files?: {
    includes?: string[];
  };
  css?: {
    parser?: {
      tailwindDirectives?: boolean;
    };
  };
}

/** The `package.json` fields the pruning assertions read. */
interface WorkspaceManifest {
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
}

interface PortlessApp {
  name?: string;
  script?: string;
}

/** `portless.json` as the scaffolder writes it: one entry per proxied app. */
interface PortlessManifest {
  apps?: Record<string, PortlessApp>;
}

/** `gmacko.integrations.json` as `writeSpecFiles` in scaffold.ts writes it. */
interface IntegrationManifest {
  preset: string;
  integrations: IntegrationConfig;
  analytics: { web: string[]; native: string[] };
  platforms: PlatformConfig;
  scaffoldedAt: string;
  packageScope: string;
}

describe("create-gmacko-app scaffold", () => {
  let tempDir: string;
  const appsToClean: string[] = [];

  beforeAll(() => {
    ensureCliBuilt();
    tempDir = ensureTempDir();
  });

  // Deleting ~50 scaffolds can outrun vitest.config.ts's 30s `hookTimeout`
  // on a loaded machine, and a timed-out cleanup fails the suite even when
  // every test passed.
  afterAll(() => {
    // Clean up all test apps
    for (const appPath of appsToClean) {
      cleanupApp(appPath);
    }
  }, 900000);

  it("ships only Forgejo-hosted CI actions", () => {
    const root = path.resolve(process.cwd(), "../..");
    expect(fs.existsSync(path.join(root, ".github/workflows"))).toBe(false);
    const workflows = path.join(root, ".forgejo/workflows");
    for (const name of fs.readdirSync(workflows)) {
      const content = fs.readFileSync(path.join(workflows, name), "utf8");
      expect(content, name).not.toContain("github.com");
      for (const action of content.matchAll(/uses: (\S+)/g)) {
        // Fleet kit actions live one level down (fleet/setup, fleet/report).
        expect(action[1], name).toMatch(
          /^https:\/\/git\.forgegraf\.com\/gmackie\/ci-actions\/[a-z-]+(\/[a-z-]+)?@[a-f0-9]{40}$/,
        );
      }
    }
  });

  // Templates a generated app copies by hand or calls: the ForgeGraph deploy
  // workflow and the shared setup action. They use the fleet CI kit
  // (gmackie/ci-actions fleet/README.md): `apps` runners, fleet/setup pinned
  // to a commit, and no archive cache of the pnpm store.
  it("generated-app CI templates use the fleet CI kit", () => {
    const root = path.resolve(process.cwd(), "../..");
    for (const rel of [
      "deploy/forgegraph/deploy.yml",
      "tooling/github/setup/action.yml",
    ]) {
      const content = fs.readFileSync(path.join(root, rel), "utf8");
      expect(content, rel).toMatch(FLEET_SETUP_ACTION);
      expect(content, rel).not.toMatch(/^\s*cache:/m);
      expect(content, rel).not.toMatch(
        /setup-pnpm|setup-node|action-setup|actions\/cache/,
      );
      expect(content, rel).not.toContain("github.com");
      expect(content, rel).not.toContain("ubuntu-latest");
    }
    const deploy = fs.readFileSync(
      path.join(root, "deploy/forgegraph/deploy.yml"),
      "utf8",
    );
    expect(deploy).toContain("runs-on: apps");
    expect(deploy).toContain("group: deploy-${{ github.ref }}");
    expect(deploy).toContain("cancel-in-progress: false");
  });

  it("does not copy the pnpm store that CI keeps inside the checkout", () => {
    expect(shouldCopyTemplatePath("/workspace/app/.pnpm-store")).toBe(false);
    expect(
      shouldCopyTemplatePath("/workspace/app/packages/ui/src/index.ts"),
    ).toBe(true);
    expect(shouldCopyTemplatePath("/workspace/app/.github")).toBe(true);
  });

  describe("basic scaffolding", () => {
    it("should scaffold a new app with defaults", async () => {
      const appName = generateAppName("basic");
      const result = await runCli({
        appName,
        flags: ["--yes", "--no-install", "--no-git"],
        cwd: tempDir,
      });

      appsToClean.push(result.appPath);

      expect(
        result.exitCode,
        `${result.stderr}\n${result.stdout}`.slice(-2000),
      ).toBe(0);
      expect(fileExists(result.appPath, "package.json")).toBe(true);

      // Check root package.json
      const pkg = readJson<{ name: string; scripts?: Record<string, string> }>(
        result.appPath,
        "package.json",
      );
      expect(pkg.name).toBe(appName);

      // Native monitoring reads this field even in a web-only scaffold.
      const integrationsConfig = readFile(
        result.appPath,
        "packages/config/src/integrations.ts",
      );
      expect(integrationsConfig).toContain("preflight: true");
      expect(integrationsConfig).toContain(
        "export const isPreflightEnabled = () => integrations.preflight",
      );

      // Check core files exist
      for (const file of EXPECTED_FILES.core) {
        expect(fileExists(result.appPath, file)).toBe(true);
      }
      // The operator lane is opt-in: no CLI, no stdio MCP server and no root
      // scripts for it. operator-core stays: the web app's /mcp serves it.
      expect(
        fileExists(result.appPath, "packages/operator-core/package.json"),
      ).toBe(true);
      expect(fileExists(result.appPath, "apps/web/src/server/mcp.ts")).toBe(
        true,
      );
      expect(fileExists(result.appPath, "packages/api-cli/package.json")).toBe(
        false,
      );
      expect(
        fileExists(result.appPath, "packages/mcp-server/package.json"),
      ).toBe(false);
      expect(pkg.scripts?.["api:ops"]).toBeUndefined();
      expect(pkg.scripts?.["mcp:app"]).toBeUndefined();
    }, 120000);

    it("should never ship the pre-migration stack", async () => {
      const appName = generateAppName("no-legacy");
      const result = await runCli({
        appName,
        flags: ["--yes", "--no-install", "--no-git"],
        cwd: tempDir,
      });

      appsToClean.push(result.appPath);

      expect(
        result.exitCode,
        `${result.stderr}\n${result.stdout}`.slice(-2000),
      ).toBe(0);
      for (const file of EXPECTED_FILES.legacy) {
        expect(fileExists(result.appPath, file)).toBe(false);
      }

      const workspace = readFile(result.appPath, "pnpm-workspace.yaml");
      const rootPkg = readJson<{ scripts?: Record<string, string> }>(
        result.appPath,
        "package.json",
      );
      // The overrides block floors better-auth's optional `next` peer. That
      // is not a Next.js app, so match the old workspace path instead.
      expect(workspace).not.toContain("apps/next");
      expect(workspace).not.toContain("postgres");
      expect(rootPkg.scripts?.["dev:next"]).toBeUndefined();
      expect(rootPkg.scripts?.["db:legacy:push"]).toBeUndefined();
      expect(rootPkg.scripts?.["trpc:ops"]).toBeUndefined();
    }, 120000);

    it("should include the web app by default", async () => {
      const appName = generateAppName("with-web");
      const result = await runCli({
        appName,
        flags: ["--yes", "--no-install", "--no-git"],
        cwd: tempDir,
      });

      appsToClean.push(result.appPath);

      expect(
        result.exitCode,
        `${result.stderr}\n${result.stdout}`.slice(-2000),
      ).toBe(0);

      for (const file of EXPECTED_FILES.withWeb) {
        expect(fileExists(result.appPath, file)).toBe(true);
      }

      const webPkg = readJson<{
        name: string;
        scripts?: Record<string, string>;
        dependencies?: Record<string, string>;
      }>(result.appPath, "apps/web/package.json");
      expect(webPkg.name).toBe("@gmacko/web");
      expect(webPkg.scripts?.dev).toBe("vite dev");
      expect(webPkg.scripts?.build).toBe("vite build");
      expect(webPkg.dependencies?.["@gmacko/api"]).toBeDefined();
      expect(webPkg.dependencies?.["@gmacko/api-client"]).toBeDefined();
      expect(webPkg.dependencies?.["@gmacko/domain"]).toBeDefined();
      expect(webPkg.dependencies?.["@tanstack/react-start"]).toBeDefined();
      expect(webPkg.dependencies?.effect).toBeDefined();
    }, 120000);

    it("should scaffold the D1 data layer and name the Worker after the app", async () => {
      const appName = generateAppName("d1-lane");
      const result = await runCli({
        appName,
        flags: ["--yes", "--no-install", "--no-git"],
        cwd: tempDir,
      });

      appsToClean.push(result.appPath);

      expect(
        result.exitCode,
        `${result.stderr}\n${result.stdout}`.slice(-2000),
      ).toBe(0);

      const dbPackage = readJson<{
        dependencies?: Record<string, string>;
        scripts?: Record<string, string>;
      }>(result.appPath, "packages/db/package.json");
      const wranglerConfig = readFile(
        result.appPath,
        "apps/web/wrangler.jsonc",
      );
      const migrations = fs.readdirSync(
        path.join(result.appPath, "packages/db/migrations"),
      );

      expect(dbPackage.dependencies?.["drizzle-orm"]).toBeDefined();
      expect(dbPackage.dependencies?.["@effect/sql-d1"]).toBeDefined();
      expect(dbPackage.dependencies?.postgres).toBeUndefined();
      expect(dbPackage.scripts?.["migrate:local"]).toContain(
        "wrangler d1 migrations apply DB --local",
      );
      expect(migrations.some((file) => file.endsWith(".sql"))).toBe(true);

      // The template's `gmacko-web` Worker/D1 names become `<app>-web`.
      expect(wranglerConfig).toContain(`"name": "${appName}-web"`);
      expect(wranglerConfig).toContain(`"${appName}-web-staging"`);
      expect(wranglerConfig).toContain(`"${appName}-web-preview"`);
      expect(wranglerConfig).not.toContain("gmacko-web");
      expect(wranglerConfig).toContain('"binding": "DB"');
      expect(wranglerConfig).toContain('"d1_databases"');

      // Next steps point at the D1 workflow, not a database URL.
      expect(result.stdout).toContain(
        `wrangler d1 create ${appName}-web-staging`,
      );
      expect(result.stdout).toContain("migrate:local");
      expect(result.stdout).not.toContain("DATABASE_URL=");
    }, 120000);

    it("should include Storybook in packages/ui by default", async () => {
      const appName = generateAppName("with-storybook");
      const result = await runCli({
        appName,
        flags: ["--yes", "--no-install", "--no-git"],
        cwd: tempDir,
      });

      appsToClean.push(result.appPath);

      expect(
        result.exitCode,
        `${result.stderr}\n${result.stdout}`.slice(-2000),
      ).toBe(0);

      for (const file of EXPECTED_FILES.withStorybook) {
        expect(fileExists(result.appPath, file)).toBe(true);
      }

      const uiPkg = readJson<{ scripts?: Record<string, string> }>(
        result.appPath,
        "packages/ui/package.json",
      );
      expect(uiPkg.scripts?.storybook).toContain("storybook dev");
    }, 120000);

    it("should include mobile app by default", async () => {
      const appName = generateAppName("with-mobile");
      const result = await runCli({
        appName,
        flags: ["--yes", "--no-install", "--no-git"],
        cwd: tempDir,
      });

      appsToClean.push(result.appPath);

      expect(
        result.exitCode,
        `${result.stderr}\n${result.stdout}`.slice(-2000),
      ).toBe(0);

      for (const file of EXPECTED_FILES.withMobile) {
        expect(fileExists(result.appPath, file)).toBe(true);
      }
    }, 120000);

    it("should include AI workflow by default", async () => {
      const appName = generateAppName("with-ai");
      const result = await runCli({
        appName,
        flags: ["--yes", "--no-install", "--no-git"],
        cwd: tempDir,
      });

      appsToClean.push(result.appPath);

      expect(
        result.exitCode,
        `${result.stderr}\n${result.stdout}`.slice(-2000),
      ).toBe(0);

      for (const file of EXPECTED_FILES.withAi) {
        expect(fileExists(result.appPath, file)).toBe(true);
      }
    }, 120000);

    it("should include Claude planning and design workflow guidance", async () => {
      const appName = generateAppName("with-claude-guidance");
      const result = await runCli({
        appName,
        flags: ["--yes", "--no-install", "--no-git"],
        cwd: tempDir,
      });

      appsToClean.push(result.appPath);

      expect(
        result.exitCode,
        `${result.stderr}\n${result.stdout}`.slice(-2000),
      ).toBe(0);

      const agentsInstructions = readFile(result.appPath, "AGENTS.md");
      const claudeInstructions = readFile(result.appPath, "CLAUDE.md");
      const initialProposal = readFile(
        result.appPath,
        "docs/ai/INITIAL_PROPOSAL.md",
      );

      expect(agentsInstructions).toContain("Codex");
      expect(agentsInstructions).toContain("Claude Code");
      expect(agentsInstructions).toContain("OpenCode");
      expect(claudeInstructions).toContain("superpowers:brainstorming");
      expect(claudeInstructions).toContain("/plan-ceo-review");
      expect(claudeInstructions).toContain("/plan-eng-review");
      expect(claudeInstructions).toContain("/design-consultation");
      expect(claudeInstructions).toContain("DESIGN.md");
      expect(claudeInstructions).toContain(
        "pnpm --filter @gmacko/ui storybook",
      );

      expect(initialProposal).toContain("superpowers:brainstorming");
      expect(initialProposal).toContain("/plan-ceo-review");
      expect(initialProposal).toContain("/plan-eng-review");
      expect(initialProposal).toContain("/design-consultation");
    }, 120000);

    it("should include create-gmacko-app repo skill guidance for Claude", async () => {
      const appName = generateAppName("with-gmacko-skill");
      const result = await runCli({
        appName,
        flags: ["--yes", "--no-install", "--no-git"],
        cwd: tempDir,
      });

      appsToClean.push(result.appPath);

      expect(
        result.exitCode,
        `${result.stderr}\n${result.stdout}`.slice(-2000),
      ).toBe(0);

      const claudeInstructions = readFile(result.appPath, "CLAUDE.md");
      const repoSkill = readFile(
        result.appPath,
        ".claude/skills/create-gmacko-app-workflow/SKILL.md",
      );

      expect(claudeInstructions).toContain("create-gmacko-app-workflow");
      expect(repoSkill).toContain("apps/web");
      expect(repoSkill).toContain("packages/domain");
      expect(repoSkill).toContain("packages/api-client");
      expect(repoSkill).toContain("packages/ui");
      expect(repoSkill).toContain("docs/ai");
      expect(repoSkill).toContain("Storybook");
      expect(repoSkill).not.toContain("apps/nextjs");
    }, 120000);

    // SCOPE-FG: ForgeGraph is opt-in. Without --forgegraph there is no
    // .forgegraph.yaml, no forge:* script, and nothing that points at them.
    it("should not scaffold ForgeGraph unless asked", async () => {
      const result = await runCli({
        appName: generateAppName("no-forgegraph"),
        flags: ["--yes", "--no-install", "--no-git"],
        cwd: tempDir,
      });
      appsToClean.push(result.appPath);
      expect(
        result.exitCode,
        `${result.stderr}\n${result.stdout}`.slice(-2000),
      ).toBe(0);

      expect(fileExists(result.appPath, ".forgegraph.yaml")).toBe(false);
      const pkg = readJson<{ scripts?: Record<string, string> }>(
        result.appPath,
        "package.json",
      );
      const forgeScripts = Object.keys(pkg.scripts ?? {}).filter((name) =>
        name.startsWith("forge:"),
      );
      // forge:api builds the Forge product API, not ForgeGraph.
      expect(forgeScripts).toEqual(["forge:api"]);
      expect(
        readFile(result.appPath, "packages/config/src/integrations.ts"),
      ).toContain("forgegraph: false,");

      const forgeGraphReference = /pnpm forge:(?!api)|\.forgegraph\.yaml/;
      expect(readFile(result.appPath, "README.md")).not.toMatch(
        forgeGraphReference,
      );
      expect(result.stdout).not.toMatch(forgeGraphReference);
      // The scripts only mention ForgeGraph behind a .forgegraph.yaml check.
      expect(readFile(result.appPath, "scripts/setup.sh")).toContain(
        'if [ -f .forgegraph.yaml ]; then\n  echo "  3. The repo installs @forgegraph/cli',
      );
      expect(readFile(result.appPath, "scripts/bootstrap-local.sh")).toContain(
        'elif [ -f .forgegraph.yaml ]; then\n  echo "  pnpm forge:doctor"',
      );
    }, 120000);

    it("should scaffold ForgeGraph repo metadata for the Workers + D1 lane with --forgegraph", async () => {
      const appName = generateAppName("forgegraph-bootstrap");
      const result = await runCli({
        appName,
        flags: ["--yes", "--no-install", "--no-git", "--forgegraph"],
        cwd: tempDir,
      });

      appsToClean.push(result.appPath);

      expect(
        result.exitCode,
        `${result.stderr}\n${result.stdout}`.slice(-2000),
      ).toBe(0);

      const forgeGraphConfig = readFile(result.appPath, ".forgegraph.yaml");

      expect(forgeGraphConfig).toContain(`app: ${appName}`);
      expect(forgeGraphConfig).toContain("server: https://forge.example.com");
      expect(forgeGraphConfig).toContain("db:");
      expect(forgeGraphConfig).toContain("type: d1");
      expect(forgeGraphConfig).toContain(
        "migrate: node scripts/deploy-stage.mjs --migrate-only",
      );
      expect(forgeGraphConfig).toContain("stages:");
      expect(forgeGraphConfig).toContain("- name: staging");
      expect(forgeGraphConfig).toContain("- name: production");
      expect(forgeGraphConfig).toContain("sortOrder: 10");
      expect(forgeGraphConfig).toContain("sortOrder: 20");
      expect(forgeGraphConfig).toContain("platform: cloudflare-workers");
      expect(forgeGraphConfig).toContain(`workerName: ${appName}-web-staging`);
      expect(forgeGraphConfig).toContain(`workerName: ${appName}-web\n`);
      expect(forgeGraphConfig).toContain("configPath: apps/web/wrangler.jsonc");
      // The stage target deploys only (`wrangler deploy`); ForgeGraph runs
      // `db.migrate` before it, so the migration is never done twice.
      expect(forgeGraphConfig).toContain(
        "deploy: pnpm -F @gmacko/web deploy:staging",
      );
      expect(forgeGraphConfig).toContain(
        "deploy: pnpm -F @gmacko/web deploy:production",
      );
      expect(forgeGraphConfig).toContain("resources:");
      expect(forgeGraphConfig).toContain("d1:");
      expect(forgeGraphConfig).toContain(`- name: ${appName}-web-preview`);
      expect(forgeGraphConfig).toContain("# ForgeGraph operator notes:");
      expect(forgeGraphConfig).toContain(
        "# primary web service path: apps/web",
      );
      expect(forgeGraphConfig).toContain(
        "# healthcheck path: /.well-known/forge-health",
      );
      expect(forgeGraphConfig).toContain("# database strategy: cloudflare-d1");
      expect(forgeGraphConfig).toContain(
        "# preview domain: change-me.preview.example.com",
      );
      expect(forgeGraphConfig).toContain(
        "# production domain: change-me.example.com",
      );
      // CREA-8 item 3: the contract once named apps/nextjs and Postgres.
      expect(forgeGraphConfig).not.toContain("postgres");
      expect(forgeGraphConfig).not.toContain("nextjs");
      expect(forgeGraphConfig).not.toContain("nodeId");
      expect(forgeGraphConfig).not.toContain("flakeRef");

      const pkg = readJson<{ scripts?: Record<string, string> }>(
        result.appPath,
        "package.json",
      );
      expect(pkg.scripts?.["forge:init"]).toBe("forge init --full");
      expect(pkg.scripts?.["forge:doctor"]).toBe("forge doctor");
      expect(pkg.scripts?.["forge:status"]).toBe("forge status");
      expect(pkg.scripts?.["forge:diff"]).toBe("forge diff");
      expect(pkg.scripts?.["forge:apply"]).toBe("forge apply");
      expect(pkg.scripts?.["forge:pull"]).toBe("forge pull");
      expect(pkg.scripts?.["forge:deploy:staging"]).toBe(
        "forge deploy create staging --wait",
      );
      expect(pkg.scripts?.["forge:deploy:production"]).toBe(
        "forge deploy create production --wait",
      );
      expect(pkg.scripts?.["forge:stages"]).toBe("forge stage list");
      expect(readFile(result.appPath, "README.md")).toContain(
        "pnpm forge:deploy:staging",
      );
    }, 120000);

    it("should allow ForgeGraph config to be customized from CLI flags", async () => {
      const appName = generateAppName("forgegraph-custom");
      const result = await runCli({
        appName,
        flags: [
          "--yes",
          "--no-install",
          "--no-git",
          "--forgegraph-server",
          "https://forge.gmac.io",
          "--forgegraph-preview-domain",
          "pr.preview.gmac.io",
          "--forgegraph-production-domain",
          "app.gmac.io",
        ],
        cwd: tempDir,
      });

      appsToClean.push(result.appPath);

      expect(
        result.exitCode,
        `${result.stderr}\n${result.stdout}`.slice(-2000),
      ).toBe(0);

      const forgeGraphConfig = readFile(result.appPath, ".forgegraph.yaml");

      expect(forgeGraphConfig).toContain("server: https://forge.gmac.io");
      expect(forgeGraphConfig).toContain(
        "# preview domain: pr.preview.gmac.io",
      );
      expect(forgeGraphConfig).toContain("# production domain: app.gmac.io");
    }, 120000);

    it("should scaffold with forgegraph integration config", async () => {
      const appName = generateAppName("forgegraph-integration");
      const result = await runCli({
        appName,
        flags: ["--yes", "--no-install", "--no-git", "--forgegraph"],
        cwd: tempDir,
      });

      appsToClean.push(result.appPath);
      expect(
        result.exitCode,
        `${result.stderr}\n${result.stdout}`.slice(-2000),
      ).toBe(0);

      const integrationsConfig = readFile(
        result.appPath,
        "packages/config/src/integrations.ts",
      );
      expect(integrationsConfig).toContain("forgegraph: true");

      const forgeGraphConfig = readFile(result.appPath, ".forgegraph.yaml");
      expect(forgeGraphConfig).toContain(
        "# healthcheck path: /.well-known/forge-health",
      );
      expect(forgeGraphConfig).toContain("type: d1");
    }, 120000);

    // CREA-8 item 2: the template's own name, title, Twitter handle and
    // local dev host leaked into generated apps.
    it("should apply the app name to the title, dev host and portless", async () => {
      const appName = generateAppName("identity");
      const result = await runCli({
        appName,
        flags: ["--yes", "--no-install", "--no-git"],
        cwd: tempDir,
      });
      appsToClean.push(result.appPath);
      expect(
        result.exitCode,
        `${result.stderr}\n${result.stdout}`.slice(-2000),
      ).toBe(0);

      const displayName = appName
        .split("-")
        .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
        .join(" ");
      const rootRoute = readFile(
        result.appPath,
        "apps/web/src/routes/__root.tsx",
      );
      expect(rootRoute).toContain(`const TITLE = "${displayName}";`);
      expect(rootRoute).not.toContain("Gmacko App");
      expect(rootRoute).not.toContain("@jullerino");

      const portless = readJson<PortlessManifest & { name?: string }>(
        result.appPath,
        "portless.json",
      );
      expect(portless.name).toBe(appName);
      expect(portless.apps?.["apps/web"]?.name).toBe(appName);
      expect(readFile(result.appPath, "apps/web/package.json")).toContain(
        `"dev:portless": "portless ${appName} node scripts/dev-portless.mjs"`,
      );
      // emulate's OAuth redirect URIs must agree with the portless host.
      const emulate = readFile(result.appPath, "emulate.config.yaml");
      expect(emulate).toContain(
        `https://${appName}.localhost/api/auth/callback/github`,
      );
      for (const file of [
        "emulate.config.yaml",
        ".env.example",
        "README.md",
        "AGENTS.md",
        "scripts/bootstrap-local.sh",
        "test/emulate-services.test.ts",
      ]) {
        expect(readFile(result.appPath, file), file).not.toContain(
          "gmacko.localhost",
        );
      }
      expect(result.stdout).toContain(`https://${appName}.localhost`);
    }, 120000);

    // CREA-8 item 8.
    it("should describe the web app as TanStack Start in --help", () => {
      const help = execFileSync("node", [getCliPath(), "--help"], {
        encoding: "utf-8",
      });
      expect(help).not.toContain("Next.js");
      expect(help).toMatch(/--web\s+Include the web app: TanStack Start/);
    });

    it("should reject the removed --tanstack-start and --vinext flags", async () => {
      for (const flag of ["--tanstack-start", "--vinext"]) {
        const appName = generateAppName("removed-flag");
        const result = await runCli({
          appName,
          flags: ["--yes", "--no-install", "--no-git", flag],
          cwd: tempDir,
        });

        appsToClean.push(result.appPath);

        expect(result.exitCode).not.toBe(0);
        expect(result.stderr).toContain(`unknown option '${flag}'`);
        expect(fileExists(result.appPath, "package.json")).toBe(false);
      }
    }, 120000);

    it("should scaffold stronger Expo development-build defaults", async () => {
      const appName = generateAppName("expo-dx");
      const result = await runCli({
        appName,
        flags: ["--yes", "--no-install", "--no-git"],
        cwd: tempDir,
      });

      appsToClean.push(result.appPath);

      expect(
        result.exitCode,
        `${result.stderr}\n${result.stdout}`.slice(-2000),
      ).toBe(0);
      expect(fileExists(result.appPath, "apps/expo/README.md")).toBe(true);

      const expoPkg = readJson<{
        scripts?: Record<string, string>;
        dependencies?: Record<string, string>;
      }>(result.appPath, "apps/expo/package.json");
      const expoReadme = readFile(result.appPath, "apps/expo/README.md");
      const expoConfig = readFile(result.appPath, "apps/expo/app.config.ts");
      const expoIndex = readFile(result.appPath, "apps/expo/src/app/index.tsx");
      const expoSettings = readFile(
        result.appPath,
        "apps/expo/src/app/settings.tsx",
      );
      const settingsService = readFile(
        result.appPath,
        "packages/api/src/settings/service.ts",
      );
      const authIndex = readFile(result.appPath, "packages/auth/src/index.ts");
      const mobileQa = readFile(result.appPath, "apps/expo/docs/mobile-qa.md");
      const rootReadme = readFile(result.appPath, "README.md");
      const expectedDisplayName = appName
        .split("-")
        .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
        .join(" ");

      expect(expoPkg.scripts?.["dev:client"]).toBeDefined();
      expect(expoPkg.scripts?.["build:device:ios"]).toBeDefined();
      expect(expoPkg.scripts?.["build:device:android"]).toBeDefined();
      expect(expoPkg.scripts?.["check:app-store"]).toBe(
        "node ./scripts/check-app-store-readiness.mjs",
      );
      expect(expoPkg.dependencies?.["expo-apple-authentication"]).toBeDefined();
      expect(expoPkg.dependencies?.["@gmacko/api-client"]).toBeDefined();
      expect(expoReadme).toContain("Expo Orbit");
      expect(expoReadme).toContain("development build");
      expect(expoReadme).toContain("EXPO_PUBLIC_APP_DOMAIN");
      expect(expoReadme).toContain("associated domains");
      expect(expoReadme).toContain("bundle identifier");
      expect(expoReadme).toContain("Sign in with Apple");
      expect(expoReadme).toContain("account deletion");
      expect(expoConfig).toContain(`slug: "${appName}"`);
      expect(expoConfig).toContain(`scheme: "${appName}"`);
      expect(expoConfig).toContain(
        `const base = "com.gmacko.${appName.replace(/-/g, "")}"`,
      );
      expect(expoConfig).toContain(`return "${expectedDisplayName}";`);
      expect(expoConfig).toContain(
        `return "${expectedDisplayName} (Preview)";`,
      );
      expect(expoConfig).toContain(`return "${expectedDisplayName} (Dev)";`);
      // Store builds, OTA and push go through Preflight, not EAS.
      expect(fileExists(result.appPath, "apps/expo/eas.json")).toBe(false);
      expect(expoConfig).not.toContain("u.expo.dev");
      expect(
        readFile(result.appPath, "apps/expo/preflight/build-profiles.json"),
      ).toContain(`/api/preflight/v1/ota/${appName}"`);
      expect(expoConfig).toContain("EXPO_PUBLIC_APP_DOMAIN");
      expect(expoConfig).toContain('"change-me.example.com"');
      expect(expoConfig).toContain("usesAppleSignIn: true");
      expect(expoConfig).toContain('"expo-apple-authentication"');
      expect(expoConfig).toContain(
        "associatedDomains: [`applinks:${ASSOCIATED_DOMAIN}`]",
      );
      expect(expoConfig).toContain('scheme: "https"');
      expect(expoConfig).toContain("host: ASSOCIATED_DOMAIN");
      expect(expoConfig).toContain(
        "Scaffold note: replace these app identifiers and domains before store submission.",
      );
      expect(expoIndex).toContain("AppleAuthenticationButton");
      expect(expoIndex).toContain('provider: "apple"');
      expect(expoSettings).toContain("Delete Account");
      expect(expoSettings).toContain("deleteAccount");
      expect(settingsService).toContain("deleteAccount");
      expect(authIndex).toContain("apple");
      expect(authIndex).toContain("https://appleid.apple.com");
      expect(mobileQa).toContain("Sign in with Apple");
      expect(mobileQa).toContain("account deletion");
      expect(rootReadme).toContain("Scaffold profile");
      expect(rootReadme).toContain(
        "Platforms: Web (TanStack Start + Effect on Cloudflare Workers, D1), Expo",
      );
      expect(rootReadme).toContain(
        "Product API: Forge (`forge/` hosted by `apps/forge`, `docs/INTEGRATE.md`)",
      );
      expect(
        fileExists(result.appPath, "forge/src/customers/customer.forge"),
      ).toBe(true);
      expect(fileExists(result.appPath, "forge/src/posts/post.forge")).toBe(
        true,
      );
      expect(fileExists(result.appPath, "docs/INTEGRATE.md")).toBe(true);
      expect(rootReadme).toContain(
        "Default deploy path: ForgeGraph → one Cloudflare Worker + one D1 per stage (migrate, then deploy)",
      );
      expect(rootReadme).toContain("pnpm bootstrap:local");
      expect(rootReadme).not.toContain(
        "Generated repos replace this block with a scaffold-specific profile summary.",
      );
      expect(rootReadme).toContain("Expo Orbit");
      expect(rootReadme).toContain("dev:client");
    }, 120000);

    it("should scaffold an app-store readiness script for Expo", async () => {
      const appName = generateAppName("expo-app-store");
      const result = await runCli({
        appName,
        flags: ["--yes", "--no-install", "--no-git"],
        cwd: tempDir,
      });

      appsToClean.push(result.appPath);

      expect(
        result.exitCode,
        `${result.stderr}\n${result.stdout}`.slice(-2000),
      ).toBe(0);
      expect(
        fileExists(
          result.appPath,
          "apps/expo/scripts/check-app-store-readiness.mjs",
        ),
      ).toBe(true);

      const appStoreCheck = readFile(
        result.appPath,
        "apps/expo/scripts/check-app-store-readiness.mjs",
      );

      expect(appStoreCheck).toContain("change-me.example.com");
      expect(appStoreCheck).toContain("your-project-id");
      expect(appStoreCheck).toContain("Your App Name");
      expect(appStoreCheck).toContain("privacy_url.txt");
      expect(appStoreCheck).toContain("support_url.txt");
      expect(appStoreCheck).toContain("process.exit(1)");
    }, 120000);

    it("should scaffold web env files without vercel presets", async () => {
      const appName = generateAppName("no-vercel-env");
      const result = await runCli({
        appName,
        flags: ["--yes", "--no-install", "--no-git"],
        cwd: tempDir,
      });

      appsToClean.push(result.appPath);

      expect(
        result.exitCode,
        `${result.stderr}\n${result.stdout}`.slice(-2000),
      ).toBe(0);

      const webEnv = readFile(result.appPath, "apps/web/src/env.ts");

      expect(webEnv).not.toContain("presets-zod");
      expect(webEnv).not.toContain("vercel()");
    }, 120000);

    it("should scaffold without vercel-specific runtime env hooks", async () => {
      const appName = generateAppName("no-vercel-runtime");
      const result = await runCli({
        appName,
        flags: ["--yes", "--no-install", "--no-git"],
        cwd: tempDir,
      });

      appsToClean.push(result.appPath);

      expect(
        result.exitCode,
        `${result.stderr}\n${result.stdout}`.slice(-2000),
      ).toBe(0);

      const turboConfig = readFile(result.appPath, "turbo.json");
      const analyticsWeb = readFile(
        result.appPath,
        "packages/analytics/src/web/index.tsx",
      );
      const monitoringWeb = readFile(
        result.appPath,
        "packages/monitoring/src/web/index.ts",
      );
      const previewConfig = readFile(
        result.appPath,
        "packages/config/src/preview.ts",
      );

      expect(turboConfig).not.toContain("VERCEL_ENV");
      expect(turboConfig).not.toContain("VERCEL_URL");
      expect(analyticsWeb).not.toContain("VERCEL_ENV");
      expect(monitoringWeb).not.toContain("VERCEL_ENV");
      expect(previewConfig).not.toContain("VERCEL_GIT_COMMIT_REF");
      expect(previewConfig).not.toContain("VERCEL_GIT_COMMIT_SHA");
    }, 120000);

    it("should not ship legacy k8s or sst deployment assets", async () => {
      const appName = generateAppName("no-legacy-deploy-assets");
      const result = await runCli({
        appName,
        flags: ["--yes", "--no-install", "--no-git"],
        cwd: tempDir,
      });

      appsToClean.push(result.appPath);

      expect(
        result.exitCode,
        `${result.stderr}\n${result.stdout}`.slice(-2000),
      ).toBe(0);
      expect(fileExists(result.appPath, "deploy/README.md")).toBe(true);
      expect(fileExists(result.appPath, "deploy/k8s")).toBe(false);
      expect(fileExists(result.appPath, "deploy/sst")).toBe(false);
    }, 120000);

    it("should scaffold a Workers preview workflow named after the app", async () => {
      const appName = generateAppName("forgegraph-preview");
      const result = await runCli({
        appName,
        flags: ["--yes", "--no-install", "--no-git"],
        cwd: tempDir,
      });

      appsToClean.push(result.appPath);

      expect(
        result.exitCode,
        `${result.stderr}\n${result.stdout}`.slice(-2000),
      ).toBe(0);

      const previewWorkflow = readFile(
        result.appPath,
        ".forgejo/workflows/preview.yml",
      );

      // Workers Versions, not a Worker per PR: `preview:upload` is
      // `CLOUDFLARE_ENV=preview vite build && wrangler versions upload`.
      expect(previewWorkflow).toContain("preview:upload");
      expect(previewWorkflow).toContain("wrangler versions upload");
      expect(previewWorkflow).not.toContain("--name");
      expect(previewWorkflow).toContain(`${appName}-web-preview`);
      expect(previewWorkflow).not.toContain("gmacko-web");
      expect(previewWorkflow).not.toContain("DEPLOY_TARGET");
      expect(previewWorkflow).not.toContain("Deploy to Vercel");
      expect(previewWorkflow).not.toContain("Deploy to Kubernetes");
      expect(previewWorkflow).not.toContain("vercel");
      expect(previewWorkflow).not.toContain("kubectl");
    }, 120000);

    it("should scaffold agent workflows around AGENTS.md and agent-native configs", async () => {
      const appName = generateAppName("agent-dx");
      const result = await runCli({
        appName,
        flags: ["--yes", "--no-install", "--no-git"],
        cwd: tempDir,
      });

      appsToClean.push(result.appPath);

      expect(
        result.exitCode,
        `${result.stderr}\n${result.stdout}`.slice(-2000),
      ).toBe(0);

      const agentsInstructions = readFile(result.appPath, "AGENTS.md");
      const claudeInstructions = readFile(result.appPath, "CLAUDE.md");
      const developerExperience = readFile(
        result.appPath,
        "docs/ai/DEVELOPER_EXPERIENCE.md",
      );
      const claudeSettings = readJson<{
        permissions?: {
          additionalDirectories?: string[];
          deny?: string[];
        };
      }>(result.appPath, ".claude/settings.json");
      const openCodeConfig = readJson<{
        instructions?: string[];
      }>(result.appPath, "opencode.json");
      const mcpConfig = readJson<{
        mcpServers?: Record<string, { command?: string; args?: string[] }>;
      }>(result.appPath, ".mcp.json");

      expect(agentsInstructions).toContain("AGENTS.md");
      expect(agentsInstructions).toContain("Codex");
      expect(agentsInstructions).toContain("Claude Code");
      expect(agentsInstructions).toContain("OpenCode");
      expect(agentsInstructions).toContain("apps/web");
      expect(agentsInstructions).not.toContain("dev:next");
      expect(claudeInstructions).toContain("AGENTS.md");
      expect(developerExperience).toContain("ForgeGraph");
      expect(developerExperience).toContain("TanStack Start");
      expect(developerExperience).toContain("Expo Orbit");
      expect(developerExperience).not.toContain("vinext");
      expect(claudeSettings.permissions?.additionalDirectories).toContain(
        "../ForgeGraph",
      );
      expect(openCodeConfig.instructions).toContain("AGENTS.md");
      expect(openCodeConfig.instructions).toContain(
        "docs/ai/DEVELOPER_EXPERIENCE.md",
      );
      // `.mcp.json` ships empty; only the operator lane adds a server.
      expect(mcpConfig.mcpServers).toEqual({});

      const rootReadme = readFile(result.appPath, "README.md");
      expect(rootReadme).toContain("Agent quickstart");
      expect(rootReadme).toContain("AGENTS.md");
      expect(rootReadme).toContain(".mcp.json");
      expect(rootReadme).toContain(".claude/settings.json");
      expect(rootReadme).toContain("opencode.json");
    }, 120000);

    it("should scaffold a Claude SaaS bootstrap pack when requested", async () => {
      const appName = generateAppName("saas-bootstrap");
      const result = await runCli({
        appName,
        flags: ["--yes", "--no-install", "--no-git", "--saas-bootstrap"],
        cwd: tempDir,
      });

      appsToClean.push(result.appPath);

      expect(
        result.exitCode,
        `${result.stderr}\n${result.stdout}`.slice(-2000),
      ).toBe(0);
      expect(
        fileExists(result.appPath, ".claude/skills/bootstrap-saas/SKILL.md"),
      ).toBe(true);
      expect(
        fileExists(
          result.appPath,
          ".claude/skills/launch-landing-page/SKILL.md",
        ),
      ).toBe(true);
      expect(
        fileExists(
          result.appPath,
          ".claude/skills/setup-stripe-billing/SKILL.md",
        ),
      ).toBe(true);
      expect(
        fileExists(
          result.appPath,
          ".claude/skills/bootstrap-expo-app/SKILL.md",
        ),
      ).toBe(true);
      expect(
        fileExists(
          result.appPath,
          ".claude/skills/test-mobile-with-maestro/SKILL.md",
        ),
      ).toBe(true);
      expect(fileExists(result.appPath, "docs/ai/BOOTSTRAP_PLAYBOOK.md")).toBe(
        true,
      );

      const claudeInstructions = readFile(result.appPath, "CLAUDE.md");
      const bootstrapPlaybook = readFile(
        result.appPath,
        "docs/ai/BOOTSTRAP_PLAYBOOK.md",
      );
      const rootReadme = readFile(result.appPath, "README.md");
      const bootstrapSkill = readFile(
        result.appPath,
        ".claude/skills/bootstrap-saas/SKILL.md",
      );

      expect(claudeInstructions).toContain("After `pnpm bootstrap:local`");
      expect(claudeInstructions).toContain("/office-hours");
      expect(claudeInstructions).toContain("/autoplan");
      expect(claudeInstructions).toContain("/design-consultation");
      expect(claudeInstructions).toContain("bootstrap-saas");
      expect(bootstrapPlaybook).toContain("Post-setup SaaS bootstrap");
      expect(bootstrapPlaybook).toContain("/office-hours");
      expect(bootstrapPlaybook).toContain("/autoplan");
      expect(bootstrapPlaybook).toContain("/design-consultation");
      expect(bootstrapPlaybook).toContain("/bootstrap-expo-app");
      expect(bootstrapPlaybook).toContain("/test-mobile-with-maestro");
      expect(bootstrapPlaybook).toContain("## Claude-only");
      expect(bootstrapPlaybook).toContain("## Codex");
      expect(bootstrapPlaybook).toContain("## OpenCode");
      expect(bootstrapPlaybook).toContain("Claude-only");
      expect(bootstrapPlaybook).not.toContain("## Selected SaaS layers");
      expect(bootstrapPlaybook).not.toContain("/launch-landing-page");
      expect(bootstrapPlaybook).not.toContain("/setup-stripe-billing");
      expect(rootReadme).toContain("Post-setup SaaS bootstrap");
      expect(rootReadme).toContain("docs/ai/BOOTSTRAP_PLAYBOOK.md");
      expect(rootReadme).not.toContain(
        "/Volumes/dev/create-gmacko-app/docs/ai/BOOTSTRAP_PLAYBOOK.md",
      );
      expect(bootstrapSkill).toContain("/office-hours");
      expect(bootstrapSkill).toContain("/autoplan");
      expect(bootstrapSkill).toContain("/design-consultation");
    }, 120000);

    it("should scaffold feature-aware SaaS bootstrap recommendations when SaaS layers are selected", async () => {
      const appName = generateAppName("saas-bootstrap-aware");
      const result = await runCli({
        appName,
        flags: [
          "--yes",
          "--no-install",
          "--no-git",
          "--saas-bootstrap",
          "--saas-billing",
          "--saas-support",
          "--saas-operator-apis",
        ],
        cwd: tempDir,
      });

      appsToClean.push(result.appPath);

      expect(
        result.exitCode,
        `${result.stderr}\n${result.stdout}`.slice(-2000),
      ).toBe(0);

      const bootstrapPlaybook = readFile(
        result.appPath,
        "docs/ai/BOOTSTRAP_PLAYBOOK.md",
      );
      const rootReadme = readFile(result.appPath, "README.md");

      expect(bootstrapPlaybook).toContain("## Claude-only");
      expect(bootstrapPlaybook).toContain("## Codex");
      expect(bootstrapPlaybook).toContain("## OpenCode");
      expect(bootstrapPlaybook).toContain("## Selected SaaS layers");
      expect(bootstrapPlaybook).toContain("Billing");
      expect(bootstrapPlaybook).toContain("Support");
      expect(bootstrapPlaybook).toContain("Operator APIs");
      expect(bootstrapPlaybook).toContain("/setup-stripe-billing");
      expect(bootstrapPlaybook).toContain("/launch-landing-page");
      expect(bootstrapPlaybook).toContain("pnpm api:ops -- --help");
      expect(bootstrapPlaybook).toContain("pnpm mcp:app");
      expect(bootstrapPlaybook).toContain(
        "packages/domain/src/settings/api.ts",
      );
      expect(bootstrapPlaybook).toContain("Claude-only");
      const selectedLayersStart = bootstrapPlaybook.indexOf(
        "## Selected SaaS layers",
      );
      const selectedLayersEnd = bootstrapPlaybook.indexOf(
        "- Use [docs/ai/BOOTSTRAP_PLAYBOOK.md](docs/ai/BOOTSTRAP_PLAYBOOK.md) for the full handoff.",
      );
      const selectedLayersSection =
        selectedLayersStart !== -1 && selectedLayersEnd !== -1
          ? bootstrapPlaybook.slice(selectedLayersStart, selectedLayersEnd)
          : "";
      expect(selectedLayersSection).not.toContain("/setup-stripe-billing");
      expect(selectedLayersSection).not.toContain("/launch-landing-page");
      expect(selectedLayersSection).not.toContain("Claude-only:");
      expect(rootReadme).toContain("Selected SaaS layers");
      expect(rootReadme).toContain("billing");
      expect(rootReadme).toContain("support");
      expect(rootReadme).toContain("operator APIs");
    }, 120000);

    it("should scaffold modular SaaS wizard options when requested", async () => {
      const appName = generateAppName("saas-wizard");
      const result = await runCli({
        appName,
        flags: [
          "--yes",
          "--no-install",
          "--no-git",
          "--saas-collaboration",
          "--saas-billing",
          "--saas-metering",
          "--saas-support",
          "--saas-launch",
          "--saas-referrals",
          "--saas-operator-apis",
        ],
        cwd: tempDir,
      });

      appsToClean.push(result.appPath);

      expect(
        result.exitCode,
        `${result.stderr}\n${result.stdout}`.slice(-2000),
      ).toBe(0);
      expect(
        fileExists(result.appPath, "packages/operator-core/package.json"),
      ).toBe(true);
      expect(fileExists(result.appPath, "packages/api-cli/package.json")).toBe(
        true,
      );
      expect(
        fileExists(result.appPath, "packages/mcp-server/package.json"),
      ).toBe(true);
      expect(
        fileExists(result.appPath, "packages/mcp-server/src/core.ts"),
      ).toBe(true);

      const rootReadme = readFile(result.appPath, "README.md");
      const integrationsConfig = readFile(
        result.appPath,
        "packages/config/src/integrations.ts",
      );
      expect(rootReadme).toContain("Scaffold profile");
      expect(rootReadme).toContain("SaaS layers");
      expect(rootReadme).toContain("collaboration");
      expect(rootReadme).toContain("billing");
      expect(rootReadme).toContain("metering");
      expect(rootReadme).toContain("support");
      expect(rootReadme).toContain("launch");
      expect(rootReadme).toContain("referrals");
      expect(rootReadme).toContain("operator APIs");
      expect(integrationsConfig).toContain("export const saasFeatures = {");
      expect(integrationsConfig).toContain("collaboration: true");
      expect(integrationsConfig).toContain("billing: true");
      expect(integrationsConfig).toContain("metering: true");
      expect(integrationsConfig).toContain("support: true");
      expect(integrationsConfig).toContain("launch: true");
      expect(integrationsConfig).toContain("referrals: true");
      expect(integrationsConfig).toContain("operatorApis: true");
    }, 120000);

    it("should scaffold launch-control routes, public-shell copy and the admin contract", async () => {
      const appName = generateAppName("launch-shell");
      const result = await runCli({
        appName,
        flags: ["--yes", "--no-install", "--no-git", "--saas-launch"],
        cwd: tempDir,
      });

      appsToClean.push(result.appPath);

      expect(
        result.exitCode,
        `${result.stderr}\n${result.stdout}`.slice(-2000),
      ).toBe(0);
      for (const route of [
        "pricing",
        "faq",
        "changelog",
        "contact",
        "privacy",
        "terms",
      ]) {
        expect(
          fileExists(result.appPath, `apps/web/src/routes/${route}.tsx`),
        ).toBe(true);
      }

      const publicHome = readFile(
        result.appPath,
        "apps/web/src/routes/index.tsx",
      );
      const adminModels = readFile(
        result.appPath,
        "packages/domain/src/admin/models.ts",
      );
      const adminApi = readFile(
        result.appPath,
        "packages/domain/src/admin/api.ts",
      );

      expect(publicHome).toContain("LaunchBanner");
      expect(publicHome).toContain("Request access");
      expect(publicHome).toContain("waitlist");
      expect(publicHome).toContain("See pricing");
      expect(publicHome).toContain("/contact");
      expect(adminModels).toContain("maintenanceMode");
      expect(adminModels).toContain("signupEnabled");
      expect(adminModels).toContain("allowedEmailDomains");
      expect(adminApi).toContain("waitlist");
      expect(adminApi).toContain("AdminOnly");
    }, 120000);

    it("should scaffold the operator CLI and MCP lane over the HTTP API when requested", async () => {
      const appName = generateAppName("operator-lane");
      const result = await runCli({
        appName,
        flags: ["--yes", "--no-install", "--no-git", "--operator-lane"],
        cwd: tempDir,
      });

      appsToClean.push(result.appPath);

      expect(
        result.exitCode,
        `${result.stderr}\n${result.stdout}`.slice(-2000),
      ).toBe(0);
      expect(
        fileExists(result.appPath, "packages/operator-core/package.json"),
      ).toBe(true);
      expect(fileExists(result.appPath, "packages/api-cli/package.json")).toBe(
        true,
      );
      expect(fileExists(result.appPath, "packages/api-cli/src/index.ts")).toBe(
        true,
      );
      expect(
        fileExists(result.appPath, "packages/mcp-server/package.json"),
      ).toBe(true);

      const rootPackage = readJson<{
        scripts?: Record<string, string>;
      }>(result.appPath, "package.json");
      const mcpConfig = readJson<{
        mcpServers?: Record<
          string,
          { command?: string; args?: string[]; env?: Record<string, string> }
        >;
      }>(result.appPath, ".mcp.json");
      const operatorCorePackage = readJson<{
        name?: string;
        dependencies?: Record<string, string>;
      }>(result.appPath, "packages/operator-core/package.json");
      const integrationsConfig = readFile(
        result.appPath,
        "packages/config/src/integrations.ts",
      );
      const apiCliPackage = readJson<{
        name?: string;
        bin?: Record<string, string>;
      }>(result.appPath, "packages/api-cli/package.json");
      const apiCliSource = readFile(
        result.appPath,
        "packages/api-cli/src/index.ts",
      );
      const mcpServerSource = readFile(
        result.appPath,
        "packages/mcp-server/src/index.ts",
      );
      const mcpServerCoreSource = readFile(
        result.appPath,
        "packages/mcp-server/src/core.ts",
      );
      const rootReadme = readFile(result.appPath, "README.md");

      expect(rootPackage.scripts?.["api:ops"]).toContain("@gmacko/api-cli");
      expect(rootPackage.scripts?.["mcp:app"]).toContain("@gmacko/mcp-server");
      expect(rootPackage.scripts?.["trpc:ops"]).toBeUndefined();
      expect(operatorCorePackage.name).toBe("@gmacko/operator-core");
      expect(
        operatorCorePackage.dependencies?.["@gmacko/api-client"],
      ).toBeDefined();
      expect(apiCliPackage.name).toBe("@gmacko/api-cli");
      expect(Object.keys(apiCliPackage.bin ?? {})).toContain("gmacko-ops");
      expect(apiCliSource).toContain("@gmacko/operator-core");
      expect(apiCliSource).toContain("HTTP API");
      expect(mcpServerCoreSource).toContain("@gmacko/operator-core");
      expect(mcpServerSource).toContain('name: "gmacko-app"');
      expect(mcpServerSource).not.toContain(
        "Error: GMACKO_API_KEY environment variable is required",
      );
      expect(mcpConfig.mcpServers?.["gmacko-app"]?.command).toBe("pnpm");
      expect(mcpConfig.mcpServers?.["gmacko-app"]?.args).toContain(
        "@gmacko/mcp-server",
      );
      expect(mcpConfig.mcpServers?.["gmacko-app"]?.env).toMatchObject({
        GMACKO_API_URL: "http://localhost:3001",
        GMACKO_API_KEY: "change-me",
      });
      expect(mcpConfig.mcpServers?.["next-devtools"]).toBeUndefined();
      expect(rootReadme).toContain("CLI + MCP wrappers over the same HTTP API");
      expect(rootReadme).toContain("pnpm api:ops -- --help");
      expect(rootReadme).toContain("pnpm api:ops -- auth_help");
      expect(rootReadme).toContain("pnpm api:ops -- get_workspace_context");
      expect(rootReadme).toContain("pnpm api:ops -- list_api_keys");
      expect(rootReadme).toContain("pnpm mcp:app");
      expect(rootReadme).toContain("`api_keys:manage`");
      expect(integrationsConfig).toContain("operatorApis: false");

      const doctorScript = readFile(result.appPath, "scripts/doctor.sh");
      expect(doctorScript).toContain("Operator API lane detected");
      expect(doctorScript).toContain("Operator API env values");
      expect(doctorScript).toContain("GMACKO_API_URL");
      expect(doctorScript).toContain("GMACKO_API_KEY");
    }, 120000);

    it("should omit the generated agent quickstart when AI workflow files are excluded", async () => {
      const appName = generateAppName("no-ai-quickstart");
      const result = await runCli({
        appName,
        flags: ["--yes", "--no-install", "--no-git", "--no-ai"],
        cwd: tempDir,
      });

      appsToClean.push(result.appPath);

      expect(
        result.exitCode,
        `${result.stderr}\n${result.stdout}`.slice(-2000),
      ).toBe(0);

      const rootReadme = readFile(result.appPath, "README.md");
      expect(rootReadme).not.toContain("## Agent quickstart");
    }, 120000);

    it("should scaffold a mobile QA checklist when Expo is included", async () => {
      const appName = generateAppName("mobile-qa");
      const result = await runCli({
        appName,
        flags: ["--yes", "--no-install", "--no-git"],
        cwd: tempDir,
      });

      appsToClean.push(result.appPath);

      expect(
        result.exitCode,
        `${result.stderr}\n${result.stdout}`.slice(-2000),
      ).toBe(0);
      expect(fileExists(result.appPath, "apps/expo/docs/mobile-qa.md")).toBe(
        true,
      );

      const expoReadme = readFile(result.appPath, "apps/expo/README.md");
      const mobileQa = readFile(result.appPath, "apps/expo/docs/mobile-qa.md");

      expect(expoReadme).toContain("mobile QA checklist");
      expect(mobileQa).toContain("dev client");
      expect(mobileQa).toContain("deep link");
      expect(mobileQa).toContain("auth callback");
      expect(mobileQa).toContain("store metadata");
      expect(mobileQa).toContain("release build");
    }, 120000);

    it("should not generate the mobile QA checklist when Expo is excluded", async () => {
      const appName = generateAppName("no-mobile-qa");
      const result = await runCli({
        appName,
        flags: ["--yes", "--no-install", "--no-git", "--no-mobile"],
        cwd: tempDir,
      });

      appsToClean.push(result.appPath);

      expect(
        result.exitCode,
        `${result.stderr}\n${result.stdout}`.slice(-2000),
      ).toBe(0);
      expect(fileExists(result.appPath, "apps/expo/docs/mobile-qa.md")).toBe(
        false,
      );
    }, 120000);

    it("should avoid legacy eslint suppression comments in scaffold source files", async () => {
      const appName = generateAppName("no-eslint-suppressions");
      const result = await runCli({
        appName,
        flags: ["--yes", "--no-install", "--no-git"],
        cwd: tempDir,
      });

      appsToClean.push(result.appPath);

      expect(
        result.exitCode,
        `${result.stderr}\n${result.stdout}`.slice(-2000),
      ).toBe(0);

      const sourceFiles = [
        "apps/web/src/lib/api.ts",
        "apps/web/src/server/runtime.ts",
        "packages/api-client/src/client.ts",
        "packages/ui/src/theme.tsx",
      ].map((file) => readFile(result.appPath, file));

      for (const source of sourceFiles) {
        expect(source).not.toContain("eslint-disable");
      }
    }, 120000);

    it("should keep active guidance free of legacy platform names", () => {
      const activeDocs = [
        "../../../../deploy/README.md",
        "../../../../packages/create-gmacko-app/README.md",
        "../../../../docs/ai/IMPLEMENTATION_PLAN.md",
        "../../../../docs/ai/DEVELOPER_EXPERIENCE.md",
        "../../../../docs/ai/SCAFFOLD_SPEC.md",
      ].map((relativePath) =>
        fs.readFileSync(new URL(relativePath, import.meta.url), "utf8"),
      );

      for (const doc of activeDocs) {
        expect(doc).not.toContain("Neon");
        expect(doc).not.toContain("Vercel");
        expect(doc).not.toContain("vinext");
        expect(doc).not.toContain("apps/nextjs");
        expect(doc).not.toContain("trpc:ops");
      }
    });

    it("should provide a substantive current-era implementation plan", () => {
      const plan = fs.readFileSync(
        new URL("../../../../docs/ai/IMPLEMENTATION_PLAN.md", import.meta.url),
        "utf8",
      );

      expect(plan).toContain("**Goal:**");
      expect(plan).toContain("**Architecture:**");
      expect(plan).toContain("**Tech Stack:**");
      expect(plan).toContain("ForgeGraph");
      expect(plan).toContain("D1");
      expect(plan).not.toContain("Postgres");
    });

    it("should keep the workers support matrix explicit about maturity by integration", () => {
      const developerExperience = fs.readFileSync(
        new URL("../../../../docs/ai/DEVELOPER_EXPERIENCE.md", import.meta.url),
        "utf8",
      );

      expect(developerExperience).toContain("Workers Integration Matrix");
      expect(developerExperience).toContain("Sentry");
      expect(developerExperience).toContain("Dataflare");
      expect(developerExperience).toContain("Stripe");
      expect(developerExperience).toContain("stable");
      expect(developerExperience).toContain("experimental");
      expect(developerExperience).toContain("unsupported");
    });

    it("should scaffold a modern tooling baseline", async () => {
      const appName = generateAppName("modern-tooling");
      const result = await runCli({
        appName,
        flags: ["--yes", "--no-install", "--no-git"],
        cwd: tempDir,
      });

      appsToClean.push(result.appPath);

      expect(
        result.exitCode,
        `${result.stderr}\n${result.stdout}`.slice(-2000),
      ).toBe(0);
      expect(fileExists(result.appPath, "biome.json")).toBe(true);
      expect(fileExists(result.appPath, "oxlint.config.ts")).toBe(true);
      // The oxlint config registers the vendored anti-slop plugin by relative
      // path. If the plugin directory does not survive the copy, oxlint drops
      // the rules silently, so assert on the entry points the config names.
      expect(
        fileExists(result.appPath, "tools/oxlint/anti-slop/index.ts"),
      ).toBe(true);
      expect(
        fileExists(result.appPath, "tools/oxlint/anti-slop/effect/index.ts"),
      ).toBe(true);
      expect(
        fileExists(result.appPath, "tools/oxlint/anti-slop/README.md"),
      ).toBe(true);
      expect(fileExists(result.appPath, "lefthook.yml")).toBe(true);
      expect(fileExists(result.appPath, "commitlint.config.mjs")).toBe(true);
      expect(fileExists(result.appPath, "knip.json")).toBe(true);
      expect(fileExists(result.appPath, "scripts/doctor.sh")).toBe(true);
      expect(fileExists(result.appPath, "scripts/bootstrap-local.sh")).toBe(
        true,
      );
      expect(fileExists(result.appPath, "scripts/deploy-stage.mjs")).toBe(true);
      expect(
        fileExists(result.appPath, "scripts/check-app-standards.mjs"),
      ).toBe(true);

      const pkg = readJson<{
        scripts?: Record<string, string>;
        devDependencies?: Record<string, string>;
      }>(result.appPath, "package.json");
      const setupScript = readFile(result.appPath, "scripts/setup.sh");
      const doctorScript = readFile(result.appPath, "scripts/doctor.sh");
      const bootstrapScript = readFile(
        result.appPath,
        "scripts/bootstrap-local.sh",
      );
      const envExample = readFile(result.appPath, ".env.example");
      const rootReadme = readFile(result.appPath, "README.md");

      expect(pkg.devDependencies?.["@biomejs/biome"]).toBeDefined();
      expect(pkg.devDependencies?.oxlint).toBeDefined();
      expect(pkg.devDependencies?.lefthook).toBeDefined();
      expect(pkg.devDependencies?.["@commitlint/cli"]).toBeDefined();
      expect(
        pkg.devDependencies?.["@commitlint/config-conventional"],
      ).toBeDefined();
      expect(pkg.devDependencies?.["@forgegraph/cli"]).toBe("0.3.1");
      expect(pkg.devDependencies?.["@gmacko/emulate"]).toBeDefined();
      expect(pkg.devDependencies?.knip).toBeDefined();
      expect(pkg.scripts?.["lint:ox"]).toBeDefined();
      expect(pkg.scripts?.["format:check"]).toBeDefined();
      expect(pkg.scripts?.["format:fix"]).toBeDefined();
      expect(pkg.scripts?.doctor).toBe("./scripts/doctor.sh");
      expect(pkg.scripts?.["bootstrap:local"]).toBe(
        "./scripts/bootstrap-local.sh",
      );
      expect(pkg.scripts?.["check:fast"]).toBe(
        "pnpm lint && pnpm typecheck && pnpm check:standards",
      );
      expect(pkg.scripts?.check).toBe(
        "pnpm check:fast && pnpm test && pnpm build",
      );
      expect(pkg.scripts?.["check:standards"]).toBe(
        "node scripts/check-app-standards.mjs",
      );
      expect(pkg.scripts?.["test:workers"]).toBe("turbo run test:workers");
      // The scaffolder and @gmacko/foundry are template-repo tooling: a
      // generated app carries neither, nor anything that points at them.
      expect(pkg.scripts?.["e2e:cli:full"]).toBeUndefined();
      expect(pkg.scripts?.["release:cli:dry-run"]).toBeUndefined();
      expect(pkg.scripts?.["check:release"]).toBeUndefined();
      expect(fileExists(result.appPath, "packages/foundry")).toBe(false);
      expect(fileExists(result.appPath, "packages/create-gmacko-app")).toBe(
        false,
      );
      expect(fileExists(result.appPath, ".forgejo/workflows/cli-e2e.yml")).toBe(
        false,
      );
      expect(
        readFile(result.appPath, ".forgejo/workflows/release.yml"),
      ).not.toContain("packages/create-gmacko-app");
      for (const changeset of fs.readdirSync(
        path.join(result.appPath, ".changeset"),
      )) {
        expect(readFile(result.appPath, `.changeset/${changeset}`)).not.toMatch(
          /^"create-gmacko-app":/m,
        );
      }
      expect(pkg.scripts?.dev).toContain("dev:emulate");
      expect(pkg.scripts?.dev).toContain("dev:web");
      expect(pkg.scripts?.["dev:web"]).toBe("pnpm -F @gmacko/web dev:portless");
      expect(pkg.scripts?.["db:generate"]).toBe("pnpm -F @gmacko/db generate");
      expect(pkg.scripts?.["db:migrate:local"]).toBe(
        "pnpm -F @gmacko/db migrate:local",
      );
      expect(pkg.scripts?.["db:migrate:remote"]).toBe(
        "pnpm -F @gmacko/db migrate:remote",
      );
      expect(pkg.scripts?.["db:seed"]).toBe("pnpm -F @gmacko/db seed:local");
      expect(pkg.scripts?.["deploy:staging"]).toBe(
        "node scripts/deploy-stage.mjs --stage staging",
      );
      expect(pkg.scripts?.["deploy:production"]).toBe(
        "node scripts/deploy-stage.mjs --stage production",
      );
      expect(pkg.scripts?.["secrets:push"]).toBe(
        "node scripts/secrets-push.mjs",
      );
      // ForgeGraph is opt-in (--forgegraph); see the ForgeGraph tests.
      expect(pkg.scripts?.["forge:doctor"]).toBeUndefined();
      expect(pkg.scripts?.knip).toBeDefined();
      expect(pkg.scripts?.prepare).toBe(
        "git rev-parse --git-dir >/dev/null 2>&1 && lefthook install || true",
      );
      expect(setupScript).toContain('REQUIRED_NODE_VERSION="24"');
      expect(setupScript).toContain("pnpm bootstrap:local");
      expect(setupScript).toContain("@forgegraph/cli");
      expect(setupScript).toContain("pnpm forge:doctor");
      expect(bootstrapScript).toContain("pnpm run doctor");
      expect(bootstrapScript).toContain("pnpm auth:generate");
      expect(bootstrapScript).toContain("pnpm db:generate");
      expect(bootstrapScript).toContain("pnpm db:migrate:local");
      expect(bootstrapScript).toContain(
        'if [ -f apps/web/wrangler.jsonc ]; then\n  echo "Applying D1 migrations to the local database..."\n  pnpm db:migrate:local\n  pnpm db:seed',
      );
      expect(bootstrapScript).toContain("Skipping D1 migrate/seed");
      expect(bootstrapScript).not.toContain("db:legacy:push");
      expect(bootstrapScript).not.toContain("docker");
      expect(bootstrapScript).toContain("pnpm check:fast");
      expect(bootstrapScript).toContain("pnpm dev:emulate");
      expect(bootstrapScript).toContain(
        "ForgeGraph placeholders are still present in .forgegraph.yaml",
      );
      expect(bootstrapScript).toContain("pnpm forge:apply");
      expect(doctorScript).toContain(
        "Checking local development prerequisites",
      );
      expect(doctorScript).toContain("ForgeGraph CLI");
      expect(doctorScript).toContain("@forgegraph/cli");
      expect(doctorScript).toContain("Core app env values");
      expect(doctorScript).toContain("ForgeGraph deploy values");
      expect(doctorScript).toContain("Feature flags");
      expect(doctorScript).toContain("Background jobs");
      expect(doctorScript).toContain("Rate limits");
      expect(doctorScript).toContain("Compliance export hooks");
      expect(doctorScript).toContain(
        ".forgegraph.yaml still has placeholder ForgeGraph values; update server, domains, and stage node IDs before deploying",
      );
      expect(doctorScript).toContain("Cloudflare Workers lane detected");
      expect(doctorScript).toContain("Wrangler CLI available");
      expect(doctorScript).toContain("Cloudflare Workers env values");
      expect(doctorScript).toContain(".dev.vars");
      expect(doctorScript).not.toContain("Docker");
      expect(doctorScript).not.toContain("DATABASE_URL");
      expect(envExample).toContain("# WEB APP (apps/web)");
      expect(envExample).toContain("# MOBILE APP ENV");
      expect(envExample).toContain("# CLOUDFLARE (deploys");
      expect(envExample).toContain('STAGE="development"');
      expect(envExample).toContain("pnpm secrets:push --stage");
      expect(envExample).not.toContain("# LEGACY");
      expect(envExample).not.toContain("postgresql://");
      expect(rootReadme).toContain("@forgegraph/cli");
      expect(
        fs.statSync(path.join(result.appPath, "scripts/setup.sh")).mode & 0o111,
      ).toBeTruthy();
      expect(
        fs.statSync(path.join(result.appPath, "scripts/doctor.sh")).mode &
          0o111,
      ).toBeTruthy();
      expect(
        fs.statSync(path.join(result.appPath, "scripts/bootstrap-local.sh"))
          .mode & 0o111,
      ).toBeTruthy();
    }, 120000);

    it("should scaffold Resend-aware doctor checks when email integration is enabled", async () => {
      const appName = generateAppName("resend-doctor");
      const result = await runCli({
        appName,
        flags: [
          "--yes",
          "--no-install",
          "--no-git",
          "--integrations",
          "email",
          "--email-provider",
          "resend",
        ],
        cwd: tempDir,
      });

      appsToClean.push(result.appPath);

      expect(
        result.exitCode,
        `${result.stderr}\n${result.stdout}`.slice(-2000),
      ).toBe(0);

      const doctorScript = readFile(result.appPath, "scripts/doctor.sh");
      const integrationsConfig = readFile(
        result.appPath,
        "packages/config/src/integrations.ts",
      );

      expect(integrationsConfig).toContain('provider: "resend"');
      expect(doctorScript).toContain("Resend email env values");
      expect(doctorScript).toContain("RESEND_API_KEY");
    }, 120000);

    it("should warn that realtime is Node-only when it is enabled", async () => {
      const appName = generateAppName("realtime-warning");
      const result = await runCli({
        appName,
        flags: [
          "--yes",
          "--no-install",
          "--no-git",
          "--integrations",
          "realtime",
        ],
        cwd: tempDir,
      });

      appsToClean.push(result.appPath);

      expect(
        result.exitCode,
        `${result.stderr}\n${result.stdout}`.slice(-2000),
      ).toBe(0);
      expect(fileExists(result.appPath, "packages/realtime/package.json")).toBe(
        true,
      );
      expect(result.stdout).toContain("Node-only");

      const integrationsConfig = readFile(
        result.appPath,
        "packages/config/src/integrations.ts",
      );
      expect(integrationsConfig).toContain('provider: "redis"');
      expect(integrationsConfig).toContain("Node-only");

      const rootReadme = readFile(result.appPath, "README.md");
      expect(rootReadme).toContain("Node services only");
    }, 120000);

    it("should initialize a jj repo by default", async () => {
      const appName = generateAppName("jj-repo");
      const result = await runCli({
        appName,
        flags: ["--yes", "--no-install"],
        cwd: tempDir,
      });

      appsToClean.push(result.appPath);

      expect(
        result.exitCode,
        `${result.stderr}\n${result.stdout}`.slice(-2000),
      ).toBe(0);
      expect(fileExists(result.appPath, ".git")).toBe(true);
      // jj creates a colocated repo (.jj + .git) when installed; otherwise the
      // scaffolder falls back to a plain git repo. Don't require jj on the runner
      // (CI ubuntu images don't ship it).
      if (isCommandAvailable("jj")) {
        expect(fileExists(result.appPath, ".jj")).toBe(true);
      } else {
        expect(fileExists(result.appPath, ".jj")).toBe(false);
      }
    }, 120000);

    it("should scaffold without the legacy eslint and prettier stack", async () => {
      const appName = generateAppName("no-legacy-lint-stack");
      const result = await runCli({
        appName,
        flags: ["--yes", "--no-install", "--no-git"],
        cwd: tempDir,
      });

      appsToClean.push(result.appPath);

      expect(
        result.exitCode,
        `${result.stderr}\n${result.stdout}`.slice(-2000),
      ).toBe(0);
      expect(fileExists(result.appPath, "tooling/eslint")).toBe(false);
      expect(fileExists(result.appPath, "tooling/prettier")).toBe(false);
      expect(fileExists(result.appPath, "apps/web/eslint.config.ts")).toBe(
        false,
      );
      expect(fileExists(result.appPath, "packages/db/eslint.config.ts")).toBe(
        false,
      );

      const rootPkg = readJson<{
        scripts?: Record<string, string>;
        devDependencies?: Record<string, string>;
      }>(result.appPath, "package.json");
      const webPkg = readJson<{
        scripts?: Record<string, string>;
        devDependencies?: Record<string, string>;
      }>(result.appPath, "apps/web/package.json");

      expect(rootPkg.devDependencies?.prettier).toBeFalsy();
      expect(rootPkg.devDependencies?.["@gmacko/prettier-config"]).toBeFalsy();
      expect(rootPkg.scripts?.format).not.toContain("prettier");
      expect(rootPkg.scripts?.lint).not.toContain("eslint");

      expect(webPkg.devDependencies?.eslint).toBeFalsy();
      expect(webPkg.devDependencies?.prettier).toBeFalsy();
      expect(webPkg.devDependencies?.["@gmacko/eslint-config"]).toBeFalsy();
      expect(webPkg.devDependencies?.["@gmacko/prettier-config"]).toBeFalsy();
      expect(webPkg.scripts?.format).toContain("biome");
      expect(webPkg.scripts?.lint).toContain("oxlint");
    }, 120000);
  });

  it("strips only the CLI steps from a generated app's release workflow", () => {
    const releaseWorkflow = fs.readFileSync(
      path.resolve(process.cwd(), "../../.forgejo/workflows/release.yml"),
      "utf8",
    );
    const pruned = removeWorkflowSteps(
      releaseWorkflow,
      SCAFFOLDER_RELEASE_STEPS,
    );
    const checkout = pruned
      .split(/^ *- name: /m)
      .find((step) => step.startsWith("Checkout\n"));

    expect(checkout).toContain("token: ${{ secrets.GIT_API_TOKEN }}");

    expect(pruned).not.toContain("packages/create-gmacko-app");
    expect(pruned).not.toContain("release:cli:dry-run");
    expect(pruned).toMatch(FLEET_SETUP_ACTION);
    expect(pruned).toContain(
      "registry-url: ${{ vars.NPM_REGISTRY_URL || 'https://registry.npmjs.org' }}",
    );
    expect(pruned).toContain("pnpm-install-args: --frozen-lockfile");
    expect(pruned).toContain(
      "- name: Create Forgejo release PR or publish packages",
    );
    expect(pruned).toContain("NPM_TOKEN: ${{ secrets.NPM_TOKEN }}");
    expect(pruned).toContain("NODE_AUTH_TOKEN: ${{ secrets.NPM_TOKEN }}");
    expect(pruned).not.toContain("template-tag.mjs");
    expect(pruned).not.toContain("steps.cli-version");
  });

  it("tags the template at the commit that publishes a new CLI version", () => {
    const releaseWorkflow = fs.readFileSync(
      path.resolve(process.cwd(), "../../.forgejo/workflows/release.yml"),
      "utf8",
    );
    const check = releaseWorkflow.indexOf("template-tag.mjs check");
    const publish = releaseWorkflow.indexOf("forgejo.mjs release");
    const tag = releaseWorkflow.indexOf("template-tag.mjs tag");
    expect(check).toBeGreaterThan(-1);
    expect(check).toBeLessThan(publish);
    expect(tag).toBeGreaterThan(publish);
    expect(releaseWorkflow).toContain(
      "if: steps.gate.outputs.publish == 'true' && steps.cli-version.outputs.unpublished == 'true'",
    );
    const script = fs.readFileSync(
      path.resolve(process.cwd(), "scripts/template-tag.mjs"),
      "utf8",
    );
    expect(script).toContain("const tag = `template-v${version}`;");
    expect(script).not.toMatch(/execSync\(/);
  });

  it("keeps the template release workflow scoped to the CLI package", () => {
    const releaseWorkflow = fs.readFileSync(
      path.resolve(process.cwd(), "../../.forgejo/workflows/release.yml"),
      "utf8",
    );

    expect(releaseWorkflow).toContain(
      "pnpm --dir packages/create-gmacko-app test",
    );
    expect(releaseWorkflow).toContain(
      "pnpm --dir packages/create-gmacko-app build",
    );
    expect(releaseWorkflow).toContain("pnpm release:cli:dry-run");
    expect(releaseWorkflow).not.toContain("pnpm check:release");
    expect(releaseWorkflow).not.toContain(
      "pnpm --filter create-gmacko-app test",
    );
  });

  it("runs Maestro on the iOS simulator where the app was installed", () => {
    const workflow = fs.readFileSync(
      path.resolve(process.cwd(), "../../.forgejo/workflows/e2e.yml"),
      "utf8",
    );

    expect(workflow).toContain('simctl install "$SIMULATOR_ID"');
    expect(workflow).toContain('maestro --device "$SIMULATOR_ID" test');
  });

  it("keeps the CLI E2E workflow aligned with the current template baseline", () => {
    const e2eWorkflow = fs.readFileSync(
      path.resolve(process.cwd(), "../../.forgejo/workflows/cli-e2e.yml"),
      "utf8",
    );

    // The pinned fleet setup reads .nvmrc for each job's toolchain.
    expect(e2eWorkflow).toMatch(FLEET_SETUP_ACTION);
    expect(e2eWorkflow).not.toContain("node-version: 22");
    expect(e2eWorkflow).not.toContain("2>&1 || true");
    expect(e2eWorkflow).toContain("pnpm run doctor");
    expect(e2eWorkflow).toContain("pnpm check:fast");
    expect(e2eWorkflow).toContain(
      "pnpm --dir packages/create-gmacko-app build",
    );
    // The mock .env mirrors .env.example: Worker bindings, no DATABASE_URL.
    expect(e2eWorkflow).toContain('STAGE="development"');
    expect(e2eWorkflow).toContain('AUTH_GITHUB_ID="test-github-client-id"');
    expect(e2eWorkflow).toContain(
      'AUTH_GITHUB_SECRET="test-github-client-secret"',
    );
    expect(e2eWorkflow).toContain(
      'CLOUDFLARE_ACCOUNT_ID="test-cloudflare-account"',
    );
    expect(e2eWorkflow).toContain(
      'CLOUDFLARE_API_TOKEN="test-cloudflare-token"',
    );
    expect(e2eWorkflow).not.toMatch(/posthog/i);
    expect(e2eWorkflow).not.toContain("DATABASE_URL");
    expect(e2eWorkflow).not.toContain("NEXT_PUBLIC_");
    // The matrix: default, operators, minimal (web only), custom scope, full, mobile only.
    expect(e2eWorkflow).toContain("pnpm --filter @gmacko/web build");
    expect(e2eWorkflow).toContain("pnpm --filter @mycompany/web build");
    expect(e2eWorkflow).toContain("pnpm --filter @gmacko/expo typecheck");
    expect(e2eWorkflow).toContain(
      "pnpm --filter @gmacko/expo exec expo start --dev-client --help",
    );
    expect(e2eWorkflow).toContain(
      "pnpm --filter @gmacko/expo exec expo config --json",
    );
    expect(e2eWorkflow).toContain("--operator-lane");
    expect(e2eWorkflow).toContain("pnpm api:ops -- --help");
    expect(e2eWorkflow).toContain("Operator API env values");
    expect(e2eWorkflow).toContain('GMACKO_API_URL="http://localhost:3001"');
    expect(e2eWorkflow).toContain('GMACKO_API_KEY="test-gmacko-api-key"');
    expect(e2eWorkflow).toContain("pnpm exec forge version");
    expect(e2eWorkflow).toContain("forge stage list");
    expect(e2eWorkflow).toContain("forge deploy create staging --wait");
    expect(e2eWorkflow).toContain("pnpm auth:generate");
    expect(e2eWorkflow).toContain("pnpm db:generate");
    expect(e2eWorkflow).toContain("pnpm db:migrate:local");
    expect(e2eWorkflow).toContain("pnpm db:seed");
    expect(e2eWorkflow).toContain("pnpm test:workers");
    expect(e2eWorkflow).toContain("Cloudflare Workers lane detected");
    expect(e2eWorkflow).toContain("Cloudflare Workers env values");
    expect(e2eWorkflow).toContain("--no-web");
    expect(e2eWorkflow).toContain("test ! -d apps/web");
    expect(e2eWorkflow).toContain("fake-wrangler");
    expect(e2eWorkflow).toContain('RUN_E2E: "true"');
    expect(e2eWorkflow).toContain(
      "pnpm --dir packages/create-gmacko-app exec vitest run src/__tests__/e2e.test.ts",
    );
    expect(e2eWorkflow).not.toContain("nextjs");
    expect(e2eWorkflow).not.toContain("vinext");
    expect(e2eWorkflow).not.toContain("trpc");
    expect(e2eWorkflow).not.toContain("legacy-");
  });

  /**
   * `tooling/typescript/*.json` and `knip.json` are JSONC: TypeScript has
   * always allowed comments in a tsconfig, knip's schema tolerates them, and
   * biome parses both through the override in biome.json. The assertions below
   * are that the file still parses once the comments are gone, which is what
   * the tools do. (The oxlint config is TypeScript now, so it is imported
   * rather than parsed — see scripts/__tests__/check-app-standards.test.ts.)
   */
  const stripJsoncComments = (source: string): string =>
    source
      .split("\n")
      .filter((line) => !line.trim().startsWith("//"))
      .join("\n");

  it("keeps repo formatting focused on first-party files", () => {
    // SAFETY: every field of BiomeConfigView is optional, so this names the
    // subset of biome.json the assertions below read without claiming any of
    // it is present; each assertion fails if the real config drops the field.
    const biomeConfig = JSON.parse(
      fs.readFileSync(path.resolve(process.cwd(), "../../biome.json"), "utf8"),
    ) as BiomeConfigView;
    const compiledTsconfig = fs.readFileSync(
      path.resolve(
        process.cwd(),
        "../../tooling/typescript/compiled-package.json",
      ),
      "utf8",
    );
    const baseTsconfig = fs.readFileSync(
      path.resolve(process.cwd(), "../../tooling/typescript/base.json"),
      "utf8",
    );

    expect(biomeConfig.files?.includes).toContain("!**/.claude");
    expect(biomeConfig.css?.parser?.tailwindDirectives).toBe(true);
    expect(() =>
      JSON.parse(stripJsoncComments(compiledTsconfig)),
    ).not.toThrow();
    expect(() => JSON.parse(stripJsoncComments(baseTsconfig))).not.toThrow();
    // The Effect language-service plugin is editor-only but must be declared
    // once, in the base config every package extends.
    expect(baseTsconfig).toContain("@effect/language-service");
  });

  it("keeps local release artifacts out of git status", () => {
    const gitignore = fs.readFileSync(
      path.resolve(process.cwd(), "../../.gitignore"),
      "utf8",
    );

    expect(gitignore).toContain(".artifacts");
  });

  it("keeps repo lint noise focused on first-party files", () => {
    const oxlintConfig = fs.readFileSync(
      path.resolve(process.cwd(), "../../oxlint.config.ts"),
      "utf8",
    );
    const indexSource = fs.readFileSync(
      path.resolve(process.cwd(), "src/index.ts"),
      "utf8",
    );
    const promptsSource = fs.readFileSync(
      path.resolve(process.cwd(), "src/prompts.ts"),
      "utf8",
    );
    const testSource = fs.readFileSync(
      path.resolve(process.cwd(), "src/__tests__/scaffold.test.ts"),
      "utf8",
    );
    const testImportBlock = testSource.split("\n").slice(0, 4).join("\n");

    expect(oxlintConfig).toContain('".claude/**"');
    // The vendored plugin is upstream source; linting it would make every
    // re-sync a fix-up commit.
    expect(oxlintConfig).toContain('"tools/oxlint/anti-slop/**"');
    expect(indexSource).not.toContain("DEFAULT_INTEGRATIONS");
    expect(indexSource).not.toContain("storageProvider?: string");
    expect(promptsSource).not.toContain("PlatformConfig");
    expect(testImportBlock).not.toContain("beforeEach");
  });

  it("keeps the scaffolder sources free of the pre-migration stack", () => {
    const sources = [
      "index.ts",
      "prompts.ts",
      "scaffold.ts",
      "types.ts",
      "provision.ts",
    ]
      .map((file) => path.resolve(process.cwd(), "src", file))
      .map((file) => fs.readFileSync(file, "utf8"));

    for (const source of sources) {
      expect(source).not.toContain("tanstackStart");
      expect(source).not.toContain("vinext");
      expect(source).not.toContain("apps/nextjs");
      expect(source).not.toContain("@gmacko/nextjs");
      expect(source).not.toContain("legacy-");
      expect(source).not.toContain("trpc");
      expect(source).not.toContain("postgres");
    }
  });

  describe("platform options", () => {
    it("should exclude the web app and its root wiring when --no-web is passed", async () => {
      const appName = generateAppName("no-web");
      const result = await runCli({
        appName,
        flags: [
          "--yes",
          "--no-install",
          "--no-git",
          "--no-web",
          "--forgegraph",
        ],
        cwd: tempDir,
      });

      appsToClean.push(result.appPath);

      expect(
        result.exitCode,
        `${result.stderr}\n${result.stdout}`.slice(-2000),
      ).toBe(0);
      expect(fileExists(result.appPath, "apps/web")).toBe(false);
      expect(fileExists(result.appPath, "apps/expo")).toBe(true);
      expect(fileExists(result.appPath, ".forgejo/workflows/preview.yml")).toBe(
        false,
      );

      const rootPkg = readJson<{ scripts?: Record<string, string> }>(
        result.appPath,
        "package.json",
      );
      const portless = readJson<PortlessManifest>(
        result.appPath,
        "portless.json",
      );
      const forgeGraphConfig = readFile(result.appPath, ".forgegraph.yaml");

      expect(rootPkg.scripts?.dev).toBe("pnpm dev:emulate");
      for (const script of [
        "dev:web",
        "dev:app",
        "e2e:web",
        "cf-typegen",
        "check:cf-types",
        "deploy:migrate",
        "deploy:staging",
        "deploy:production",
        "secrets:push",
      ]) {
        expect(rootPkg.scripts?.[script]).toBeUndefined();
      }
      expect(portless.apps?.["apps/web"]).toBeUndefined();
      expect(forgeGraphConfig).toContain(`app: ${appName}`);
      expect(forgeGraphConfig).not.toContain("stages:");
      expect(forgeGraphConfig).toContain(
        "# primary web service path: apps/expo",
      );
      expect(forgeGraphConfig).toContain("mobile-only scaffold");
      expect(result.stdout).toContain("EXPO_PUBLIC_API_URL");
    }, 120000);

    it("should exclude mobile app when --no-mobile is passed", async () => {
      const appName = generateAppName("no-mobile");
      const result = await runCli({
        appName,
        flags: ["--yes", "--no-install", "--no-git", "--no-mobile"],
        cwd: tempDir,
      });

      appsToClean.push(result.appPath);

      expect(
        result.exitCode,
        `${result.stderr}\n${result.stdout}`.slice(-2000),
      ).toBe(0);
      expect(fileExists(result.appPath, "apps/expo")).toBe(false);
      expect(
        fileExists(result.appPath, ".forgejo/workflows/mobile-production.yml"),
      ).toBe(false);
      expect(fileExists(result.appPath, "apps/web")).toBe(true);
    }, 120000);

    it("should drop the mobile pairing panel from web when --no-mobile", async () => {
      const appName = generateAppName("no-mobile-pairing");
      const result = await runCli({
        appName,
        flags: ["--yes", "--no-install", "--no-git", "--no-mobile"],
        cwd: tempDir,
      });

      appsToClean.push(result.appPath);

      expect(
        result.exitCode,
        `${result.stderr}\n${result.stdout}`.slice(-2000),
      ).toBe(0);
      // The "Pair Mobile Device" panel tells the user to open a mobile app
      // that no longer exists — it must be stripped, with its QR renderer.
      expect(
        fileExists(
          result.appPath,
          "apps/web/src/components/settings/pair-device.tsx",
        ),
      ).toBe(false);
      const settings = readFile(
        result.appPath,
        "apps/web/src/routes/settings.tsx",
      );
      expect(settings).not.toContain("PairDeviceSection");
      expect(readFile(result.appPath, "apps/web/package.json")).not.toContain(
        "react-qr-code",
      );
      // The generic /device approval page stays (usable by non-mobile clients).
      expect(fileExists(result.appPath, "apps/web/src/routes/device.tsx")).toBe(
        true,
      );
    }, 120000);

    it("should drop the mobile QR sign-in when web is absent (--no-web + mobile)", async () => {
      const appName = generateAppName("no-web-pairing");
      const result = await runCli({
        appName,
        flags: ["--yes", "--no-install", "--no-git", "--no-web"],
        cwd: tempDir,
      });

      appsToClean.push(result.appPath);

      expect(
        result.exitCode,
        `${result.stderr}\n${result.stdout}`.slice(-2000),
      ).toBe(0);
      expect(fileExists(result.appPath, "apps/expo")).toBe(true);
      // No web app to generate/approve pairing codes — the QR entry point
      // and its scanner dependency must be gone.
      expect(fileExists(result.appPath, "apps/expo/src/app/pair.tsx")).toBe(
        false,
      );
      const home = readFile(result.appPath, "apps/expo/src/app/index.tsx");
      expect(home).not.toContain('href="/pair"');
      expect(home).not.toContain("Sign in with QR Code");
      const expoPkg = readFile(result.appPath, "apps/expo/package.json");
      expect(expoPkg).not.toContain("expo-camera");
      expect(readFile(result.appPath, "apps/expo/app.config.ts")).not.toContain(
        "expo-camera",
      );
    }, 120000);

    it("should refuse to scaffold nothing when both platforms are excluded", async () => {
      const appName = generateAppName("no-platforms");
      const result = await runCli({
        appName,
        flags: ["--yes", "--no-install", "--no-git", "--no-web", "--no-mobile"],
        cwd: tempDir,
      });

      appsToClean.push(result.appPath);

      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain("Nothing to scaffold");
      expect(fileExists(result.appPath, "package.json")).toBe(false);
    }, 120000);

    it("should exclude AI when --no-ai is passed", async () => {
      const appName = generateAppName("no-ai");
      const result = await runCli({
        appName,
        flags: ["--yes", "--no-install", "--no-git", "--no-ai"],
        cwd: tempDir,
      });

      appsToClean.push(result.appPath);

      expect(
        result.exitCode,
        `${result.stderr}\n${result.stdout}`.slice(-2000),
      ).toBe(0);
      expect(fileExists(result.appPath, ".opencode")).toBe(false);
      expect(fileExists(result.appPath, "opencode.json")).toBe(false);
      expect(fileExists(result.appPath, ".claude")).toBe(false);
      expect(fileExists(result.appPath, "CLAUDE.md")).toBe(false);
      expect(fileExists(result.appPath, "docs/ai")).toBe(false);
    }, 120000);
  });

  describe("integration options", () => {
    it("should generate the analytics switches from the preset (Dataflare on, no PostHog)", async () => {
      const result = await runCli({
        appName: generateAppName("analytics-default"),
        flags: ["--yes", "--no-install", "--no-git"],
        cwd: tempDir,
      });
      appsToClean.push(result.appPath);
      expect(
        result.exitCode,
        `${result.stderr}\n${result.stdout}`.slice(-2000),
      ).toBe(0);
      const config = readFile(
        result.appPath,
        "packages/config/src/integrations.ts",
      );
      expect(config).toContain("dataflare: true,");
      expect(config).not.toMatch(/posthog/i);
      expect(config).toContain("sentry: true,");
    }, 120000);

    it("should configure integrations via --integrations flag", async () => {
      const appName = generateAppName("custom-integrations");
      const result = await runCli({
        appName,
        flags: [
          "--yes",
          "--no-install",
          "--no-git",
          "--integrations",
          "sentry,dataflare,stripe",
        ],
        cwd: tempDir,
      });

      appsToClean.push(result.appPath);

      expect(
        result.exitCode,
        `${result.stderr}\n${result.stdout}`.slice(-2000),
      ).toBe(0);

      // Check integrations.ts was updated
      const integrationsPath = path.join(
        result.appPath,
        "packages/config/src/integrations.ts",
      );
      const integrationsContent = fs.readFileSync(integrationsPath, "utf-8");

      expect(integrationsContent).toContain("sentry: true");
      expect(integrationsContent).toContain("dataflare: true");
      expect(integrationsContent).not.toMatch(/posthog/i);
      expect(integrationsContent).toContain("stripe: true");
      // The generated file is linted by the app's own `pnpm lint`, so the
      // template must not emit the shapes anti-slop rejects. The provider
      // literals used to be written as `"resend" as "resend" | ... | "none"`,
      // which is three unjustified assertions in every scaffolded app.
      expect(integrationsContent).not.toMatch(/\bas "/);
      expect(integrationsContent).toContain("const email: EmailIntegration");
      expect(integrationsContent).toContain(
        "const realtime: RealtimeIntegration",
      );
      expect(integrationsContent).toContain(
        "const storage: StorageIntegration",
      );
    }, 120000);

    it("should prune unused packages and their web wiring when --prune is passed", async () => {
      const appName = generateAppName("pruned");
      const result = await runCli({
        appName,
        flags: [
          "--yes",
          "--no-install",
          "--no-git",
          "--no-mobile",
          "--no-ai",
          "--prune",
          "--integrations",
          "", // No integrations = prune all optional packages
        ],
        cwd: tempDir,
      });

      appsToClean.push(result.appPath);

      expect(
        result.exitCode,
        `${result.stderr}\n${result.stdout}`.slice(-2000),
      ).toBe(0);

      // These packages should be removed when their integrations are disabled
      for (const pkg of [
        "analytics",
        "payments",
        "purchases",
        "notifications",
        "email",
        "realtime",
        "storage",
      ]) {
        expect(fileExists(result.appPath, `packages/${pkg}`)).toBe(false);
      }
      // ...but @gmacko/monitoring is structural for the web lane (client
      // Sentry init, root error boundary, the Worker's withSentry wrapper)
      // and is inert with the integration off, so it survives alongside
      // apps/web. It only goes when the web app does.
      expect(fileExists(result.appPath, "packages/monitoring")).toBe(true);

      const webPkg = readJson<{
        dependencies?: Record<string, string>;
        devDependencies?: Record<string, string>;
      }>(result.appPath, "apps/web/package.json");
      const webProviders = readFile(
        result.appPath,
        "apps/web/src/providers.tsx",
      );
      const stripeWebhook = readFile(
        result.appPath,
        "apps/web/src/server/stripe-webhook.ts",
      );

      expect(webPkg.dependencies?.["@gmacko/analytics"]).toBeUndefined();
      expect(webPkg.dependencies?.["@gmacko/payments"]).toBeUndefined();
      expect(webPkg.dependencies?.["@gmacko/monitoring"]).toBeDefined();
      expect(webPkg.dependencies?.["@gmacko/api"]).toBeDefined();
      expect(webProviders).not.toContain("@gmacko/analytics/web");
      // The call sites import `~/lib/analytics`, which becomes a no-op with
      // the same exports once the package is gone.
      const webAnalytics = readFile(
        result.appPath,
        "apps/web/src/lib/analytics.ts",
      );
      expect(webAnalytics).not.toContain("@gmacko/analytics");
      expect(webAnalytics).toContain("export const trackEvent");
      expect(webAnalytics).toContain("export type ServerEvent");
      if (fileExists(result.appPath, "apps/expo")) {
        const expoAnalytics = readFile(
          result.appPath,
          "apps/expo/src/lib/analytics.ts",
        );
        expect(expoAnalytics).not.toContain("@gmacko/analytics");
        expect(
          fileExists(result.appPath, "apps/expo/src/lib/analytics-core.ts"),
        ).toBe(false);
      }
      expect(stripeWebhook).not.toContain("@gmacko/payments");
      expect(stripeWebhook).toContain("webhook not configured");
      expect(
        fileExists(
          result.appPath,
          "apps/web/src/server/__tests__/stripe-webhook.test.ts",
        ),
      ).toBe(false);
      // The pruned stub still accepts `events`, because the route passes it,
      // and still exports `StripeWebhookLedger`, because src/server/runtime.ts
      // is not pruned and imports that type.
      expect(stripeWebhook).toContain("readonly events?:");
      expect(stripeWebhook).toContain("export interface StripeWebhookLedger");
      // The CloudFault scenario goes with the handler it perturbs, but the
      // lane itself stays so the app has somewhere to put its first scenario.
      for (const gone of [
        "apps/web/fault/stripe-webhook.fault.ts",
        "apps/web/fault/helpers/ledger.ts",
        "apps/web/fault/helpers/stripe.ts",
      ]) {
        expect(fileExists(result.appPath, gone), gone).toBe(false);
      }
      for (const kept of [
        "apps/web/fault/run.mjs",
        "apps/web/fault/helpers/cloudfault.ts",
        "apps/web/fault/helpers/explore.ts",
        "apps/web/fault/helpers/perturbations.ts",
        "apps/web/fault/signup-rate-limit.fault.ts",
        "apps/web/vitest.fault.config.ts",
        "docs/FAULT_TESTING.md",
        ".forgejo/workflows/fault.yml",
      ]) {
        expect(fileExists(result.appPath, kept), kept).toBe(true);
      }

      // No remaining workspace package may still declare a pruned dependency.
      for (const dir of ["apps", "packages", "tooling"]) {
        const base = path.join(result.appPath, dir);
        if (!fs.existsSync(base)) continue;
        for (const entry of fs.readdirSync(base)) {
          const pkgPath = path.join(base, entry, "package.json");
          if (!fs.existsSync(pkgPath)) continue;
          const pkg: WorkspaceManifest = fs.readJsonSync(pkgPath);
          for (const dep of [
            "@gmacko/analytics",
            "@gmacko/payments",
            "@gmacko/email",
            "@gmacko/realtime",
            "@gmacko/storage",
          ]) {
            expect(pkg.dependencies?.[dep]).toBeUndefined();
            expect(pkg.devDependencies?.[dep]).toBeUndefined();
          }
        }
      }

      // Storage is gone, but the route is not: `src/routeTree.gen.ts` names
      // it and regenerating it needs a Vite build. It keeps working because
      // `src/server/storage.ts` — the app's only `@gmacko/storage` importer —
      // is replaced by a stub of the same shape.
      expect(
        fileExists(result.appPath, "apps/web/src/routes/api.storage.$.ts"),
      ).toBe(true);
      const storageStub = readFile(
        result.appPath,
        "apps/web/src/server/storage.ts",
      );
      expect(storageStub).toContain("createStorageHandlers");
      // The docblock still names the package it tells you to restore; what
      // must be gone is the import, because the package is.
      expect(storageStub).not.toContain('from "@gmacko/storage"');
      expect(
        readFile(result.appPath, "apps/web/src/server/runtime.ts"),
      ).toContain("createStorageHandlers(undefined, storageIdentity)");

      // A binding to a bucket nothing writes to would still make the deploy
      // demand the bucket exists, and would put the generated types out of
      // step with wrangler.jsonc (the app's own `pnpm check:cf-types`).
      expect(readFile(result.appPath, "apps/web/wrangler.jsonc")).not.toContain(
        "r2_buckets",
      );
      expect(
        readFile(result.appPath, "apps/web/worker-configuration.d.ts"),
      ).not.toContain("BUCKET: R2Bucket");
      expect(
        fileExists(result.appPath, "apps/web/fault/r2-upload.fault.ts"),
      ).toBe(false);
      expect(
        readFile(result.appPath, "apps/web/vitest.fault.config.ts"),
      ).not.toContain("r2Buckets");
    }, 120000);

    it("keeps the R2 binding in all four wrangler scopes when storage is selected", async () => {
      const appName = generateAppName("with-storage");
      const result = await runCli({
        appName,
        flags: [
          "--yes",
          "--no-install",
          "--no-git",
          "--no-mobile",
          "--no-ai",
          "--prune",
          "--integrations",
          "storage",
        ],
        cwd: tempDir,
      });

      appsToClean.push(result.appPath);
      expect(
        result.exitCode,
        `${result.stderr}\n${result.stdout}`.slice(-2000),
      ).toBe(0);
      expect(fileExists(result.appPath, "packages/storage")).toBe(true);

      // Cloudflare environments do not inherit bindings, so the binding is
      // restated in each: top level, preview, staging, production.
      const wrangler = readFile(result.appPath, "apps/web/wrangler.jsonc");
      expect(wrangler.match(/"r2_buckets":/g)).toHaveLength(4);
      expect(wrangler).toContain(`"bucket_name": "${appName}-web"`);
      expect(wrangler).toContain(`"bucket_name": "${appName}-web-preview"`);
      expect(wrangler).toContain(`"bucket_name": "${appName}-web-staging"`);

      const integrationsContent = readFile(
        result.appPath,
        "packages/config/src/integrations.ts",
      );
      expect(integrationsContent).toContain(
        'export type StorageProvider = "r2" | "none"',
      );
      expect(integrationsContent).toContain('provider: "r2"');
      expect(integrationsContent).not.toContain("uploadthing");
    }, 120000);
  });

  it("scaffolds mobile-only with monitoring pruned", async () => {
    const result = await runCli({
      appName: generateAppName("mobile-pruned"),
      flags: [
        "--yes",
        "--no-install",
        "--no-git",
        "--no-web",
        "--no-ai",
        "--prune",
        "--integrations",
        "",
      ],
      cwd: tempDir,
    });
    appsToClean.push(result.appPath);
    expect(result.exitCode, `${result.stderr}\n${result.stdout}`).toBe(0);
    expect(fileExists(result.appPath, "apps/web")).toBe(false);
    expect(fileExists(result.appPath, "packages/monitoring")).toBe(false);
    const boundary = readFile(
      result.appPath,
      "apps/expo/src/components/error-boundary.tsx",
    );
    expect(boundary).not.toContain("@gmacko/monitoring");
    expect(boundary).not.toContain("captureExceptionNative");
    expect(boundary).not.toContain("capturePreflightException");
    expect(boundary).toContain("this.props.onError?.(error, errorInfo)");
  }, 120000);

  describe("package scope", () => {
    it("should replace package scope when --package-scope is passed", async () => {
      const appName = generateAppName("custom-scope");
      const result = await runCli({
        appName,
        flags: [
          "--yes",
          "--no-install",
          "--no-git",
          "--package-scope",
          "@myorg",
        ],
        cwd: tempDir,
      });

      appsToClean.push(result.appPath);

      expect(
        result.exitCode,
        `${result.stderr}\n${result.stdout}`.slice(-2000),
      ).toBe(0);

      // Check that @gmacko was replaced with @myorg
      for (const [pkgPath, expected] of [
        ["packages/api/package.json", "@myorg/api"],
        ["packages/domain/package.json", "@myorg/domain"],
        ["packages/api-client/package.json", "@myorg/api-client"],
        ["packages/db/package.json", "@myorg/db"],
        ["packages/auth/package.json", "@myorg/auth"],
        ["apps/web/package.json", "@myorg/web"],
        ["apps/expo/package.json", "@myorg/expo"],
      ] as const) {
        const pkg = readJson<{ name: string }>(result.appPath, pkgPath);
        expect(pkg.name).toBe(expected);
      }

      const webPkg = readJson<{ dependencies?: Record<string, string> }>(
        result.appPath,
        "apps/web/package.json",
      );
      expect(webPkg.dependencies?.["@myorg/api"]).toBe("workspace:*");

      // @gmacko/emulate is an external dev dependency and must keep its name.
      const rootPkg = readJson<{ devDependencies?: Record<string, string> }>(
        result.appPath,
        "package.json",
      );
      expect(rootPkg.devDependencies?.["@gmacko/emulate"]).toBeDefined();
      expect(rootPkg.devDependencies?.["@myorg/emulate"]).toBeUndefined();

      // So is @gmacko/cloudfault, and it is worse than a 404 if renamed: the
      // fault lane's import specifiers would be rewritten too, and
      // `pnpm typecheck` covers that directory now.
      const webDevPkg = readJson<{ devDependencies?: Record<string, string> }>(
        result.appPath,
        "apps/web/package.json",
      );
      expect(webDevPkg.devDependencies?.["@gmacko/cloudfault"]).toBeDefined();
      expect(webDevPkg.devDependencies?.["@myorg/cloudfault"]).toBeUndefined();
      expect(
        readFile(result.appPath, "apps/web/fault/helpers/cloudfault.ts"),
      ).toContain('from "@gmacko/cloudfault"');
      expect(
        readFile(result.appPath, "apps/web/fault/helpers/cloudfault.ts"),
      ).not.toContain("@myorg/cloudfault");
    }, 120000);
  });

  describe("fault lane", () => {
    it("ships un-gated: a declared dependency, the ordinary typecheck, and required in CI", async () => {
      const appName = generateAppName("fault-lane");
      const result = await runCli({
        appName,
        flags: ["--yes", "--no-install", "--no-git"],
        cwd: tempDir,
      });

      appsToClean.push(result.appPath);
      expect(
        result.exitCode,
        `${result.stderr}\n${result.stdout}`.slice(-2000),
      ).toBe(0);

      // The dependency is declared, so `pnpm install` is the whole setup.
      const webPkg = readJson<{
        scripts?: Record<string, string>;
        devDependencies?: Record<string, string>;
      }>(result.appPath, "apps/web/package.json");
      expect(webPkg.devDependencies?.["@gmacko/cloudfault"]).toBeDefined();
      expect(webPkg.scripts?.["test:fault"]).toBe("node ./fault/run.mjs");

      // No side tsconfig: `pnpm typecheck` covers fault/ like any other source.
      expect(fileExists(result.appPath, "apps/web/tsconfig.fault.json")).toBe(
        false,
      );
      expect(webPkg.scripts?.["typecheck:fault"]).toBeUndefined();
      const webTsconfig = readJson<{ exclude?: string[] }>(
        result.appPath,
        "apps/web/tsconfig.json",
      );
      expect(webTsconfig.exclude).not.toContain("fault");

      // knip audits the dependency instead of ignoring it.
      expect(readFile(result.appPath, "knip.json")).not.toContain(
        "@gmacko/cloudfault",
      );

      // A lane that cannot start is a red build in both workflows.
      for (const workflow of [
        ".forgejo/workflows/ci.yml",
        ".forgejo/workflows/fault.yml",
      ]) {
        expect(readFile(result.appPath, workflow), workflow).toContain(
          "CLOUDFAULT_REQUIRED: 1",
        );
      }
    }, 120000);
  });

  describe("pnpm build approvals", () => {
    it("decides every postinstall so `pnpm install` is silent", async () => {
      const appName = generateAppName("build-approvals");
      const result = await runCli({
        appName,
        flags: ["--yes", "--no-install", "--no-git"],
        cwd: tempDir,
      });

      appsToClean.push(result.appPath);
      expect(
        result.exitCode,
        `${result.stderr}\n${result.stdout}`.slice(-2000),
      ).toBe(0);

      // pnpm warns (and, with strict-dep-builds, fails) about every build it
      // skipped that is in neither list. redis-memory-server arrives with
      // @gmacko/emulate and workerd with wrangler, so a generated app hits
      // both on its very first install.
      const workspace = readFile(result.appPath, "pnpm-workspace.yaml");
      expect(workspace).toContain("allowBuilds:");
      expect(workspace).toContain("redis-memory-server: false");
      expect(workspace).toContain("workerd: false");
    }, 120000);
  });

  describe("manifest file", () => {
    it("should create gmacko.integrations.json manifest", async () => {
      const appName = generateAppName("with-manifest");
      const result = await runCli({
        appName,
        flags: ["--yes", "--no-install", "--no-git"],
        cwd: tempDir,
      });

      appsToClean.push(result.appPath);

      expect(
        result.exitCode,
        `${result.stderr}\n${result.stdout}`.slice(-2000),
      ).toBe(0);
      expect(fileExists(result.appPath, "gmacko.integrations.json")).toBe(true);

      const manifest = readJson<IntegrationManifest>(
        result.appPath,
        "gmacko.integrations.json",
      );

      expect(manifest.preset).toBe("recommended");
      expect(manifest.integrations).toBeDefined();
      expect(manifest.platforms).toEqual({ web: true, mobile: true });
      expect(manifest.scaffoldedAt).toBeDefined();
      expect(manifest.packageScope).toBe("@gmacko");
    }, 120000);

    it("writes app.spec.json: the validated spec, canonical and timestamp-free", async () => {
      const appName = generateAppName("with-spec");
      const result = await runCli({
        appName,
        flags: ["--yes", "--no-install", "--no-git", "--no-mobile"],
        cwd: tempDir,
      });
      appsToClean.push(result.appPath);
      expect(
        result.exitCode,
        `${result.stderr}\n${result.stdout}`.slice(-2000),
      ).toBe(0);

      const text = readFile(result.appPath, "app.spec.json");
      const spec = parseSpec(text);
      expect(spec).toEqual(
        toSpec(appName, { platforms: { web: true, mobile: false } }),
      );
      expect(text).toBe(serializeSpec(spec));
      expect(text).not.toMatch(/scaffoldedAt|\d{4}-\d{2}-\d{2}T/);

      // The summary agrees with the spec.
      const manifest = readJson<IntegrationManifest>(
        result.appPath,
        "gmacko.integrations.json",
      );
      expect(manifest.preset).toBe(spec.preset);
      expect(manifest.platforms).toEqual(spec.platforms);
      expect(manifest.analytics).toEqual(spec.analytics);
      expect(manifest.integrations.dataflare).toBe(true);
      expect(manifest.integrations.forgegraph).toBe(spec.forgegraph.enabled);
      expect(Object.keys(manifest)).not.toContain("tanstackStart");
    }, 120000);

    it("writes app.lock.json last: the engine's record of what it wrote", async () => {
      const appName = generateAppName("with-lock");
      const result = await runCli({
        appName,
        flags: ["--yes", "--no-install", "--no-git", "--no-mobile"],
        cwd: tempDir,
      });
      appsToClean.push(result.appPath);
      expect(
        result.exitCode,
        `${result.stderr}\n${result.stdout}`.slice(-2000),
      ).toBe(0);

      const lock = parseLock(readFile(result.appPath, "app.lock.json"));
      const cli = readJson<{ version: string }>(
        path.resolve(process.cwd()),
        "package.json",
      );
      expect(lock.cli).toBe(cli.version);
      // --no-install: dependencies are still to be installed.
      expect(lock.install).toBe("pending");
      const ids = Object.keys(lock.capabilities);
      expect(ids).toContain("app.base");
      expect(ids).toContain("platform.web");
      expect(ids).not.toContain("platform.mobile");
      // Without --prune an unselected integration stays in the tree; the
      // lock owns it as retained, so a later `add stripe` claims it.
      expect(fileExists(result.appPath, "packages/payments")).toBe(true);
      expect(lock.capabilities.stripe?.retained).toBe(true);
      expect(
        lock.capabilities.stripe?.files["packages/payments/package.json"],
      ).toMatch(/^[0-9a-f]{64}$/);
      expect(lock.capabilities["platform.web"]?.retained).toBeUndefined();
      // The tests scaffold from this checkout: a local template, pinned by
      // the CLI version and a digest of its content.
      for (const record of Object.values(lock.capabilities)) {
        expect(record.templateRef).toMatch(
          new RegExp(
            `^npm:create-gmacko-app@${cli.version.replaceAll(".", "\\.")}\\+sha256:[0-9a-f]{64}$`,
          ),
        );
        expect(record.ownership).toBe("verified");
      }
      expect(
        lock.capabilities["platform.web"]?.files["apps/web/src/router.tsx"],
      ).toMatch(/^[0-9a-f]{64}$/);
    }, 120000);

    // The preset was derived from sentry && analytics, so any other choice
    // with both (or a named preset without them) was recorded wrong.
    it("records the chosen preset, not one guessed from the integrations", async () => {
      const result = await runCli({
        appName: generateAppName("manifest-custom"),
        flags: [
          "--yes",
          "--no-install",
          "--no-git",
          "--integrations",
          "sentry,dataflare",
        ],
        cwd: tempDir,
      });
      appsToClean.push(result.appPath);
      expect(
        result.exitCode,
        `${result.stderr}\n${result.stdout}`.slice(-2000),
      ).toBe(0);
      const manifest = readJson<IntegrationManifest>(
        result.appPath,
        "gmacko.integrations.json",
      );
      expect(manifest.preset).toBe("custom");
    }, 120000);
  });
});
