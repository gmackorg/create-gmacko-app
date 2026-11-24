/**
 * add / doctor / upgrade / adopt / --plan against apps created with
 * foundry's create apply from a small fixture template (fixture.ts). Each
 * test builds its own temporary git repository; the suite takes a few
 * seconds.
 */
import fs from "node:fs";
import path from "node:path";
import { APPLY_LOCK_FILE, LOCK_FILE, parseSpec } from "@gmacko/foundry";
import { describe, expect, it } from "vitest";
import { runAdd } from "../../commands/add.js";
import { runAdopt } from "../../commands/adopt.js";
import { type CommandContext, SPEC_FILE } from "../../commands/context.js";
import { diagnose, runDoctor } from "../../commands/doctor.js";
import { EXIT } from "../../commands/exit.js";
import { execute } from "../../commands/index.js";
import { runUpgrade } from "../../commands/upgrade.js";
import {
  CREATE_REF,
  commitAll,
  coreSpec,
  createFixtureApp,
  exists,
  FIXTURE_STUBS,
  fixtureToolkit,
  git,
  harness,
  makeTemplate,
  plain,
  read,
  readLock,
  TEMPLATE_V1,
  TEMPLATE_V2,
} from "./fixture.js";

type Run = (context: CommandContext) => Promise<number> | number;

/** Runs a command like the CLI does: expected failures become exit codes. */
async function cli(h: ReturnType<typeof harness>, run: Run): Promise<number> {
  return execute(h.context, () => run(h.context));
}

/** Uncommitted changes, ignoring .foundry/ (the apply lock's directory). */
const status = (root: string) =>
  git(root, "status", "--porcelain", "--", ".", ":(exclude).foundry");

describe("add", () => {
  it("adds dataflare to a core app: files restored, stub gone, spec and lock updated, doctor ok", async () => {
    const template = makeTemplate();
    const root = createFixtureApp(template);
    expect(read(root, "apps/web/src/lib/analytics.ts")).toBe(
      FIXTURE_STUBS["analytics.web.lib"],
    );
    expect(exists(root, "packages/analytics")).toBe(false);

    const h = harness({ cwd: root, template });
    const code = await cli(h, (c) =>
      runAdd(c, "dataflare", { yes: true, install: false }),
    );
    expect(h.stderr()).toBe("");
    expect(code).toBe(EXIT.ok);

    expect(read(root, "apps/web/src/lib/analytics.ts")).toBe(
      TEMPLATE_V1["apps/web/src/lib/analytics.ts"]?.replaceAll(
        "@gmacko/",
        "@acme/",
      ),
    );
    expect(read(root, "packages/analytics/src/index.ts")).toBe(
      TEMPLATE_V1["packages/analytics/src/index.ts"],
    );
    expect(read(root, "apps/web/src/providers.tsx")).toContain(
      'import { AnalyticsProvider } from "@acme/analytics";',
    );
    expect(JSON.parse(read(root, "package.json")).dependencies).toHaveProperty(
      "@acme/analytics",
    );

    const spec = parseSpec(read(root, SPEC_FILE));
    expect(spec.analytics.web).toEqual(["dataflare"]);
    const lock = readLock(root);
    expect(Object.keys(lock.capabilities)).toEqual([
      "ai-pack",
      "analytics",
      "analytics.dataflare-web",
      "analytics.web",
      "app.base",
      "provision-script",
    ]);
    expect(lock.capabilities.analytics?.templateRef).toBe(CREATE_REF);
    expect(lock.install).toBe("pending");

    commitAll(root, "add dataflare");
    const report = diagnose(harness({ cwd: root }).context, root);
    expect(report.healthy).toBe(true);
    expect(
      report.capabilities.filter((c) => c.status === "ok").map((c) => c.id),
    ).toContain("analytics");
  });

  it("refuses a dirty tree; --force applies anyway", async () => {
    const template = makeTemplate();
    const root = createFixtureApp(template);
    fs.writeFileSync(path.join(root, "notes.txt"), "wip\n");

    const h = harness({ cwd: root, template });
    expect(
      await cli(h, (c) =>
        runAdd(c, "dataflare", { yes: true, install: false }),
      ),
    ).toBe(EXIT.refused);
    expect(plain(h.stderr())).toContain("uncommitted changes");
    expect(plain(h.stderr())).toContain("--force");
    expect(plain(h.stderr())).not.toContain("    at ");
    expect(parseSpec(read(root, SPEC_FILE)).analytics.web).toEqual([]);

    const forced = harness({ cwd: root, template });
    expect(
      await cli(forced, (c) =>
        runAdd(c, "dataflare", { yes: true, install: false, force: true }),
      ),
    ).toBe(EXIT.ok);
    expect(exists(root, "packages/analytics")).toBe(true);
  });

  it("refuses while another apply holds the lock", async () => {
    const template = makeTemplate();
    const root = createFixtureApp(template);
    const lockPath = path.join(root, ...APPLY_LOCK_FILE.split("/"));
    fs.mkdirSync(path.dirname(lockPath), { recursive: true });
    fs.writeFileSync(
      lockPath,
      JSON.stringify({ pid: 4242, startedAt: "2026-11-22T00:00:00.000Z" }),
    );
    const h = harness({ cwd: root, template });
    expect(
      await cli(h, (c) =>
        runAdd(c, "dataflare", { yes: true, install: false }),
      ),
    ).toBe(EXIT.refused);
    expect(plain(h.stderr())).toContain("another apply is running (pid 4242");
    expect(status(root)).toBe("");
  });

  it("writes nothing when the template cannot be fetched", async () => {
    const template = makeTemplate();
    const root = createFixtureApp(template);
    const before = read(root, LOCK_FILE);
    const h = harness({
      cwd: root,
      template: path.join(template, "does-not-exist.git"),
    });
    expect(
      await cli(h, (c) =>
        runAdd(c, "dataflare", { yes: true, install: false }),
      ),
    ).toBe(EXIT.fetch);
    expect(plain(h.stderr())).toContain("could not fetch template");
    expect(plain(h.stderr())).toContain("Nothing was written");
    expect(status(root)).toBe("");
    expect(read(root, LOCK_FILE)).toBe(before);
  });

  it("a failure mid-apply leaves the lock unchanged and lists written files", async () => {
    const template = makeTemplate();
    const root = createFixtureApp(template);
    const before = read(root, LOCK_FILE);
    const h = harness({
      cwd: root,
      template,
      toolkit: fixtureToolkit({}, { boom: true }),
    });
    expect(
      await cli(h, (c) =>
        runAdd(c, "dataflare", { yes: true, install: false }),
      ),
    ).toBe(EXIT.applyFailed);
    const err = plain(h.stderr());
    expect(err).toContain("injected failure");
    expect(err).toContain("app.lock.json is unchanged");
    expect(err).toContain("Written before the failure");
    expect(err).toContain("  apps/web/src/boom.ts");
    expect(err).toContain("To restore:");
    expect(err).toContain("git clean -fd");
    expect(read(root, LOCK_FILE)).toBe(before);
    expect(parseSpec(read(root, SPEC_FILE)).analytics.web).toEqual([]);
  });

  it("refuses an app on mixed template refs and suggests upgrade; works after upgrade", async () => {
    const template = makeTemplate();
    const root = createFixtureApp(template);
    const lock = JSON.parse(read(root, LOCK_FILE));
    lock.capabilities["app.base"].templateRef = "template-v0.0.9";
    fs.writeFileSync(
      path.join(root, LOCK_FILE),
      `${JSON.stringify(lock, null, 2)}\n`,
    );
    commitAll(root, "mixed");

    const h = harness({ cwd: root, template });
    expect(
      await cli(h, (c) =>
        runAdd(c, "dataflare", { yes: true, install: false }),
      ),
    ).toBe(EXIT.refused);
    expect(plain(h.stderr())).toContain("app.base@template-v0.0.9");
    expect(plain(h.stderr())).toContain("create-gmacko-app upgrade");
    expect(status(root)).toBe("");

    // Same capability versions: upgrade only moves every record to the
    // CLI's ref, and add works again.
    const up = harness({ cwd: root, template });
    expect(
      await cli(up, (c) => runUpgrade(c, { yes: true, install: false })),
    ).toBe(EXIT.ok);
    expect(
      new Set(
        Object.values(readLock(root).capabilities).map((r) => r.templateRef),
      ),
    ).toEqual(new Set(["template-v0.2.0"]));
    commitAll(root, "upgrade");
    const again = harness({ cwd: root, template });
    expect(
      await cli(again, (c) =>
        runAdd(c, "dataflare", { yes: true, install: false }),
      ),
    ).toBe(EXIT.ok);
    expect(readLock(root).capabilities.analytics?.templateRef).toBe(
      "template-v0.2.0",
    );
  });

  it("rejects unknown names and needs --yes without a terminal", async () => {
    const template = makeTemplate();
    const root = createFixtureApp(template);
    const unknown = harness({ cwd: root, template });
    expect(await cli(unknown, (c) => runAdd(c, "kafka", {}))).toBe(
      EXIT.invalid,
    );
    expect(plain(unknown.stderr())).toContain(
      'Unknown capability or feature "kafka"',
    );

    const noTty = harness({ cwd: root, template });
    expect(
      await cli(noTty, (c) => runAdd(c, "dataflare", { install: false })),
    ).toBe(EXIT.cancelled);
    expect(plain(noTty.stderr())).toContain("pass --yes");

    const declined = harness({ cwd: root, template, confirm: false });
    expect(
      await cli(declined, (c) => runAdd(c, "dataflare", { install: false })),
    ).toBe(EXIT.cancelled);
    expect(status(root)).toBe("");
  });

  it("reports an invalid app.spec.json with the field path and rule (exit 2)", async () => {
    const template = makeTemplate();
    const root = createFixtureApp(template);
    const spec = JSON.parse(read(root, SPEC_FILE));
    spec.integrations.email.provider = "pigeon";
    fs.writeFileSync(path.join(root, SPEC_FILE), JSON.stringify(spec));
    const h = harness({ cwd: root, template });
    expect(await cli(h, (c) => runDoctor(c, {}))).toBe(EXIT.invalid);
    expect(plain(h.stderr())).toContain("app.spec.json is invalid");
    expect(plain(h.stderr())).toContain("integrations.email.provider:");

    fs.writeFileSync(path.join(root, LOCK_FILE), "{");
    git(root, "checkout", "--", SPEC_FILE);
    const lockBad = harness({ cwd: root, template });
    expect(await cli(lockBad, (c) => runDoctor(c, {}))).toBe(EXIT.invalid);
    expect(plain(lockBad.stderr())).toContain("app.lock.json is invalid");
    expect(plain(lockBad.stderr())).toContain("[json-syntax]");
  });
});

describe("--plan", () => {
  it("add --plan --json prints the same canonical JSON twice and writes nothing", async () => {
    const template = makeTemplate();
    const root = createFixtureApp(template);
    const outputs: string[] = [];
    for (let i = 0; i < 2; i++) {
      const h = harness({ cwd: root, template });
      expect(
        await cli(h, (c) => runAdd(c, "dataflare", { plan: true, json: true })),
      ).toBe(EXIT.ok);
      outputs.push(h.stdout());
    }
    expect(outputs[0]).toBe(outputs[1]);
    expect(status(root)).toBe("");
    const report = JSON.parse(outputs[0] ?? "");
    const keys = Object.keys(report);
    expect(keys).toEqual(Object.keys(report).sort());
    expect(outputs[0]).toMatchSnapshot();
  });

  it("upgrade --plan --json is stable and writes nothing", async () => {
    const template = makeTemplate();
    const v2 = makeTemplate(TEMPLATE_V2);
    const root = createFixtureApp(
      template,
      coreSpec((s) => {
        s.integrations.stripe = true;
      }),
    );
    const outputs: string[] = [];
    for (let i = 0; i < 2; i++) {
      const h = harness({
        cwd: root,
        template: v2,
        toolkit: fixtureToolkit({ stripe: 2 }),
      });
      expect(
        await cli(h, (c) => runUpgrade(c, { plan: true, json: true })),
      ).toBe(EXIT.ok);
      outputs.push(h.stdout());
    }
    expect(outputs[0]).toBe(outputs[1]);
    const report = JSON.parse(outputs[0] ?? "");
    expect(
      report.plan.decisions
        .filter((d: { op: string }) => d.op !== "noop")
        .map(
          (d: { capability: string; op: string }) => `${d.op} ${d.capability}`,
        ),
    ).toEqual(["upgrade stripe", "upgrade stripe.web"]);
    expect(status(root)).toBe("");
  });
});

describe("doctor", () => {
  it("reports unconfigured Dataflare, install pending, then ok once .env sets it", async () => {
    const template = makeTemplate();
    const root = createFixtureApp(template);
    await cli(harness({ cwd: root, template }), (c) =>
      runAdd(c, "dataflare", { yes: true, install: false }),
    );
    commitAll(root, "add");

    const h = harness({ cwd: root });
    expect(await cli(h, (c) => runDoctor(c, { json: true }))).toBe(EXIT.ok);
    const report = JSON.parse(h.stdout());
    expect(report.install).toBe("pending");
    const dataflare = report.capabilities.find(
      (c: { id: string }) => c.id === "analytics.dataflare-web",
    );
    expect(dataflare.status).toBe("unconfigured");
    expect(dataflare.missingEnv).toContain("VITE_DATAFLARE_PROJECT");

    fs.writeFileSync(
      path.join(root, ".env"),
      "VITE_DATAFLARE_HOST=https://observe.example.com\nVITE_DATAFLARE_PROJECT=demo\n",
    );
    const after = diagnose(harness({ cwd: root }).context, root);
    expect(
      after.capabilities.find((c) => c.id === "analytics.dataflare-web")
        ?.status,
    ).toBe("ok");
  });

  it("reports drift after an owned file is edited and missing for a spec change not applied (exit 1)", async () => {
    const template = makeTemplate();
    const root = createFixtureApp(template);
    fs.appendFileSync(path.join(root, "apps/web/src/main.ts"), "// edit\n");
    fs.rmSync(path.join(root, "scripts/provision.sh"));

    const h = harness({ cwd: root });
    expect(await cli(h, (c) => runDoctor(c, {}))).toBe(EXIT.unhealthy);
    const text = plain(h.stdout());
    expect(text).toMatch(/drifted\s+app\.base/);
    expect(text).toMatch(/changed\s+apps\/web\/src\/main\.ts/);
    expect(text).toMatch(/missing\s+scripts\/provision\.sh/);

    git(root, "checkout", "--", ".");
    const spec = JSON.parse(read(root, SPEC_FILE));
    spec.integrations.stripe = true;
    fs.writeFileSync(path.join(root, SPEC_FILE), JSON.stringify(spec));
    const missing = harness({ cwd: root });
    expect(await cli(missing, (c) => runDoctor(c, { json: true }))).toBe(
      EXIT.unhealthy,
    );
    const statuses = Object.fromEntries(
      JSON.parse(missing.stdout()).capabilities.map(
        (c: { id: string; status: string }) => [c.id, c.status],
      ),
    );
    expect(statuses).toMatchObject({
      stripe: "missing",
      "stripe.web": "missing",
      "app.base": "ok",
    });
  });

  it("reports unknown for a locked capability the spec no longer selects", async () => {
    const template = makeTemplate();
    const root = createFixtureApp(template);
    const spec = JSON.parse(read(root, SPEC_FILE));
    spec.provisionScript = false;
    fs.writeFileSync(path.join(root, SPEC_FILE), JSON.stringify(spec));
    const report = diagnose(harness({ cwd: root }).context, root);
    expect(
      report.capabilities.find((c) => c.id === "provision-script")?.status,
    ).toBe("unknown");
    expect(report.healthy).toBe(true);
  });
});

describe("upgrade", () => {
  it("skips a capability with an edited file and its dependents, shows a diff, upgrades the rest", async () => {
    const template = makeTemplate();
    const v2 = makeTemplate(TEMPLATE_V2);
    const root = createFixtureApp(
      template,
      coreSpec((s) => {
        s.integrations.stripe = true;
        s.analytics.web = ["dataflare"];
      }),
    );
    const edited = read(root, "packages/payments/src/index.ts").replace(
      '"usd"',
      '"eur"',
    );
    fs.writeFileSync(path.join(root, "packages/payments/src/index.ts"), edited);
    commitAll(root, "local edit");

    const h = harness({
      cwd: root,
      template: v2,
      toolkit: fixtureToolkit({ analytics: 2, stripe: 2 }),
    });
    expect(
      await cli(h, (c) => runUpgrade(c, { yes: true, install: false })),
    ).toBe(EXIT.ok);
    const out = plain(h.stdout());
    expect(out).toMatch(/skip\s+stripe .*drifted/);
    expect(out).toMatch(/skip\s+stripe\.web .*dependency-skipped/);
    expect(out).toContain("stripe has local edits and was not upgraded");
    expect(out).toContain("--- a/packages/payments/src/index.ts");
    expect(out).toContain('-export const currency = "usd";');
    expect(out).toContain('+export const currency = "eur";');

    // Skipped: untouched, lock records unchanged.
    expect(read(root, "packages/payments/src/index.ts")).toBe(edited);
    expect(read(root, "apps/web/src/billing.ts")).toBe(
      TEMPLATE_V1["apps/web/src/billing.ts"],
    );
    const lock = readLock(root);
    expect(lock.capabilities.stripe).toMatchObject({
      version: 1,
      templateRef: CREATE_REF,
    });
    expect(lock.capabilities["stripe.web"]?.version).toBe(1);
    // Upgraded together: version, ref and hashes.
    expect(read(root, "packages/analytics/src/index.ts")).toBe(
      TEMPLATE_V2["packages/analytics/src/index.ts"],
    );
    expect(lock.capabilities.analytics).toMatchObject({
      version: 2,
      templateRef: "template-v0.2.0",
    });
  });

  it("honours CREATE_GMACKO_APP_TEMPLATE_REF and refuses an unusable one", async () => {
    const template = makeTemplate();
    const root = createFixtureApp(template);
    const bad = harness({
      cwd: root,
      template,
      env: { CREATE_GMACKO_APP_TEMPLATE_REF: "main" },
    });
    expect(await cli(bad, (c) => runUpgrade(c, { yes: true }))).toBe(
      EXIT.invalid,
    );
    const good = harness({
      cwd: root,
      template,
      env: { CREATE_GMACKO_APP_TEMPLATE_REF: "template-v9.9.9" },
    });
    expect(
      await cli(good, (c) => runUpgrade(c, { yes: true, install: false })),
    ).toBe(EXIT.ok);
    expect(readLock(root).capabilities["app.base"]?.templateRef).toBe(
      "template-v9.9.9",
    );
  });
});

describe("adopt", () => {
  /** A pre-M0a app: no app.spec.json / app.lock.json, a manifest instead. */
  function legacyApp(template: string) {
    const spec = coreSpec((s) => {
      s.integrations.stripe = true;
      s.analytics.web = ["dataflare"];
    });
    const root = createFixtureApp(template, spec);
    const created = readLock(root);
    fs.rmSync(path.join(root, SPEC_FILE));
    fs.rmSync(path.join(root, LOCK_FILE));
    // The scaffolder names the root package after the app.
    const pkg = JSON.parse(read(root, "package.json"));
    pkg.name = "demo-app";
    fs.writeFileSync(
      path.join(root, "package.json"),
      `${JSON.stringify(pkg, null, 2)}\n`,
    );
    fs.writeFileSync(
      path.join(root, "gmacko.integrations.json"),
      `${JSON.stringify(
        {
          preset: "core",
          integrations: {
            sentry: false,
            dataflare: true,
            posthog: false,
            forgegraph: false,
            stripe: true,
            revenuecat: false,
            notifications: false,
            email: { enabled: false, provider: "none" },
            realtime: { enabled: false, provider: "none" },
            storage: { enabled: false, provider: "none" },
          },
          platforms: { web: true, mobile: false },
          scaffoldedAt: "2026-01-01T00:00:00.000Z",
          packageScope: "@acme",
        },
        null,
        2,
      )}\n`,
    );
    commitAll(root, "legacy");
    return { root, spec, created };
  }

  it("infers the spec from gmacko.integrations.json and the tree; writes an unverified lock", async () => {
    const template = makeTemplate();
    const { root, spec } = legacyApp(template);

    const h = harness({ cwd: root, template });
    expect(await cli(h, (c) => runAdopt(c, { yes: true }))).toBe(EXIT.ok);
    const out = plain(h.stdout());
    expect(out).toContain("Draft app.spec.json (inferred)");
    expect(out).toMatch(/integrations\.stripe\s+gmacko\.integrations\.json/);
    expect(out).toMatch(/provisionScript\s+file tree/);
    expect(out).toMatch(/name\s+package\.json/);

    expect(parseSpec(read(root, SPEC_FILE))).toEqual(spec);
    const lock = readLock(root);
    expect(
      Object.values(lock.capabilities).every(
        (r) =>
          r.ownership === "unverified" &&
          Object.keys(r.files).length === 0 &&
          r.templateRef === "template-v0.2.0",
      ),
    ).toBe(true);
    expect(Object.keys(lock.capabilities)).toContain("stripe.web");

    // Managed now: doctor reports unverified ownership and is healthy.
    commitAll(root, "adopt");
    const doctor = harness({ cwd: root });
    expect(await cli(doctor, (c) => runDoctor(c, { json: true }))).toBe(
      EXIT.ok,
    );
    expect(
      JSON.parse(doctor.stdout()).capabilities.every(
        (c: { ownership: string }) => c.ownership === "unverified",
      ),
    ).toBe(true);

    // And it refuses to adopt twice.
    const twice = harness({ cwd: root, template });
    expect(await cli(twice, (c) => runAdopt(c, { yes: true }))).toBe(
      EXIT.notManaged,
    );
  });

  it("--baseline claims only files and regions byte-equal to the rendered template", async () => {
    const template = makeTemplate();
    const { root, created } = legacyApp(template);
    fs.appendFileSync(
      path.join(root, "packages/payments/src/index.ts"),
      "export const tax = 0;\n",
    );
    commitAll(root, "edit");

    const h = harness({ cwd: root, template });
    expect(
      await cli(h, (c) =>
        runAdopt(c, { yes: true, baseline: "template-v0.1.0" }),
      ),
    ).toBe(EXIT.ok);
    const lock = readLock(root);
    expect(lock.capabilities.analytics).toEqual(created.capabilities.analytics);
    expect(lock.capabilities["app.base"]?.ownership).toBe("verified");
    const stripe = lock.capabilities.stripe;
    expect(stripe?.ownership).toBe("unverified");
    expect(Object.keys(stripe?.files ?? {})).toEqual([
      "packages/payments/package.json",
    ]);
    expect(stripe?.regions).toEqual(created.capabilities.stripe?.regions);
    expect(plain(h.stdout())).toMatch(/unverified stripe 2\/3 matching/);
  });

  it("writes nothing when not confirmed", async () => {
    const template = makeTemplate();
    const { root } = legacyApp(template);
    const h = harness({ cwd: root, template, confirm: false });
    expect(await cli(h, (c) => runAdopt(c, {}))).toBe(EXIT.cancelled);
    expect(exists(root, SPEC_FILE)).toBe(false);
    expect(exists(root, LOCK_FILE)).toBe(false);
  });

  it("doctor, add and upgrade offer adopt when app.spec.json is missing", async () => {
    const template = makeTemplate();
    const { root } = legacyApp(template);
    for (const run of [
      (c: CommandContext) => runDoctor(c, {}),
      (c: CommandContext) => runAdd(c, "sentry", { yes: true }),
      (c: CommandContext) => runUpgrade(c, { yes: true }),
    ]) {
      const h = harness({ cwd: root, template, bin: "gmacko" });
      expect(await cli(h, run)).toBe(EXIT.notManaged);
      expect(plain(h.stderr())).toContain("No app.spec.json");
      expect(plain(h.stderr())).toContain("Run `gmacko adopt`");
    }
  });
});
