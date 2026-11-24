/**
 * `create` as create-gmacko-app runs it: prune or not, stubs that need
 * their host, regions in files another capability removed, the hook before
 * install and an install that fails after the app is written.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  ApplyError,
  type ApplyResult,
  type AppSpec,
  applyPlan,
  type CapabilityDefinition,
  type Exec,
  gitRefOf,
  InstallError,
  LOCK_FILE,
  reconcile,
  resolve,
  snapshotForPlan,
  type TransformDefinition,
  templateDigest,
  validateRegistry,
} from "../index.js";
import {
  commitAll,
  readLock,
  readTree,
  thrown,
  tmpDir,
  writeTree,
} from "./apply-fixtures.js";
import { type SpecInput, spec } from "./fixtures.js";

const TEMPLATE = {
  "package.json": `{
  "name": "create-gmacko-app",
  "private": true
}
`,
  "portless.json": `{
  "name": "gmacko",
  "apps": {
    "apps/web": {
      "name": "gmacko",
      "script": "dev:portless"
    }
  }
}
`,
  "apps/web/package.json": `{
  "name": "@gmacko/web",
  "dependencies": {
    "@gmacko/analytics": "workspace:*"
  }
}
`,
  "apps/web/src/main.ts": `export const dev = "https://gmacko.localhost";
`,
  "apps/web/src/lib/analytics.ts": `export { track } from "@gmacko/analytics";
`,
  "packages/analytics/package.json": `{ "name": "@gmacko/analytics" }
`,
  "docs/guide.md": `Run portless gmacko.
`,
};

const STUBS = {
  "analytics-noop": `export const track = (_event: string): void => {};
`,
};

/** Writes which capabilities the app holds, so a test can read it. */
const HOLDS_PROBE: TransformDefinition = {
  name: "holds-probe",
  phase: "content",
  run(ctx) {
    ctx.app.writeText(
      "holds.json",
      `${JSON.stringify({
        analytics: ctx.holds("analytics"),
        "analytics.web": ctx.holds("analytics.web"),
        web: ctx.holds("web"),
      })}\n`,
    );
  },
};

/** Like platform.web's shell: whatever is left of apps/web goes with it. */
const WEB_SHELL: TransformDefinition = {
  name: "web-shell",
  phase: "content",
  run(ctx) {
    if (ctx.mode === "remove" && ctx.app.exists("apps/web")) {
      ctx.app.remove("apps/web");
    }
  },
};

const CAPABILITIES: CapabilityDefinition[] = [
  {
    id: "analytics",
    version: 1,
    description: "The analytics package",
    when: { path: "analytics.web", contains: "acme" },
    packages: ["packages/analytics"],
    absent: { retainUnlessPruned: true },
  },
  {
    id: "analytics.web",
    version: 1,
    description: "The web app's analytics facade",
    when: {
      allOf: [
        { path: "analytics.web", contains: "acme" },
        { path: "platforms.web", equals: true },
      ],
    },
    requires: [{ target: "analytics" }, { target: "web" }],
    files: ["apps/web/src/lib/analytics.ts"],
    regions: [
      {
        kind: "json",
        file: "apps/web/package.json",
        pointer: "/dependencies/@gmacko~1analytics",
      },
    ],
    absent: {
      retainUnlessPruned: true,
      stubs: [
        { path: "apps/web/src/lib/analytics.ts", stub: "analytics-noop" },
      ],
    },
  },
  {
    id: "core",
    version: 1,
    description: "Always there",
    transforms: ["holds-probe"],
  },
  {
    id: "web",
    version: 1,
    description: "The web app",
    when: { path: "platforms.web", equals: true },
    files: ["apps/web/src/main.ts"],
    regions: [
      { kind: "json", file: "portless.json", pointer: "/apps/apps~1web" },
    ],
    transforms: ["web-shell"],
  },
];

const registry = validateRegistry(
  { capabilities: CAPABILITIES, stubs: STUBS },
  ["holds-probe", "web-shell"],
);
const transforms = new Map([
  [HOLDS_PROBE.name, HOLDS_PROBE],
  [WEB_SHELL.name, WEB_SHELL],
]);

interface CreateOptions {
  readonly spec: AppSpec;
  readonly prune?: boolean;
  readonly install?: boolean;
  readonly exec?: Exec;
  readonly beforeInstall?: (root: string) => void;
  readonly transforms?: ReadonlyMap<string, TransformDefinition>;
}

interface CreatedApp {
  readonly root: string;
  readonly result: ApplyResult;
}

function create(options: CreateOptions): CreatedApp {
  const template = tmpDir("create-template");
  writeTree(template, TEMPLATE);
  const root = path.join(tmpDir("create-app"), "app");
  const desired = resolve(options.spec, registry);
  const result = applyPlan({
    root,
    mode: "create",
    spec: options.spec,
    desired,
    plan: reconcile(desired, null, { files: {}, regions: {} }),
    lock: null,
    registry,
    transforms: options.transforms ?? transforms,
    stubs: STUBS,
    source: { kind: "local", dir: template },
    templateRef: "template-v0.3.0",
    cliVersion: "0.3.0",
    install: options.install ?? false,
    prune: options.prune,
    exec: options.exec,
    beforeInstall:
      options.beforeInstall === undefined
        ? undefined
        : () => options.beforeInstall?.(root),
  });
  return { root, result };
}

const noAnalytics = (edit?: (draft: SpecInput) => void) =>
  spec((s) => {
    s.analytics = { web: [], native: [] };
    edit?.(s);
  });

const read = (root: string, rel: string) =>
  fs.readFileSync(path.join(root, rel), "utf8");
const exists = (root: string, rel: string) =>
  fs.existsSync(path.join(root, rel));

describe("create: prune", () => {
  it("a pruning create removes the absent integration and leaves its stub", () => {
    const { root, result } = create({ spec: noAnalytics() });
    expect(exists(root, "packages/analytics")).toBe(false);
    // An emptied parent directory goes too.
    expect(exists(root, "packages")).toBe(false);
    expect(read(root, "apps/web/src/lib/analytics.ts")).toBe(
      STUBS["analytics-noop"],
    );
    // The only dependency went, so the (empty) map goes as well.
    expect(JSON.parse(read(root, "apps/web/package.json"))).toEqual({
      name: "@acme/web",
    });
    expect(JSON.parse(read(root, "holds.json"))).toEqual({
      analytics: false,
      "analytics.web": false,
      web: true,
    });
    expect(Object.keys(result.lock.capabilities)).toEqual(["core", "web"]);
  });

  it("without prune the integration stays as the template has it, locked as retained", () => {
    const { root, result } = create({ spec: noAnalytics(), prune: false });
    expect(read(root, "packages/analytics/package.json")).toBe(
      '{ "name": "@acme/analytics" }\n',
    );
    expect(read(root, "apps/web/src/lib/analytics.ts")).toBe(
      'export { track } from "@acme/analytics";\n',
    );
    expect(
      JSON.parse(read(root, "apps/web/package.json")).dependencies,
    ).toEqual({ "@acme/analytics": "workspace:*" });
    expect(JSON.parse(read(root, "holds.json"))).toEqual({
      analytics: true,
      "analytics.web": true,
      web: true,
    });
    const { capabilities } = result.lock;
    expect(Object.keys(capabilities)).toEqual([
      "analytics",
      "analytics.web",
      "core",
      "web",
    ]);
    expect(capabilities.analytics?.retained).toBe(true);
    expect(capabilities["analytics.web"]?.retained).toBe(true);
    expect(capabilities.web?.retained).toBeUndefined();
    // Owned with hashes, like any capability the engine wrote.
    expect(Object.keys(capabilities.analytics?.files ?? {})).toEqual([
      "packages/analytics/package.json",
    ]);
    expect(Object.keys(capabilities["analytics.web"]?.regions ?? {})).toEqual([
      "json:apps/web/package.json#/dependencies/@gmacko~1analytics",
    ]);
  });

  it("does not retain an integration whose host goes (no web app)", () => {
    const { root, result } = create({
      spec: noAnalytics((s) => {
        s.platforms.web = false;
      }),
      prune: false,
    });
    expect(Object.keys(result.lock.capabilities)).toEqual([
      "analytics",
      "core",
    ]);
    expect(exists(root, "packages/analytics/package.json")).toBe(true);
    expect(exists(root, "apps/web")).toBe(false);
  });

  it("prune: false changes nothing for a capability that is selected", () => {
    const withAnalytics = spec((s) => {
      s.analytics = { web: ["acme"], native: [] };
    });
    const pruned = readTree(create({ spec: withAnalytics }).root);
    const kept = readTree(create({ spec: withAnalytics, prune: false }).root);
    expect(kept).toEqual(pruned);
  });
});

describe("retained capabilities after create", () => {
  function update(root: string, appSpec: AppSpec, template: string) {
    const lock = readLock(root);
    const desired = resolve(appSpec, registry);
    const plan = reconcile(
      desired,
      lock,
      snapshotForPlan({ root, spec: appSpec, registry, stubs: STUBS, lock }),
    );
    return {
      plan,
      result: applyPlan({
        root,
        mode: "add",
        spec: appSpec,
        desired,
        plan,
        lock,
        registry,
        transforms,
        stubs: STUBS,
        source: { kind: "local", dir: template },
        templateRef: "template-v0.3.0",
        cliVersion: "0.3.0",
        install: false,
      }),
    };
  }

  it("stay while unselected, and an add claims them without rewriting files", () => {
    const template = tmpDir("create-template");
    writeTree(template, TEMPLATE);
    const root = path.join(tmpDir("create-app"), "app");
    const off = noAnalytics();
    const desiredOff = resolve(off, registry);
    applyPlan({
      root,
      mode: "create",
      spec: off,
      desired: desiredOff,
      plan: reconcile(desiredOff, null, { files: {}, regions: {} }),
      lock: null,
      registry,
      transforms,
      stubs: STUBS,
      source: { kind: "local", dir: template },
      templateRef: "template-v0.3.0",
      cliVersion: "0.3.0",
      install: false,
      prune: false,
    });
    commitAll(root, "create");
    const before = readTree(root);

    // Unselected and retained: nothing to remove.
    const lock = readLock(root);
    const idle = reconcile(
      desiredOff,
      lock,
      snapshotForPlan({ root, spec: off, registry, stubs: STUBS, lock }),
    );
    expect(
      idle.decisions.find((d) => d.capability === "analytics"),
    ).toMatchObject({ op: "noop", detail: "retained" });

    const on = spec((s) => {
      s.analytics = { web: ["acme"], native: [] };
    });
    const { plan, result } = update(root, on, template);
    expect(
      plan.decisions
        .filter((d) => d.detail === "claims retained")
        .map((d) => d.capability),
    ).toEqual(["analytics", "analytics.web"]);
    expect(result.written).toEqual([LOCK_FILE, "holds.json"].sort());
    const after = readTree(root);
    for (const file of Object.keys(before)) {
      if (file === LOCK_FILE || file === "holds.json") continue;
      expect(after[file], file).toBe(before[file]);
    }
    expect(result.lock.capabilities.analytics?.retained).toBeUndefined();
    expect(result.lock.capabilities.analytics?.files).toEqual(
      lock?.capabilities.analytics?.files,
    );
  });
});

describe("create: the host goes", () => {
  it("writes no stub into a removed host and skips regions in its files", () => {
    const { root } = create({
      spec: noAnalytics((s) => {
        s.platforms.web = false;
      }),
    });
    expect(exists(root, "apps/web")).toBe(false);
    expect(exists(root, "apps")).toBe(false);
    // An emptied JSON object collapses the way a serializer writes it.
    expect(read(root, "portless.json")).toBe(
      '{\n  "name": "acme-app",\n  "apps": {}\n}\n',
    );
  });
});

describe("create: regions survive transforms", () => {
  it("fails at the transform that drops a kept capability's region", () => {
    // A transform that regenerates a shared file without the web region.
    const clobber: TransformDefinition = {
      name: "holds-probe",
      phase: "content",
      run(ctx) {
        ctx.app.writeText("portless.json", '{ "name": "gmacko" }\n');
      },
    };
    const error = thrown(
      () =>
        create({
          spec: noAnalytics(),
          transforms: new Map([
            [clobber.name, clobber],
            [WEB_SHELL.name, WEB_SHELL],
          ]),
        }),
      ApplyError,
    );
    expect(error.message).toContain("content/core/holds-probe");
    expect(error.message).toContain("json:portless.json#/apps/apps~1web");
    expect(error.message).toContain("web is kept");
  });
});

describe("create: names", () => {
  it("renames the dev host, the root package and portless", () => {
    const { root } = create({ spec: noAnalytics() });
    expect(read(root, "apps/web/src/main.ts")).toBe(
      'export const dev = "https://acme-app.localhost";\n',
    );
    expect(read(root, "docs/guide.md")).toBe("Run portless acme-app.\n");
    expect(JSON.parse(read(root, "package.json")).name).toBe("acme-app");
  });
});

describe("create: install", () => {
  it("runs beforeInstall after every write and before install and the lock", () => {
    const order: string[] = [];
    const exec: Exec = (file, args) => {
      order.push(`${file} ${args.join(" ")}`);
      return "";
    };
    const { root } = create({
      spec: noAnalytics(),
      install: true,
      exec,
      beforeInstall: (appRoot) => {
        order.push("beforeInstall");
        expect(exists(appRoot, "holds.json")).toBe(true);
        expect(exists(appRoot, LOCK_FILE)).toBe(false);
      },
    });
    expect(order).toEqual([
      "beforeInstall",
      "pnpm install --no-frozen-lockfile",
      "pnpm install --frozen-lockfile --offline",
    ]);
    expect(readLock(root)?.install).toBe("done");
  });

  it("an install failure at create still leaves the lock, with install pending", () => {
    const exec: Exec = () => {
      throw Object.assign(new Error("Command failed: pnpm install"), {
        stdout: "ERR_PNPM_FETCH_404\n",
      });
    };
    const template = tmpDir("create-template");
    writeTree(template, TEMPLATE);
    const root = path.join(tmpDir("create-app"), "app");
    const appSpec = noAnalytics();
    const desired = resolve(appSpec, registry);
    const error = thrown(
      () =>
        applyPlan({
          root,
          mode: "create",
          spec: appSpec,
          desired,
          plan: reconcile(desired, null, { files: {}, regions: {} }),
          lock: null,
          registry,
          transforms,
          stubs: STUBS,
          source: { kind: "local", dir: template },
          templateRef: "template-v0.3.0",
          cliVersion: "0.3.0",
          install: true,
          exec,
        }),
      InstallError,
    );
    expect(error.lockWritten).toBe(true);
    expect(error.outputTail).toContain("ERR_PNPM_FETCH_404");
    expect(readLock(root)?.install).toBe("pending");
  });
});

describe("template refs", () => {
  it("digests a local template by content, skipping build and VCS output", () => {
    const a = tmpDir("digest");
    writeTree(a, TEMPLATE);
    const before = templateDigest(a);
    writeTree(a, {
      "node_modules/x/index.js": "x",
      ".wrangler/state/db": "x",
      "apps/web/.turbo/log": "x",
    });
    expect(templateDigest(a)).toBe(before);
    writeTree(a, { "docs/guide.md": "changed\n" });
    expect(templateDigest(a)).not.toBe(before);
  });

  it("clones git:<ref> as <ref> and a template tag as itself", () => {
    expect(gitRefOf("git:main")).toBe("main");
    expect(gitRefOf("template-v0.3.0")).toBe("template-v0.3.0");
  });
});
