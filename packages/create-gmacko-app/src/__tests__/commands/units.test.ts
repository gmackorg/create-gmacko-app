import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  ApplyError,
  ApplyLockedError,
  DirtyTreeError,
  InstallError,
  MixedTemplateError,
  RegionConflictError,
  SpecValidationError,
  TemplateFetchError,
} from "@gmacko/foundry";
import { describe, expect, it } from "vitest";
import { toSpec } from "../../app-spec.js";
import { DEFAULT_TOOLKIT, registryOf } from "../../commands/context.js";
import { unifiedDiff } from "../../commands/diff.js";
import { dataflareMissing, parseDotenv } from "../../commands/env.js";
import { describeFailure, EXIT } from "../../commands/exit.js";
import { FEATURE_NAMES, specWithFeature } from "../../commands/features.js";
import { runCreatePlan } from "../../commands/index.js";
import { inferSpec } from "../../commands/infer.js";
import { harness } from "./fixture.js";

describe("add names", () => {
  const web = toSpec("demo", {
    preset: "core",
    platforms: { web: true, mobile: false },
  });
  const both = toSpec("demo", { preset: "core" });

  it("maps analytics names onto the platforms the app has", () => {
    expect(specWithFeature(web, "dataflare").analytics).toEqual({
      web: ["dataflare"],
      native: [],
    });
    expect(specWithFeature(both, "dataflare").analytics).toEqual({
      web: ["dataflare"],
      native: ["dataflare"],
    });
    expect(
      specWithFeature(both, "analytics.dataflare-native").analytics,
    ).toEqual({ web: [], native: ["dataflare"] });
    expect(() => specWithFeature(web, "analytics.dataflare-native")).toThrow(
      /mobile platform/,
    );
  });

  it("points PostHog names at Dataflare instead of adding them", () => {
    for (const name of ["posthog", "analytics.posthog-web"]) {
      expect(() => specWithFeature(both, name)).toThrow(/add dataflare/);
    }
  });

  it("maps integrations and lanes, leaving the input and the preset alone", () => {
    const next = specWithFeature(web, "stripe");
    expect(next.integrations.stripe).toBe(true);
    expect(next.preset).toBe("core");
    expect(web.integrations.stripe).toBe(false);
    expect(specWithFeature(web, "storage").integrations.storage.provider).toBe(
      "r2",
    );
    expect(specWithFeature(web, "email").integrations.email.provider).toBe(
      "resend",
    );
    expect(specWithFeature(web, "forgegraph").forgegraph).toMatchObject({
      enabled: true,
      server: "https://forge.example.com",
    });
    expect(specWithFeature(web, "operator-lane").operatorLane).toBe(true);
  });

  it("every name yields a spec the real registry resolves or explains", () => {
    expect(FEATURE_NAMES).not.toContain("mobile");
    expect(FEATURE_NAMES).not.toContain("web");
    expect(() => specWithFeature(web, "toString")).toThrow(/Unknown/);
  });
});

describe("unifiedDiff", () => {
  it("prints hunks with context", () => {
    const before = "a\nb\nc\nd\ne\nf\ng\nh\n";
    const after = "a\nb\nc\nD\ne\nf\ng\nh\n";
    expect(unifiedDiff("x.ts", before, after)).toBe(
      "--- a/x.ts\n+++ b/x.ts\n@@ -1,7 +1,7 @@\n a\n b\n c\n-d\n+D\n e\n f\n g\n",
    );
  });

  it("handles added and removed files and equal text", () => {
    expect(unifiedDiff("x", "same\n", "same\n")).toBe("");
    expect(unifiedDiff("x", null, "new\n")).toBe(
      "--- /dev/null\n+++ b/x\n@@ -0,0 +1,1 @@\n+new\n",
    );
    expect(unifiedDiff("x", "old\n", null)).toContain("+++ /dev/null");
  });
});

describe("Dataflare configuration rule", () => {
  it("needs host and project for the browser or the Worker", () => {
    const env = parseDotenv(
      'VITE_DATAFLARE_HOST="https://observe.example.com"\nVITE_DATAFLARE_PROJECT=\n# DATAFLARE_HOST=x\n',
    );
    expect(dataflareMissing("analytics.dataflare-web", env)).toEqual([
      "VITE_DATAFLARE_PROJECT",
      "DATAFLARE_HOST",
      "DATAFLARE_PROJECT",
    ]);
    env.set("DATAFLARE_HOST", "https://observe.example.com");
    env.set("DATAFLARE_PROJECT", "demo");
    expect(dataflareMissing("analytics.dataflare-web", env)).toBeNull();
    expect(dataflareMissing("analytics.dataflare-native", env)).toEqual([
      "EXPO_PUBLIC_DATAFLARE_PROJECT",
    ]);
    expect(dataflareMissing("stripe", env)).toBeNull();
  });
});

describe("error table", () => {
  const cases: [Error, number, string][] = [
    [new DirtyTreeError("dirty", ["?? x"]), EXIT.refused, "--force"],
    [
      new ApplyLockedError("/a/.foundry/apply.lock", 1, null),
      EXIT.refused,
      "another apply",
    ],
    [
      new MixedTemplateError("template-v1.0.0", ["x@template-v0.9.0"]),
      EXIT.refused,
      "gmacko upgrade",
    ],
    [
      new RegionConflictError("a.ts", "marker:a.ts#x"),
      EXIT.refused,
      "Nothing was written",
    ],
    [
      new TemplateFetchError("repo", "template-v1.0.0", "offline"),
      EXIT.fetch,
      "Nothing was written",
    ],
    [
      new ApplyError("bad plan", [], "nothing was written"),
      EXIT.refused,
      "Nothing was written",
    ],
    [
      new ApplyError(
        "apply failed at content/x: boom",
        ["a.ts"],
        "git checkout -- a.ts",
      ),
      EXIT.applyFailed,
      "git checkout -- a.ts",
    ],
    [
      new InstallError("pnpm install", "ERR", ["a.ts"], "git checkout -- a.ts"),
      EXIT.applyFailed,
      "--no-install",
    ],
    [
      new SpecValidationError([
        { path: "name", rule: "npm-name", message: "bad" },
      ]),
      EXIT.invalid,
      "name: [npm-name] bad",
    ],
  ];
  it.each(cases)("%s", (error, code, text) => {
    const failure = describeFailure(error, "gmacko");
    expect(failure?.code).toBe(code);
    expect(failure?.message).toContain(text);
  });

  it("leaves unexpected errors to propagate", () => {
    expect(describeFailure(new TypeError("bug"), "gmacko")).toBeNull();
  });
});

describe("create --plan", () => {
  it("prints the same canonical JSON twice for the real registry", () => {
    const spec = toSpec("demo-app", { preset: "everything" });
    const outputs = [0, 1].map(() => {
      const h = harness({
        cwd: "/",
        toolkit: DEFAULT_TOOLKIT,
        env: { CREATE_GMACKO_APP_TEMPLATE_REF: "template-v0.2.0" },
      });
      expect(runCreatePlan(h.context, spec, true)).toBe(EXIT.ok);
      return h.stdout();
    });
    expect(outputs[0]).toBe(outputs[1]);
    const report = JSON.parse(outputs[0] ?? "");
    expect(report.command).toBe("create");
    expect(report.plan.mode).toBe("create");
    expect(
      report.plan.decisions.map((d: { capability: string }) => d.capability),
    ).toContain("stripe");
  });
});

describe("adopt reads a legacy PostHog manifest as Dataflare", () => {
  interface LegacyManifest {
    readonly integrations?: {
      readonly sentry?: boolean;
      readonly posthog?: boolean;
    };
    readonly analytics?: {
      readonly web: readonly string[];
      readonly native: readonly string[];
    };
  }
  const appWith = (manifest: LegacyManifest) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "adopt-posthog-"));
    fs.mkdirSync(path.join(root, "apps/web"), { recursive: true });
    fs.mkdirSync(path.join(root, "apps/expo"), { recursive: true });
    fs.writeFileSync(
      path.join(root, "package.json"),
      JSON.stringify({ name: "legacy-app" }),
    );
    fs.writeFileSync(
      path.join(root, "gmacko.integrations.json"),
      JSON.stringify(manifest),
    );
    return root;
  };
  const registry = registryOf(DEFAULT_TOOLKIT);

  it("maps a `posthog: true` switch to Dataflare on every platform", () => {
    const root = appWith({ integrations: { sentry: true, posthog: true } });
    try {
      expect(inferSpec(root, registry).spec.analytics).toEqual({
        web: ["dataflare"],
        native: ["dataflare"],
      });
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("maps `posthog` in per-platform lists to Dataflare, without duplicates", () => {
    const root = appWith({
      analytics: { web: ["posthog", "dataflare"], native: ["posthog"] },
    });
    try {
      expect(inferSpec(root, registry).spec.analytics).toEqual({
        web: ["dataflare"],
        native: ["dataflare"],
      });
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
