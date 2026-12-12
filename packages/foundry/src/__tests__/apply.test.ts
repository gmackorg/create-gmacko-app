import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  ApplyError,
  ApplyLockedError,
  acquireApplyLock,
  DirtyTreeError,
  defaultExec,
  type Exec,
  InstallError,
  LOCK_FILE,
  MixedTemplateError,
  PathEscapeError,
  RegionNotFoundError,
  snapshotTree,
} from "../index.js";
import {
  appSpec,
  commitAll,
  createApp,
  git,
  makeTemplate,
  readLock,
  readTree,
  registryOf,
  run,
  TEMPLATE_V1,
  TEMPLATE_V2,
  thrown,
  tmpDir,
  transformTable,
} from "./apply-fixtures.js";

const read = (root: string, rel: string) =>
  fs.readFileSync(path.join(root, ...rel.split("/")), "utf8");
const exists = (root: string, rel: string) =>
  fs.existsSync(path.join(root, ...rel.split("/")));

function freshRoot(): string {
  return path.join(tmpDir("app"), "app");
}

describe("applyPlan create", () => {
  it("prunes unselected capabilities exactly and renames", () => {
    const template = makeTemplate();
    const root = freshRoot();
    const result = run({
      root,
      mode: "create",
      template,
      spec: appSpec({ analytics: false, billing: false }),
    });

    // Owned packages/files gone, stub in place (rendered at the rename phase).
    expect(exists(root, "packages/analytics")).toBe(false);
    expect(exists(root, "packages/billing")).toBe(false);
    expect(read(root, "apps/web/src/lib/analytics.ts")).toContain(
      "restores @acme/analytics",
    );
    // Marker regions keep their markers with an empty body.
    expect(read(root, "apps/web/src/providers.tsx")).toBe(
      `import { Button } from "@acme/ui";
// gmacko:begin analytics
// gmacko:end analytics
// gmacko:begin billing
// gmacko:end billing

export function Providers() {
  return (
    <div>
      {/* gmacko:begin analytics.provider */}
      {/* gmacko:end analytics.provider */}
      <Button />
    </div>
  );
}
`,
    );
    expect(read(root, ".env.example")).toBe(
      "APP_URL=http://localhost:3000\n# gmacko:begin analytics\n# gmacko:end analytics\n",
    );
    expect(read(root, "README.md")).toBe(
      "# Gmacko\n\n<!-- gmacko:begin billing -->\n<!-- gmacko:end billing -->\n",
    );
    // JSON regions are removed, comments and the rest kept.
    const pkg = JSON.parse(read(root, "package.json"));
    expect(pkg.dependencies).toEqual({
      "@gmacko/emulate": "^1.0.0",
      "@acme/ui": "workspace:*",
    });
    expect(Object.keys(pkg.scripts)).toEqual(["dev", "lint"]);
    const wrangler = read(root, "apps/web/wrangler.jsonc");
    expect(wrangler).toContain("// The Worker.");
    expect(wrangler).toContain('"name": "acme-app-web"');
    expect(wrangler).not.toContain("DATAFLARE");
    expect(wrangler).toContain('"OTHER"');
    // Renames: scope, worker name, display name; non-text files untouched.
    expect(read(root, "apps/web/src/main.ts")).toContain('"acme-app-web"');
    expect(read(root, "apps/expo/app.config.ts")).toContain(
      'return "Acme App";',
    );
    expect(read(root, "assets/logo.bin")).toBe(TEMPLATE_V1["assets/logo.bin"]);

    // Lock: only the selected capability, install pending, round-trips.
    expect(Object.keys(result.lock.capabilities)).toEqual(["core"]);
    expect(result.lock.install).toBe("pending");
    expect(readLock(root)).toEqual(result.lock);
    expect(result.lock.capabilities.core?.files).toEqual({
      "apps/web/src/main.ts": expect.stringMatching(/^[0-9a-f]{64}$/),
    });
  });

  it("keeps selected capabilities and records their files and regions", () => {
    const root = freshRoot();
    const result = run({
      root,
      mode: "create",
      template: makeTemplate(),
      spec: appSpec({ billing: true }),
    });
    expect(read(root, "packages/billing/NOTE.md")).toBe(
      "Generated for @acme/billing (create).\n",
    );
    const billing = result.lock.capabilities.billing;
    expect(Object.keys(billing?.files ?? {})).toEqual([
      "packages/billing/NOTE.md",
      "packages/billing/package.json",
      "packages/billing/src/index.ts",
    ]);
    expect(Object.keys(billing?.regions ?? {})).toEqual([
      "marker:README.md#billing",
      "marker:apps/web/src/providers.tsx#billing",
    ]);
    expect(
      Object.keys(result.lock.capabilities.analytics?.regions ?? {}),
    ).toHaveLength(6);
  });

  it("refuses a non-empty target", () => {
    const root = freshRoot();
    fs.mkdirSync(root, { recursive: true });
    fs.writeFileSync(path.join(root, "keep.txt"), "x");
    expect(() =>
      run({ root, mode: "create", template: makeTemplate() }),
    ).toThrow(DirtyTreeError);
  });

  it("is deterministic: the same plan gives identical trees", () => {
    const template = makeTemplate();
    const a = freshRoot();
    const b = freshRoot();
    run({
      root: a,
      mode: "create",
      template,
      spec: appSpec({ billing: true }),
    });
    run({
      root: b,
      mode: "create",
      template,
      spec: appSpec({ billing: true }),
    });
    expect(readTree(a)).toEqual(readTree(b));
    expect(snapshotTree(a)).toEqual(snapshotTree(b));
  });
});

describe("applyPlan add / remove", () => {
  it("add restores files and regions byte-equal to the template and deletes stubs", () => {
    const template = makeTemplate();
    const full = freshRoot();
    run({ root: full, mode: "create", template, spec: appSpec() });

    const root = createApp(template, appSpec({ analytics: false }));
    const result = run({ root, mode: "add", template, spec: appSpec() });
    expect(result.written).toContain("packages/analytics/src/index.ts");
    expect(result.removed).toEqual([]);
    expect(readTree(root)).toEqual(readTree(full));
  });

  it("remove then add round-trips to the same bytes", () => {
    const template = makeTemplate();
    const root = createApp(template, appSpec({ billing: true }));
    const before = readTree(root);

    const removed = run({
      root,
      mode: "remove",
      template,
      spec: appSpec({ analytics: false, billing: true }),
    });
    expect(removed.removed).toContain("packages/analytics");
    expect(exists(root, "packages/analytics")).toBe(false);
    expect(read(root, "apps/web/src/lib/analytics.ts")).toContain(
      "Analytics is off",
    );
    expect(removed.lock.capabilities.analytics).toBeUndefined();
    commitAll(root, "remove analytics");

    run({ root, mode: "add", template, spec: appSpec({ billing: true }) });
    expect(readTree(root)).toEqual(before);
  }, 30_000);

  it("renders incoming content before inserting and leaves unrelated @gmacko/ text alone", () => {
    const template = makeTemplate();
    const root = createApp(template, appSpec({ analytics: false }));
    const providers = read(root, "apps/web/src/providers.tsx").replace(
      "export function Providers",
      "// Ported from @gmacko/legacy-shell and gmacko-web.\nexport function Providers",
    );
    fs.writeFileSync(path.join(root, "apps/web/src/providers.tsx"), providers);
    commitAll(root, "user edit");

    run({ root, mode: "add", template, spec: appSpec() });
    const after = read(root, "apps/web/src/providers.tsx");
    expect(after).toContain(
      "// Ported from @gmacko/legacy-shell and gmacko-web.",
    );
    expect(after).toContain(
      'import { AnalyticsProvider } from "@acme/analytics";',
    );
    expect(after).not.toContain('from "@gmacko/analytics"');
    expect(read(root, "packages/analytics/package.json")).toContain(
      "@acme/analytics",
    );
  });

  it("refuses add when installed capabilities come from another template ref", () => {
    const template = makeTemplate();
    const root = createApp(template, appSpec({ analytics: false }));
    const lockBefore = read(root, LOCK_FILE);
    const error = thrown(
      () =>
        run({
          root,
          mode: "add",
          template,
          spec: appSpec(),
          templateRef: "template-v0.4.0",
        }),
      MixedTemplateError,
    );
    expect(error.laggards).toEqual(["core@template-v0.3.0"]);
    expect(error.message).toContain("upgrade");
    expect(read(root, LOCK_FILE)).toBe(lockBefore);
    expect(exists(root, "packages/analytics")).toBe(false);
  });

  it("refuses symlinks that resolve outside the app before writing", () => {
    const template = makeTemplate();
    const root = createApp(template, appSpec({ analytics: false }));
    const outside = tmpDir("outside");
    fs.writeFileSync(path.join(outside, "analytics.ts"), "outside\n");
    fs.rmSync(path.join(root, "apps/web/src/lib"), { recursive: true });
    fs.symlinkSync(outside, path.join(root, "apps/web/src/lib"));
    commitAll(root, "symlink");

    expect(() => run({ root, mode: "add", template, spec: appSpec() })).toThrow(
      PathEscapeError,
    );
    expect(read(outside, "analytics.ts")).toBe("outside\n");
    expect(exists(root, "packages/analytics")).toBe(false);
    expect(git(root, "status", "--porcelain")).toBe("");
  });

  it("raises RegionNotFoundError before writing when a marker is gone", () => {
    const template = makeTemplate();
    const root = createApp(template, appSpec({ analytics: false }));
    fs.writeFileSync(
      path.join(root, ".env.example"),
      "APP_URL=http://localhost:3000\n",
    );
    commitAll(root, "drop markers");
    expect(() => run({ root, mode: "add", template, spec: appSpec() })).toThrow(
      RegionNotFoundError,
    );
    expect(git(root, "status", "--porcelain")).toBe("");
  });
});

describe("applyPlan upgrade", () => {
  it("skips a capability with an edited file and upgrades the rest", () => {
    const v1 = makeTemplate();
    const v2 = makeTemplate(TEMPLATE_V2);
    const root = createApp(v1, appSpec({ billing: true }));
    const edited = "export const track = (e: string) => `${e}!`;\n";
    fs.writeFileSync(
      path.join(root, "packages/analytics/src/index.ts"),
      edited,
    );
    commitAll(root, "edit analytics");

    const result = run({
      root,
      mode: "upgrade",
      template: v2,
      spec: appSpec({ billing: true }),
      registry: registryOf({ analytics: 2, billing: 2 }),
      templateRef: "template-v0.4.0",
    });
    expect(result.skipped.map((d) => [d.capability, d.reason])).toEqual([
      ["analytics", "drifted"],
    ]);
    expect(read(root, "packages/analytics/src/index.ts")).toBe(edited);
    expect(read(root, "packages/billing/src/index.ts")).toBe(
      TEMPLATE_V2["packages/billing/src/index.ts"],
    );
    expect(read(root, "README.md")).toContain("with teams");
    expect(read(root, "packages/billing/NOTE.md")).toBe(
      "Generated for @acme/billing (upgrade).\n",
    );
    expect(result.lock.capabilities.analytics?.version).toBe(1);
    expect(result.lock.capabilities.analytics?.templateRef).toBe(
      "template-v0.3.0",
    );
    expect(result.lock.capabilities.billing).toMatchObject({
      version: 2,
      templateRef: "template-v0.4.0",
    });
  });

  it("skips a capability with an edited region and leaves it intact", () => {
    const v1 = makeTemplate();
    const v2 = makeTemplate(TEMPLATE_V2);
    const root = createApp(v1, appSpec({ billing: true }));
    const readme = read(root, "README.md").replace(
      "Billing runs on Stripe",
      "Billing runs on Paddle",
    );
    fs.writeFileSync(path.join(root, "README.md"), readme);
    commitAll(root, "edit region");

    const result = run({
      root,
      mode: "upgrade",
      template: v2,
      spec: appSpec({ billing: true }),
      registry: registryOf({ analytics: 2, billing: 2 }),
      templateRef: "template-v0.4.0",
    });
    expect(result.skipped.map((d) => d.capability)).toEqual(["billing"]);
    expect(read(root, "README.md")).toBe(readme);
    expect(read(root, "packages/billing/src/index.ts")).toBe(
      TEMPLATE_V1["packages/billing/src/index.ts"],
    );
    expect(read(root, "packages/analytics/src/index.ts")).toBe(
      TEMPLATE_V2["packages/analytics/src/index.ts"],
    );
  });

  it("re-records unchanged, intact capabilities at the new ref; drifted ones keep theirs", () => {
    const v1 = makeTemplate();
    const root = createApp(v1, appSpec({ billing: true }));
    fs.writeFileSync(
      path.join(root, "packages/analytics/src/index.ts"),
      "export const edited = true;\n",
    );
    commitAll(root, "edit analytics");
    const before = readLock(root);

    // Same versions: nothing to write, only refs to move.
    const result = run({
      root,
      mode: "upgrade",
      template: v1,
      spec: appSpec({ billing: true }),
      templateRef: "template-v0.4.0",
    });
    expect(result.written).toEqual([LOCK_FILE]);
    const refs = Object.fromEntries(
      Object.entries(result.lock.capabilities).map(([id, r]) => [
        id,
        r.templateRef,
      ]),
    );
    expect(refs).toEqual({
      analytics: "template-v0.3.0",
      billing: "template-v0.4.0",
      core: "template-v0.4.0",
    });
    expect(result.lock.capabilities.billing?.files).toEqual(
      before?.capabilities.billing?.files,
    );

    // Nothing left to move: a second upgrade writes nothing.
    commitAll(root, "upgrade");
    const again = run({
      root,
      mode: "upgrade",
      template: v1,
      spec: appSpec({ billing: true }),
      templateRef: "template-v0.4.0",
    });
    expect(again.written).toEqual([]);
  });
});

describe("applyPlan gates", () => {
  it("refuses a dirty tree; force applies anyway", () => {
    const template = makeTemplate();
    const root = createApp(template, appSpec({ analytics: false }));
    fs.writeFileSync(path.join(root, "scratch.txt"), "wip\n");
    expect(() => run({ root, mode: "add", template, spec: appSpec() })).toThrow(
      DirtyTreeError,
    );
    expect(exists(root, "packages/analytics")).toBe(false);

    const logs: string[] = [];
    run({
      root,
      mode: "add",
      template,
      spec: appSpec(),
      force: true,
      log: (m) => logs.push(m),
    });
    expect(exists(root, "packages/analytics")).toBe(true);
    expect(logs.some((m) => m.includes("force"))).toBe(true);
  });

  it("refuses a concurrent apply while the lock is held and releases it after", () => {
    const template = makeTemplate();
    const root = createApp(template, appSpec({ analytics: false }));
    const release = acquireApplyLock(root);
    const error = thrown(
      () => run({ root, mode: "add", template, spec: appSpec() }),
      ApplyLockedError,
    );
    expect(error.pid).toBe(process.pid);
    expect(error.message).toMatch(/remove .*apply\.lock/);
    release();

    run({ root, mode: "add", template, spec: appSpec() });
    expect(exists(root, ".foundry/apply.lock")).toBe(false);
    expect(exists(root, ".foundry")).toBe(false);
  });

  it("a failure mid-content leaves the lock unchanged and says how to restore", () => {
    const template = makeTemplate();
    const root = createApp(template, appSpec());
    const lockBefore = read(root, LOCK_FILE);
    const transforms = transformTable({
      "billing-note": {
        name: "billing-note",
        phase: "content",
        run() {
          throw new Error("injected failure");
        },
      },
    });
    const error = thrown(
      () =>
        run({
          root,
          mode: "add",
          template,
          spec: appSpec({ billing: true }),
          transforms,
        }),
      ApplyError,
    );
    const applyError = error;
    expect(applyError.message).toContain("content/billing/billing-note");
    expect(applyError.writtenFiles).toEqual(
      expect.arrayContaining([
        "README.md",
        "apps/web/src/providers.tsx",
        "packages/billing/src/index.ts",
      ]),
    );
    expect(read(root, LOCK_FILE)).toBe(lockBefore);
    expect(exists(root, ".foundry/apply.lock")).toBe(false);
    expect(applyError.restoreHint).toContain("git restore --source=HEAD --");
    expect(applyError.restoreHint).toContain("git clean -fd --");

    execFileSync("sh", ["-c", applyError.restoreHint]);
    expect(git(root, "status", "--porcelain")).toBe("");
  });

  it("stops before the lock when install fails", () => {
    const template = makeTemplate();
    const root = createApp(template, appSpec({ analytics: false }));
    const lockBefore = read(root, LOCK_FILE);
    const exec: Exec = (file, args, options) => {
      if (file === "pnpm") {
        const failure = new Error("Command failed: pnpm install");
        Object.assign(failure, { stdout: "resolving\nERR_PNPM_FETCH_404\n" });
        throw failure;
      }
      return defaultExec(file, args, options);
    };
    const error = thrown(
      () =>
        run({
          root,
          mode: "add",
          template,
          spec: appSpec(),
          install: true,
          exec,
        }),
      InstallError,
    );
    expect(error.outputTail).toContain("ERR_PNPM_FETCH_404");
    expect(read(root, LOCK_FILE)).toBe(lockBefore);
  });

  it("runs install then a frozen offline check, and records done", () => {
    const template = makeTemplate();
    const calls: string[] = [];
    const exec: Exec = (file, args, options) => {
      if (file === "pnpm") {
        calls.push(`${file} ${args.join(" ")}`);
        return "";
      }
      return defaultExec(file, args, options);
    };
    const root = freshRoot();
    const result = run({ root, mode: "create", template, install: true, exec });
    expect(calls).toEqual([
      "pnpm install --no-frozen-lockfile",
      "pnpm install --frozen-lockfile --offline",
    ]);
    expect(result.lock.install).toBe("done");
  });

  it("install: false records pending", () => {
    const template = makeTemplate();
    const root = createApp(template, appSpec({ analytics: false }));
    const result = run({ root, mode: "add", template, spec: appSpec() });
    expect(result.lock.install).toBe("pending");
    expect(readLock(root)?.install).toBe("pending");
  });

  it("refuses an add plan that would also upgrade", () => {
    const template = makeTemplate(TEMPLATE_V2);
    const root = createApp(makeTemplate(), appSpec({ analytics: false }));
    expect(() =>
      run({
        root,
        mode: "add",
        template,
        spec: appSpec({ analytics: true, billing: false }),
        registry: registryOf({ analytics: 1 }),
      }),
    ).not.toThrow();
    commitAll(root, "add");
    expect(() =>
      run({
        root,
        mode: "add",
        template,
        spec: appSpec({ billing: true }),
        registry: registryOf({ analytics: 2 }),
      }),
    ).toThrow(/run upgrade/);
  });
});
