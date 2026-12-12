/**
 * The transforms, stubs and marker regions reproduce what the scaffolder
 * writes. Each expectation is the scaffolder's golden digest for a flag
 * combo (packages/create-gmacko-app/src/__tests__/golden), so a transform
 * that drifts from the pinned output fails here without importing the CLI.
 */
import { describe, expect, it } from "vitest";
import {
  applyReadmeProfile,
  legacyOptions,
  namesFromSpec,
  renderFile,
  renderForgeGraphConfig,
  renderIntegrationsConfig,
  STUBS,
  settleExpoProviderImports,
  stripExpoErrorBoundary,
  transformTable,
} from "../index.js";
import type { TransformDefinition } from "../transform.js";
import { appendClaudeBootstrap } from "../transforms/claude-bootstrap-block.js";
import {
  removeBucketTypes,
  removeR2Bindings,
  unbindStorageRuntime,
} from "../transforms/storage-web-bindings.js";
import {
  emptyMarker,
  type GoldenSpecInput,
  goldenDigest,
  goldenRename,
  goldenSpec,
  heldBy,
  runTransform,
  sha256,
  templateText,
} from "./template.js";

const transform = (name: string): TransformDefinition => {
  const found = transformTable.get(name);
  if (!found) throw new Error(`no transform ${name}`);
  return found;
};

/** Asserts `text` is what the scaffolder wrote to `file` for `combo`. */
const expectGolden = (combo: string, file: string, text: string) => {
  const expected = goldenDigest(combo)[file];
  expect(expected, `${combo}: ${file} in golden`).toBeDefined();
  expect(sha256(goldenRename(text)), `${combo}: ${file}`).toBe(expected);
};

/**
 * `--integrations <list>`: everything the list does not name is off,
 * ForgeGraph included.
 */
const integrationsOnly = (edit?: (draft: GoldenSpecInput) => void) =>
  goldenSpec((s) => {
    s.integrations.sentry = false;
    s.analytics = { web: [], native: [] };
    s.forgegraph.enabled = false;
    edit?.(s);
  });

/** `--no-web --no-ai --prune --integrations ""` */
const pruneMobileOnly = integrationsOnly((s) => {
  s.platforms.web = false;
  s.aiPack = false;
});

/** `--no-mobile --no-ai --prune --integrations ""` (or `storage`) */
const pruneWebOnly = (storage: boolean) =>
  integrationsOnly((s) => {
    s.platforms.mobile = false;
    s.aiPack = false;
    if (storage) s.integrations.storage.provider = "r2";
  });

const mobileOnly = goldenSpec((s) => {
  s.platforms.web = false;
  s.analytics.web = [];
});

/** README.md with the forgegraph capability's marker regions emptied. */
const withoutForgeGraph = (readme: string) =>
  ["readme-scaffold", "readme-sync", "readme-deploy"]
    .map((id) => `forgegraph.${id}`)
    .reduce(emptyMarker, readme);

/** `--forgegraph`: ForgeGraph on with the CLI's placeholders. */
const forgegraphOn = goldenSpec((s) => {
  s.forgegraph = {
    enabled: true,
    server: "https://forge.example.com",
    previewDomain: "change-me.preview.example.com",
    productionDomain: "change-me.example.com",
  };
});

const bootstrapBillingSupportOperator = goldenSpec((s) => {
  s.saas.bootstrap = true;
  s.saas.billing = true;
  s.saas.support = true;
  s.saas.operatorApis = true;
  s.operatorLane = true;
});

describe("stubs", () => {
  it.each([
    [
      "prune-none-web-only",
      "apps/web/src/lib/analytics.ts",
      "analytics.web.lib",
    ],
    [
      "prune-none-web-only",
      "apps/web/src/providers.tsx",
      "analytics.web.providers",
    ],
    [
      "prune-none-web-only",
      "apps/web/src/server/stripe-webhook.ts",
      "stripe.web.webhook",
    ],
    [
      "prune-none-web-only",
      "apps/web/src/server/storage.ts",
      "storage.web.handlers",
    ],
    [
      "prune-none-mobile-only",
      "apps/expo/src/lib/analytics.ts",
      "analytics.native.lib",
    ],
  ] as const)("%s %s is stub %s", (combo, file, stub) => {
    expectGolden(combo, file, STUBS[stub]);
  });
});

describe("marker regions emptied reproduce the scaffolder", () => {
  it("pairing.web absent (web only)", () => {
    const file = "apps/web/src/routes/settings.tsx";
    const text = emptyMarker(
      emptyMarker(templateText(file), "pairing.web.import"),
      "pairing.web.section",
    );
    expectGolden("web-only", file, text);
  });

  it("pairing.web absent drops react-qr-code (json region)", () => {
    const file = "apps/web/package.json";
    const pkg = JSON.parse(templateText(file));
    delete pkg.dependencies["react-qr-code"];
    expectGolden("web-only", file, `${JSON.stringify(pkg, null, 2)}\n`);
  });

  it("pairing.native absent (mobile only)", () => {
    expectGolden(
      "mobile-only",
      "apps/expo/src/app/index.tsx",
      emptyMarker(
        templateText("apps/expo/src/app/index.tsx"),
        "pairing.native.entry",
      ),
    );
    expectGolden(
      "mobile-only",
      "apps/expo/app.config.ts",
      renderFile(
        "apps/expo/app.config.ts",
        emptyMarker(
          templateText("apps/expo/app.config.ts"),
          "pairing.native.camera",
        ),
        namesFromSpec(mobileOnly),
      ),
    );
  });

  it("storage.web absent empties the fault-lane bucket", () => {
    const file = "apps/web/vitest.fault.config.ts";
    expectGolden(
      "prune-none-web-only",
      file,
      emptyMarker(templateText(file), "storage.web.fault-bucket"),
    );
  });

  it("monitoring.native absent: regions emptied, then the boundary transform", () => {
    const file = "apps/expo/src/components/error-boundary.tsx";
    const emptied = [
      "monitoring.native.import",
      "monitoring.native.report",
      "monitoring.native.preflight-report",
    ].reduce(emptyMarker, templateText(file));
    const app = runTransform(
      transform("expo-error-boundary"),
      pruneMobileOnly,
      { [file]: emptied },
      "remove",
    );
    expectGolden("prune-none-mobile-only", file, app.readText(file));
  });
});

describe("expo-providers", () => {
  const file = "apps/expo/src/providers.tsx";
  const MONITORING = ["monitoring.native.import", "monitoring.native.init"];
  const emptied = (ids: readonly string[]) =>
    ids.reduce(emptyMarker, templateText(file));
  const expectMarkers = (text: string) => {
    for (const id of MONITORING) {
      expect(text, id).toContain(`gmacko:begin ${id}`);
      expect(text, id).toContain(`gmacko:end ${id}`);
    }
  };

  it("has no analytics provider region: Dataflare needs no React provider", () => {
    expect(templateText(file)).not.toContain("gmacko:begin analytics.");
  });

  it("drops the imports with monitoring gone, keeping every marker", () => {
    const app = runTransform(transform("expo-providers"), pruneMobileOnly, {
      [file]: emptied(MONITORING),
    });
    const text = app.readText(file);
    expectMarkers(text);
    expect(text).not.toContain("@gmacko/config");
    expect(text).not.toContain("./config/env");
    expect(text).toContain('import { useState } from "react";');
    expectGolden("prune-none-mobile-only", file, text);
  });

  it("leaves the template at a create that does not prune", () => {
    const spec = goldenSpec();
    const app = runTransform(
      transform("expo-providers"),
      spec,
      { [file]: templateText(file) },
      "create",
      heldBy(spec),
    );
    expect(app.readText(file)).toBe(templateText(file));
    expectGolden("defaults", file, app.readText(file));
  });

  it("keeps Sentry and Preflight wiring while monitoring is held", () => {
    const spec = goldenSpec((s) => {
      s.analytics.native = [];
    });
    const text = runTransform(transform("expo-providers"), spec, {
      [file]: templateText(file),
    }).readText(file);
    // Nothing to settle: Sentry still reads integrations, env and useEffect.
    expect(text).toBe(templateText(file));
    expectMarkers(text);
    expect(text).toContain("initPreflightNative");
    // --integrations "" --prune with both platforms (the CREA-13 smoke).
    expectGolden("prune-core", file, text);
  });

  it("restores the imports on add, in the app's scope", () => {
    const pruned = settleExpoProviderImports(
      emptied(MONITORING),
      { sentry: false },
      "@gmacko",
    );
    expect(settleExpoProviderImports(pruned, { sentry: true }, "@gmacko")).toBe(
      emptied(MONITORING),
    );
    const spec = goldenSpec((s) => {
      s.packageScope = "@acme";
    });
    const text = runTransform(
      transform("expo-providers"),
      spec,
      { [file]: pruned.replaceAll("@gmacko/", "@acme/") },
      "add",
    ).readText(file);
    expect(text).toContain('import { integrations } from "@acme/config";');
    expect(text).toContain('import { env } from "./config/env";');
    expect(text).toContain('import { useEffect, useState } from "react";');
  });
});

describe("expo-error-boundary", () => {
  const file = "apps/expo/src/components/error-boundary.tsx";

  it("strips monitoring from the marked template as the scaffolder did", () => {
    expectGolden(
      "prune-none-mobile-only",
      file,
      stripExpoErrorBoundary(templateText(file)),
    );
  });

  it("is a no-op while monitoring is kept", () => {
    const app = runTransform(transform("expo-error-boundary"), goldenSpec(), {
      [file]: templateText(file),
    });
    expect(app.readText(file)).toBe(templateText(file));
  });
});

describe("Expo naming (renderFile path rules)", () => {
  it("names the Expo app and its OTA slug, and nothing else", () => {
    const names = namesFromSpec(goldenSpec());
    for (const file of [
      "apps/expo/app.config.ts",
      "apps/expo/preflight/build-profiles.json",
    ]) {
      expectGolden(
        "defaults",
        file,
        renderFile(file, templateText(file), names),
      );
    }
    // The same OTA URL in a test is not the app's identity.
    const test = "apps/expo/src/config/updates-config.test.ts";
    expect(renderFile(test, templateText(test), names)).toBe(
      templateText(test),
    );
  });
});

describe("integrations-config", () => {
  const file = "packages/config/src/integrations.ts";
  it.each([
    ["defaults", goldenSpec()],
    ["prune-storage-web-only", pruneWebOnly(true)],
    ["prune-none-mobile-only", pruneMobileOnly],
    [
      "integrations-email-resend",
      integrationsOnly((s) => {
        s.integrations.email.provider = "resend";
      }),
    ],
    [
      "integrations-realtime",
      integrationsOnly((s) => {
        s.integrations.realtime.provider = "redis";
      }),
    ],
    [
      "integrations-sentry-dataflare-stripe",
      integrationsOnly((s) => {
        s.integrations.sentry = true;
        s.integrations.stripe = true;
        s.analytics = { web: ["dataflare"], native: ["dataflare"] };
      }),
    ],
    [
      "saas-all-layers",
      goldenSpec((s) => {
        // SAFETY: s.saas is a closed object literal; its keys are exactly these.
        for (const key of Object.keys(s.saas) as (keyof typeof s.saas)[]) {
          s.saas[key] = key !== "bootstrap";
        }
        s.operatorLane = true;
      }),
    ],
  ])("%s", (combo, spec) => {
    const app = runTransform(transform("integrations-config"), spec, {});
    expect(app.readText(file)).toBe(renderIntegrationsConfig(spec));
    expectGolden(combo, file, app.readText(file));
  });
});

describe("readme-profile", () => {
  it.each([
    ["defaults", goldenSpec()],
    [
      "no-ai",
      goldenSpec((s) => {
        s.aiPack = false;
      }),
    ],
    [
      "operator-lane",
      goldenSpec((s) => {
        s.operatorLane = true;
      }),
    ],
    [
      "saas-bootstrap",
      goldenSpec((s) => {
        s.saas.bootstrap = true;
      }),
    ],
    [
      "saas-bootstrap-billing-support-operator-apis",
      bootstrapBillingSupportOperator,
    ],
    ["mobile-only", mobileOnly],
    [
      "web-only",
      goldenSpec((s) => {
        s.platforms.mobile = false;
        s.analytics.native = [];
      }),
    ],
    ["prune-storage-web-only", pruneWebOnly(true)],
  ])("%s", (combo, spec) => {
    const app = runTransform(transform("readme-profile"), spec, {
      "README.md": templateText("README.md"),
    });
    const text = app.readText("README.md");
    expect(text).toBe(
      applyReadmeProfile(templateText("README.md"), legacyOptions(spec)),
    );
    expect(text).toContain("<!-- gmacko:begin app.base.readme-profile -->");
    // ForgeGraph is off in every one of these combos: its regions are empty.
    expectGolden(combo, "README.md", withoutForgeGraph(text));
  });

  it("forgegraph: the profile names it and the README keeps its lines", () => {
    const app = runTransform(transform("readme-profile"), forgegraphOn, {
      "README.md": templateText("README.md"),
    });
    expectGolden("forgegraph", "README.md", app.readText("README.md"));
  });
});

describe("forgegraph-config", () => {
  it.each([
    ["forgegraph", forgegraphOn],
    [
      "forgegraph-custom-domains",
      goldenSpec((s) => {
        s.forgegraph = {
          enabled: true,
          server: "https://forge.gmac.io",
          previewDomain: "pr.preview.gmac.io",
          productionDomain: "app.gmac.io",
        };
      }),
    ],
  ])("%s", (combo, spec) => {
    const app = runTransform(transform("forgegraph-config"), spec, {});
    expect(app.readText(".forgegraph.yaml")).toBe(
      renderForgeGraphConfig(legacyOptions(spec)),
    );
    expectGolden(combo, ".forgegraph.yaml", app.readText(".forgegraph.yaml"));
  });

  it("writes nothing while ForgeGraph is off", () => {
    const app = runTransform(
      transform("forgegraph-config"),
      integrationsOnly(),
      {},
    );
    expect(app.exists(".forgegraph.yaml")).toBe(false);
  });

  it("a mobile-only app registers no stages", () => {
    const spec = goldenSpec((s) => {
      s.platforms.web = false;
      s.analytics.web = [];
      s.forgegraph = { enabled: true };
    });
    const text = runTransform(
      transform("forgegraph-config"),
      spec,
      {},
    ).readText(".forgegraph.yaml");
    expect(text).toContain("no stage is registered here");
    expect(text).not.toContain("stages:");
  });

  it("leaves the README to the forgegraph marker regions", () => {
    const readme = templateText("README.md");
    for (const mode of ["remove", "add"] as const) {
      const app = runTransform(
        transform("forgegraph-config"),
        mode === "add" ? forgegraphOn : goldenSpec(),
        { "README.md": readme },
        mode,
      );
      expect(app.readText("README.md")).toBe(readme);
    }
    const off = withoutForgeGraph(readme);
    expect(off).not.toContain("--forgegraph-server");
    expect(off).not.toContain("pnpm forge:deploy:staging");
    expect(off).toContain("gmacko:begin forgegraph.readme-deploy");
  });
});

describe("saas bootstrap transforms", () => {
  const combo = "saas-bootstrap-billing-support-operator-apis";

  it("rewrites the playbook", () => {
    const file = "docs/ai/BOOTSTRAP_PLAYBOOK.md";
    const app = runTransform(
      transform("bootstrap-playbook"),
      bootstrapBillingSupportOperator,
      { [file]: templateText(file) },
    );
    expectGolden(combo, file, app.readText(file));
  });

  it("appends the CLAUDE.md section once, and takes it back", () => {
    const app = runTransform(
      transform("claude-bootstrap-block"),
      bootstrapBillingSupportOperator,
      { "CLAUDE.md": templateText("CLAUDE.md") },
    );
    const text = app.readText("CLAUDE.md");
    expectGolden(combo, "CLAUDE.md", text);
    expect(appendClaudeBootstrap(text)).toBe(text);
    const removed = runTransform(
      transform("claude-bootstrap-block"),
      goldenSpec(),
      { "CLAUDE.md": text },
      "remove",
    );
    expect(removed.readText("CLAUDE.md")).toBe(
      `${templateText("CLAUDE.md").trimEnd()}\n`,
    );
  });
});

describe("operator-mcp-entry", () => {
  const operator = goldenSpec((s) => {
    s.operatorLane = true;
  });

  it("adds the app's MCP server with the AI pack", () => {
    const app = runTransform(transform("operator-mcp-entry"), operator, {
      ".mcp.json": templateText(".mcp.json"),
    });
    expectGolden("operator-lane", ".mcp.json", app.readText(".mcp.json"));
  });

  it("takes it back out when the lane goes", () => {
    const withEntry = runTransform(transform("operator-mcp-entry"), operator, {
      ".mcp.json": templateText(".mcp.json"),
    }).readText(".mcp.json");
    const app = runTransform(
      transform("operator-mcp-entry"),
      goldenSpec(),
      { ".mcp.json": withEntry },
      "remove",
    );
    expect(JSON.parse(app.readText(".mcp.json"))).toEqual({ mcpServers: {} });
  });
});

describe("storage-web-bindings", () => {
  const files = {
    "apps/web/src/server/runtime.ts": unbindStorageRuntime,
    "apps/web/worker-configuration.d.ts": removeBucketTypes,
    "apps/web/wrangler.jsonc": removeR2Bindings,
  } as const;

  it("removes the binding as the scaffolder did", () => {
    const app = runTransform(
      transform("storage-web-bindings"),
      pruneWebOnly(false),
      Object.fromEntries(
        Object.keys(files).map((file) => [file, templateText(file)]),
      ),
      "remove",
    );
    for (const [file, change] of Object.entries(files)) {
      expect(app.readText(file)).toBe(change(templateText(file)));
      expectGolden("prune-none-web-only", file, app.readText(file));
    }
  });

  it("restores the binding on add", () => {
    const pruned = Object.fromEntries(
      Object.entries(files).map(([file, change]) => [
        file,
        change(templateText(file)),
      ]),
    );
    const app = runTransform(
      transform("storage-web-bindings"),
      pruneWebOnly(true),
      pruned,
      "add",
    );
    expect(app.readText("apps/web/src/server/runtime.ts")).toBe(
      templateText("apps/web/src/server/runtime.ts"),
    );
    expect(app.readText("apps/web/worker-configuration.d.ts")).toBe(
      templateText("apps/web/worker-configuration.d.ts"),
    );
    expect(app.readText("apps/web/wrangler.jsonc")).toContain(
      "`r2_buckets` and `ratelimits` are not",
    );
  });
});

describe("platform shells", () => {
  it("web-app-shell removes apps/web and repoints dev", () => {
    const app = runTransform(
      transform("web-app-shell"),
      mobileOnly,
      {
        "package.json": templateText("package.json"),
        "apps/web/package.json": "{}",
        "apps/web/src/lib/analytics.ts": STUBS["analytics.web.lib"],
      },
      "remove",
    );
    expect(app.list("apps/web")).toEqual([]);
    expect(JSON.parse(app.readText("package.json")).scripts.dev).toBe(
      "pnpm dev:emulate",
    );
  });

  it("web-app-shell restores the host files and dev script on add", () => {
    const root = JSON.parse(templateText("package.json"));
    root.scripts.dev = "pnpm dev:emulate";
    const app = runTransform(
      transform("web-app-shell"),
      goldenSpec(),
      { "package.json": `${JSON.stringify(root, null, 2)}\n` },
      "add",
    );
    expect(app.exists("apps/web/wrangler.jsonc")).toBe(true);
    expect(JSON.parse(app.readText("package.json")).scripts.dev).toBe(
      JSON.parse(templateText("package.json")).scripts.dev,
    );
  });

  it("mobile-app-shell removes apps/expo", () => {
    const app = runTransform(
      transform("mobile-app-shell"),
      integrationsOnly(),
      { "apps/expo/package.json": "{}", "apps/expo/app.config.ts": "" },
      "remove",
    );
    expect(app.list("apps/expo")).toEqual([]);
  });
});

describe("scaffolder-tooling", () => {
  it("strips the template repo's own tooling at create, and only then", () => {
    const files = {
      "package.json": templateText("package.json"),
      ".forgejo/workflows/release.yml": templateText(
        ".forgejo/workflows/release.yml",
      ),
      ".forgejo/workflows/cli-e2e.yml": "name: CLI E2E\n",
      "packages/create-gmacko-app/package.json": "{}",
      "packages/foundry/package.json": "{}",
      ".changeset/a.md":
        '---\n"create-gmacko-app": minor\n"@gmacko/ui": patch\n---\n\nA.\n',
      ".changeset/README.md": '"create-gmacko-app": minor\n',
    };
    const app = runTransform(
      transform("scaffolder-tooling"),
      goldenSpec(),
      files,
    );
    expect(app.exists("packages/create-gmacko-app")).toBe(false);
    expect(app.exists("packages/foundry")).toBe(false);
    expect(app.exists(".forgejo/workflows/cli-e2e.yml")).toBe(false);
    const scripts = JSON.parse(app.readText("package.json")).scripts;
    expect(scripts["check:release"]).toBeUndefined();
    expect(scripts["e2e:cli:full"]).toBeUndefined();
    expect(Object.keys(JSON.parse(app.readText("package.json")))).toEqual(
      Object.keys(JSON.parse(templateText("package.json"))),
    );
    const release = app.readText(".forgejo/workflows/release.yml");
    expect(release).not.toContain("Build CLI package");
    expect(release).not.toContain("template-v");
    expect(app.readText(".changeset/a.md")).toBe(
      '---\n"@gmacko/ui": patch\n---\n\nA.\n',
    );
    expect(app.readText(".changeset/README.md")).toBe(
      files[".changeset/README.md"],
    );

    const untouched = runTransform(
      transform("scaffolder-tooling"),
      goldenSpec(),
      files,
      "add",
    );
    expect(untouched.exists("packages/foundry")).toBe(true);
  });
});
