import fs from "node:fs";
import { describe, expect, it } from "vitest";
import {
  CAPABILITIES,
  KNOWN_TRANSFORMS,
  registrySource,
  resolve,
  STUBS,
  transformTable,
  validateRegistry,
} from "../index.js";
import { MOBILE_HOST_FILES } from "../transforms/mobile-app-shell.js";
import { WEB_HOST_FILES } from "../transforms/web-app-shell.js";
import {
  goldenSpec,
  isTemplateFile,
  markerIds,
  markerLines,
  minimalCover,
  resolvePointer,
  stripJsonc,
  templateExists,
  templatePath,
  templateText,
  trackedFiles,
} from "./template.js";

const registry = validateRegistry(registrySource, KNOWN_TRANSFORMS);
const byId = new Map(registry.capabilities.map((c) => [c.id, c]));
const capability = (id: string) => {
  const found = byId.get(id);
  if (!found) throw new Error(`no capability ${id}`);
  return found;
};

const selected = (edit?: Parameters<typeof goldenSpec>[0]) =>
  resolve(goldenSpec(edit), registry).capabilities.map((c) => c.id);

describe("capability registry", () => {
  it("validates against the known transforms", () => {
    expect(registry.capabilities.length).toBe(CAPABILITIES.length);
  });

  it("registers exactly the known transforms", () => {
    expect([...transformTable.keys()].sort()).toEqual([...KNOWN_TRANSFORMS]);
    for (const [name, transform] of transformTable) {
      expect(transform.name).toBe(name);
    }
    const used = new Set(registry.capabilities.flatMap((c) => c.transforms));
    expect([...used].sort()).toEqual([...KNOWN_TRANSFORMS]);
  });

  it("only uses stubs from the table, each for a file it owns", () => {
    const used = new Set<string>();
    for (const c of registry.capabilities) {
      for (const { path, stub } of c.absent.stubs) {
        used.add(stub);
        expect(c.files, `${c.id} stub ${path}`).toContain(path);
      }
    }
    expect([...used].sort()).toEqual(Object.keys(STUBS).sort());
  });
});

describe("ownership against this template", () => {
  it("every owned package and file exists", () => {
    for (const c of registry.capabilities) {
      for (const pkg of c.packages) {
        expect(
          templateExists(`${pkg}/package.json`),
          `${c.id} package ${pkg}`,
        ).toBe(true);
      }
      for (const file of [...c.files, ...c.transformInputs]) {
        expect(templateExists(file), `${c.id} path ${file}`).toBe(true);
      }
    }
  });

  it("every marker region exists exactly once, begin before end", () => {
    for (const c of registry.capabilities) {
      for (const region of c.regions) {
        if (region.kind !== "marker") continue;
        const { begin, end } = markerLines(
          templateText(region.file),
          region.id,
        );
        const where = `${c.id}: ${region.file}#${region.id}`;
        expect(begin, where).toHaveLength(1);
        expect(end, where).toHaveLength(1);
        expect(begin[0] ?? 0, where).toBeLessThan(end[0] ?? 0);
      }
    }
  });

  it("every marker in the template is declared by a capability", () => {
    const declared = new Set(
      registry.capabilities.flatMap((c) =>
        c.regions.flatMap((r) =>
          r.kind === "marker" ? [`${r.file}#${r.id}`] : [],
        ),
      ),
    );
    const found: string[] = [];
    for (const file of trackedFiles()) {
      if (
        file.startsWith("packages/foundry/") ||
        file.startsWith("packages/create-gmacko-app/") ||
        file.startsWith(".claude/skills/gstack/")
      ) {
        continue;
      }
      if (!isTemplateFile(file)) continue;
      if (fs.statSync(templatePath(file)).size > 1_000_000) continue;
      const text = templateText(file);
      if (!text.includes("gmacko:begin ")) continue;
      for (const id of markerIds(text)) found.push(`${file}#${id}`);
    }
    expect(found.sort()).toEqual([...declared].sort());
  });

  it("every json pointer (and select) resolves in its template file", () => {
    for (const c of registry.capabilities) {
      for (const region of c.regions) {
        if (region.kind !== "json") continue;
        const document = JSON.parse(stripJsonc(templateText(region.file)));
        expect(
          resolvePointer(document, region.pointer, region.select),
          `${c.id}: ${region.file}#${region.pointer}`,
        ).toBeDefined();
      }
    }
  });

  it("consumer dependency regions are real dependency entries", () => {
    const web = JSON.parse(templateText("apps/web/package.json"));
    const expo = JSON.parse(templateText("apps/expo/package.json"));
    expect(web.dependencies["@gmacko/payments"]).toBe("workspace:*");
    expect(web.dependencies["@gmacko/storage"]).toBe("workspace:*");
    expect(web.dependencies["@gmacko/analytics"]).toBe("workspace:*");
    expect(expo.dependencies["@gmacko/monitoring"]).toBe("workspace:*");
    expect(expo.dependencies["@gmacko/analytics"]).toBe("workspace:*");
  });

  // Directories split between capabilities are owned path by path; the
  // platform/pack owns exactly what the others do not claim.
  const claimsUnder = (dir: string, except: string) =>
    registry.capabilities
      .filter((c) => c.id !== except)
      .flatMap((c) => [
        ...c.packages,
        ...c.files,
        ...c.regions.map((r) => r.file),
      ])
      .filter((p) => p === dir || p.startsWith(`${dir}/`));

  it.each([
    ["platform.web", "apps/web", WEB_HOST_FILES],
    ["platform.mobile", "apps/expo", MOBILE_HOST_FILES],
    ["ai-pack", ".claude", []],
    ["ai-pack", "docs/ai", []],
  ] as const)("%s owns the rest of %s", (id, dir, hosts) => {
    const owned = capability(id).files.filter(
      (f) => f === dir || f.startsWith(`${dir}/`),
    );
    const claimed = [...new Set([...claimsUnder(dir, id), ...hosts])];
    expect(owned).toEqual(minimalCover(dir, claimed));
  });

  it("host files are exactly the files other capabilities hold regions in", () => {
    for (const [dir, hosts] of [
      ["apps/web", WEB_HOST_FILES],
      ["apps/expo", MOBILE_HOST_FILES],
    ] as const) {
      const regionFiles = new Set(
        registry.capabilities.flatMap((c) =>
          c.regions.map((r) => r.file).filter((f) => f.startsWith(`${dir}/`)),
        ),
      );
      expect([...hosts].sort()).toEqual([...regionFiles].sort());
    }
  });
});

describe("resolve on preset specs", () => {
  const ALWAYS = ["ai-pack", "app.base", "provision-script"];

  it("core: no payments, analytics, Sentry or ForgeGraph", () => {
    expect(
      selected((s) => {
        s.preset = "core";
        s.integrations.sentry = false;
        s.analytics = { web: [], native: [] };
        s.forgegraph.enabled = false;
      }).sort(),
    ).toEqual(
      [
        ...ALWAYS,
        "monitoring",
        "monitoring.native",
        "operator-core",
        "pairing.native",
        "pairing.web",
        "platform.mobile",
        "platform.web",
      ].sort(),
    );
  });

  it("recommended: Dataflare on both platforms, no ForgeGraph", () => {
    const ids = selected((s) => {
      s.preset = "recommended";
      s.analytics = { web: ["dataflare"], native: ["dataflare"] };
      s.forgegraph.enabled = false;
    });
    expect(ids).toEqual(
      expect.arrayContaining([
        "analytics",
        "analytics.dataflare-native",
        "analytics.dataflare-web",
        "analytics.native",
        "analytics.web",
        "monitoring",
        "monitoring.native",
        "sentry",
      ]),
    );
    expect(ids).not.toContain("forgegraph");
    expect(ids).not.toContain("stripe");
  });

  it("everything: every capability", () => {
    expect(
      selected((s) => {
        s.preset = "everything";
        s.integrations = {
          sentry: true,
          stripe: true,
          revenuecat: true,
          notifications: true,
          email: { provider: "resend" },
          realtime: { provider: "redis" },
          storage: { provider: "r2" },
        };
        s.analytics = { web: ["dataflare"], native: ["dataflare"] };
        // SAFETY: s.saas is a closed object literal; its keys are exactly these.
        for (const key of Object.keys(s.saas) as (keyof typeof s.saas)[]) {
          s.saas[key] = true;
        }
        s.operatorLane = true;
        s.forgegraph.enabled = true;
      }).sort(),
    ).toEqual(registry.capabilities.map((c) => c.id).sort());
  });

  it("mobile-only: nothing that lives in or needs the web app", () => {
    const ids = selected((s) => {
      s.platforms.web = false;
      s.integrations.sentry = false;
      s.analytics = { web: [], native: [] };
      s.integrations.stripe = true;
      s.integrations.storage.provider = "r2";
    });
    expect(ids.sort()).toEqual(
      [...ALWAYS, "platform.mobile", "storage", "stripe"].sort(),
    );
    for (const id of ids) {
      const c = capability(id);
      expect(
        [...c.files, ...c.regions.map((r) => r.file)].some((p) =>
          p.startsWith("apps/web/"),
        ),
        id,
      ).toBe(false);
    }
  });

  it("mobile-only with Sentry keeps monitoring for the Expo app", () => {
    const ids = selected((s) => {
      s.platforms.web = false;
      s.analytics = { web: [], native: ["dataflare"] };
    });
    expect(ids).toEqual(
      expect.arrayContaining([
        "analytics.native",
        "analytics.dataflare-native",
        "monitoring",
        "monitoring.native",
        "sentry",
      ]),
    );
    expect(ids).not.toContain("operator-core");
    expect(ids).not.toContain("analytics.web");
  });

  it("web-only: no Expo capabilities and no pairing", () => {
    const ids = selected((s) => {
      s.platforms.mobile = false;
      s.analytics.native = [];
      s.integrations.stripe = true;
      s.integrations.storage.provider = "r2";
    });
    expect(ids.sort()).toEqual(
      [
        ...ALWAYS,
        "analytics",
        "analytics.dataflare-web",
        "analytics.web",
        "monitoring",
        "operator-core",
        "platform.web",
        "sentry",
        "storage",
        "storage.web",
        "stripe",
        "stripe.web",
      ].sort(),
    );
  });

  it("saas bootstrap needs the AI pack; the operator lane keeps operator-core", () => {
    const noAi = selected((s) => {
      s.aiPack = false;
      s.saas.bootstrap = true;
      s.platforms.web = false;
      s.analytics.web = [];
      s.operatorLane = true;
    });
    expect(noAi).not.toContain("saas-bootstrap");
    expect(noAi).not.toContain("ai-pack");
    expect(noAi).toEqual(
      expect.arrayContaining(["operator-core", "operator-lane"]),
    );
  });

  it("collects the selection's secret names", () => {
    const state = resolve(
      goldenSpec((s) => {
        s.integrations.stripe = true;
        s.integrations.email.provider = "resend";
      }),
      registry,
    );
    expect(state.secrets).toEqual(
      expect.arrayContaining([
        "RESEND_API_KEY",
        "SENTRY_DSN",
        "STRIPE_SECRET_KEY",
        "STRIPE_WEBHOOK_SECRET",
        "VITE_DATAFLARE_HOST",
      ]),
    );
  });
});
