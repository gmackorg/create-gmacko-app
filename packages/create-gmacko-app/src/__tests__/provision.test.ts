import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "fs";
import { tmpdir } from "os";
import path from "path";
import { afterEach, describe, expect, it } from "vitest";

import {
  localDatabaseCommands,
  preflightAppRegistration,
  preflightNextSteps,
  provisionServiceOptions,
  registerWithPreflight,
} from "../provision.js";

describe("provisioning guidance", () => {
  it("offers the local D1, ForgeGraph + Cloudflare and Preflight, not EAS, Neon, Vercel or Postgres", () => {
    // The PATH probe is injected so the option list is the same on every
    // machine, whether or not gh/tea/preflight happen to be installed.
    const options = provisionServiceOptions(
      {
        projectPath: "/tmp/test-app",
        appName: "test-app",
        platforms: {
          web: true,
          mobile: true,
        },
      },
      () => false,
    );

    const labels = options.map((option) => option.label);

    expect(options.map((option) => option.value)).toEqual([
      "git",
      "database",
      "forgegraph",
      "dataflare",
      "preflight",
    ]);
    expect(labels).toContain(
      "Dataflare analytics (find or set up a deployment)",
    );
    expect(labels).toContain("ForgeGraph + Cloudflare deployment");
    expect(labels).toContain("Local D1 database (migrate + seed)");
    expect(labels).toContain("Preflight (mobile builds, signing, OTA, push)");
    expect(labels.join(" ")).not.toMatch(/\bEAS\b/);
    expect(labels).not.toContain("Neon Database");
    expect(labels).not.toContain("Vercel Deployment");
    expect(labels).not.toContain("Postgres Setup");
  });

  it("runs the local D1 step against the app's own package scope", () => {
    expect(localDatabaseCommands({ packageScope: "@acme" })).toEqual([
      "pnpm -F @acme/db migrate:local",
      "pnpm db:seed",
    ]);
    expect(localDatabaseCommands({})[0]).toBe(
      "pnpm -F @gmacko/db migrate:local",
    );
  });

  it("prints next steps instead of registering when no Preflight token is set", () => {
    const steps = preflightNextSteps(null).join("\n");
    expect(steps).toContain("PREFLIGHT_TOKEN");
    expect(steps).toContain("pnpm preflight:profiles");
    expect(steps).toContain("preflight credentials doctor --app");
    expect(steps).not.toMatch(/\beas\b/i);
  });
});

describe("Preflight registration", () => {
  const roots: string[] = [];

  /** A minimal generated app: the three files registration reads. */
  function generatedApp(): string {
    const root = mkdtempSync(path.join(tmpdir(), "preflight-provision-"));
    roots.push(root);
    mkdirSync(path.join(root, "apps/expo/preflight"), { recursive: true });
    writeFileSync(
      path.join(root, "apps/expo/package.json"),
      JSON.stringify({ name: "@acme/expo" }),
    );
    writeFileSync(
      path.join(root, "apps/expo/app.config.ts"),
      'const base = "com.gmacko.acmeapp";\n    slug: "acme-app",\n',
    );
    writeFileSync(
      path.join(root, "apps/expo/preflight/build-profiles.json"),
      JSON.stringify([
        { lane: "internal", environment: { APP_VARIANT: "preview" } },
        { lane: "store", environment: { APP_VARIANT: "production" } },
      ]),
    );
    return root;
  }

  afterEach(() => {
    for (const root of roots.splice(0)) {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("derives the app record from the generated Expo app", () => {
    expect(
      preflightAppRegistration(generatedApp(), "ws_1", "Acme App"),
    ).toEqual({
      workspaceId: "ws_1",
      displayName: "Acme App",
      packageName: "@acme/expo",
      packagePath: "apps/expo",
      expoSlug: "acme-app",
      iosBundleId: "com.gmacko.acmeapp",
      androidPackage: "com.gmacko.acmeapp",
    });
  });

  it("registers the app, records PREFLIGHT_APP_ID and uploads every lane's profile", async () => {
    const root = generatedApp();
    const requests: Array<{ method: string; url: string; body: string }> = [];
    const fakeFetch: typeof fetch = async (input, init) => {
      requests.push({
        method: init?.method ?? "GET",
        url: String(input),
        body: String(init?.body ?? ""),
      });
      const body = String(input).endsWith("/apps")
        ? { data: { app: { id: "pfapp_acme" } } }
        : { data: { profile: {} } };
      return new Response(JSON.stringify(body), { status: 200 });
    };

    const appId = await registerWithPreflight(
      {
        baseUrl: "https://preflight.example/",
        token: "gmk_test",
        workspaceId: "ws_1",
        fetch: fakeFetch,
      },
      root,
      "Acme App",
    );

    expect(appId).toBe("pfapp_acme");
    expect(requests.map((r) => `${r.method} ${r.url}`)).toEqual([
      "POST https://preflight.example/api/preflight/v1/apps",
      "PUT https://preflight.example/api/preflight/v1/apps/pfapp_acme/build-profiles",
      "PUT https://preflight.example/api/preflight/v1/apps/pfapp_acme/build-profiles",
    ]);
    expect(JSON.parse(requests[1]?.body ?? "")).toEqual({
      lane: "internal",
      environment: { APP_VARIANT: "preview", PREFLIGHT_APP_ID: "pfapp_acme" },
    });
    const saved = readFileSync(
      path.join(root, "apps/expo/preflight/build-profiles.json"),
      "utf-8",
    );
    expect(saved).toContain('"PREFLIGHT_APP_ID": "pfapp_acme"');
  });

  it("surfaces a Preflight error message", async () => {
    const fakeFetch: typeof fetch = async () =>
      new Response(JSON.stringify({ error: { message: "no access" } }), {
        status: 403,
      });
    await expect(
      registerWithPreflight(
        {
          baseUrl: "https://preflight.example",
          token: "gmk_test",
          workspaceId: "ws_1",
          fetch: fakeFetch,
        },
        generatedApp(),
        "Acme App",
      ),
    ).rejects.toThrow("POST /apps failed (403): no access");
  });
});
