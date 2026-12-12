import { describe, expect, it } from "vitest";
import {
  APP_SCOPE,
  type CapabilityDefinition,
  type DesiredState,
  PHASES,
  type Plan,
  reconcile,
  resolve,
  type TreeSnapshot,
} from "../index.js";
import { hashOf, locked, lockOf, registryOf, spec } from "./fixtures.js";

const cap = (
  id: string,
  version: number,
  extra: Partial<CapabilityDefinition> = {},
): CapabilityDefinition => ({
  id,
  version,
  description: `${id} capability`,
  ...extra,
});

/** b is required by a at version 2. */
function desiredWith(versions: {
  a: number;
  b: number;
  extraA?: Partial<CapabilityDefinition>;
}): DesiredState {
  return resolve(
    spec(),
    registryOf([
      cap("a", versions.a, {
        files: ["apps/web/src/a.ts"],
        requires: [{ target: "b", minVersion: Math.min(versions.b, 2) }],
        ...versions.extraA,
      }),
      cap("b", versions.b, {
        files: ["apps/web/src/b.ts"],
        regions: [{ kind: "marker", file: "apps/web/src/main.ts", id: "b" }],
      }),
    ]),
  );
}

const B_REGION = "marker:apps/web/src/main.ts#b";
const emptyTree: TreeSnapshot = { files: {}, regions: {} };

const cleanLock = (
  aVersion: number,
  bVersion: number,
  install: "done" | "pending" = "done",
) =>
  lockOf(
    {
      a: locked(aVersion, { "apps/web/src/a.ts": hashOf("a") }),
      b: locked(
        bVersion,
        { "apps/web/src/b.ts": hashOf("b") },
        { regions: { [B_REGION]: hashOf("b-region") } },
      ),
    },
    install,
  );

const cleanTree: TreeSnapshot = {
  files: { "apps/web/src/a.ts": hashOf("a"), "apps/web/src/b.ts": hashOf("b") },
  regions: { [B_REGION]: hashOf("b-region") },
};

const compact = (plan: Plan) =>
  plan.ops.map(
    (o) =>
      `${o.phase} ${o.capability} ${o.op}${o.path ? ` ${o.path}` : ""}${o.reason ? ` (${o.reason})` : ""}`,
  );
const decisionOf = (plan: Plan, id: string) =>
  plan.decisions.find((d) => d.capability === id);

describe("reconcile", () => {
  it("plans a create: fetch, structure, content, renames, install, lock in that order", () => {
    const plan = reconcile(desiredWith({ a: 1, b: 1 }), null, emptyTree);
    expect(plan.mode).toBe("create");
    expect(compact(plan)).toEqual([
      "fetch a add",
      "fetch b add",
      "structure a add apps/web/src/a.ts",
      "structure b add apps/web/src/b.ts",
      `content b add ${B_REGION}`,
      `renames ${APP_SCOPE} add`,
      `install ${APP_SCOPE} add`,
      `lock ${APP_SCOPE} add`,
      "lock a add",
      "lock b add",
    ]);
  });

  it("plans nothing but noops when lock, tree and desired agree", () => {
    const plan = reconcile(
      desiredWith({ a: 1, b: 1 }),
      cleanLock(1, 1),
      cleanTree,
    );
    expect(plan.mode).toBe("update");
    expect(compact(plan)).toEqual(["lock a noop", "lock b noop"]);
    expect(plan.drift).toEqual([]);
  });

  it("re-runs install when the lock says it is pending", () => {
    const plan = reconcile(
      desiredWith({ a: 1, b: 1 }),
      cleanLock(1, 1, "pending"),
      cleanTree,
    );
    expect(compact(plan)).toContain(`install ${APP_SCOPE} add`);
    expect(compact(plan)).not.toContain(`lock ${APP_SCOPE} upgrade`);
  });

  it("adds a newly selected capability and leaves the others alone", () => {
    const lock = lockOf({ b: cleanLock(1, 1).capabilities.b ?? locked(1, {}) });
    const plan = reconcile(desiredWith({ a: 1, b: 1 }), lock, {
      files: { "apps/web/src/b.ts": hashOf("b") },
      regions: { [B_REGION]: hashOf("b-region") },
    });
    expect(compact(plan)).toEqual([
      "fetch a add",
      "structure a add apps/web/src/a.ts",
      `install ${APP_SCOPE} add`,
      `lock ${APP_SCOPE} upgrade`,
      "lock a add",
      "lock b noop",
    ]);
  });

  it("removes a capability that is no longer desired", () => {
    const lock = lockOf({
      ...cleanLock(1, 1).capabilities,
      legacy: locked(
        3,
        { "packages/legacy/index.ts": hashOf("l") },
        { regions: { "json:package.json#/scripts/legacy": hashOf("s") } },
      ),
    });
    const plan = reconcile(desiredWith({ a: 1, b: 1 }), lock, {
      files: { ...cleanTree.files, "packages/legacy/index.ts": hashOf("l") },
      regions: {
        ...cleanTree.regions,
        "json:package.json#/scripts/legacy": hashOf("s"),
      },
    });
    expect(compact(plan)).toEqual([
      "structure legacy remove packages/legacy/index.ts",
      "content legacy remove json:package.json#/scripts/legacy",
      `install ${APP_SCOPE} add`,
      `lock ${APP_SCOPE} upgrade`,
      "lock a noop",
      "lock b noop",
      "lock legacy remove",
    ]);
    expect(decisionOf(plan, "legacy")).toEqual({
      capability: "legacy",
      op: "remove",
      from: 3,
      to: null,
    });
  });

  it("upgrades atomically: kept paths upgrade, new paths add, dropped paths remove", () => {
    const desired = resolve(
      spec(),
      registryOf([
        cap("b", 2, { files: ["apps/web/src/b.ts", "apps/web/src/b2.ts"] }),
      ]),
    );
    const plan = reconcile(
      desired,
      lockOf({ b: cleanLock(1, 1).capabilities.b ?? locked(1, {}) }),
      cleanTree,
    );
    expect(compact(plan)).toEqual([
      "fetch b upgrade",
      "structure b upgrade apps/web/src/b.ts",
      "structure b add apps/web/src/b2.ts",
      `content b remove ${B_REGION}`,
      `install ${APP_SCOPE} add`,
      `lock ${APP_SCOPE} upgrade`,
      "lock b upgrade",
    ]);
  });

  it("detects drift per capability from tree hashes vs lock hashes", () => {
    const plan = reconcile(desiredWith({ a: 1, b: 1 }), cleanLock(1, 1), {
      files: { "apps/web/src/a.ts": hashOf("a") },
      regions: { [B_REGION]: hashOf("edited") },
    });
    expect(plan.drift).toEqual([
      {
        capability: "b",
        ownership: "verified",
        entries: [
          { path: "apps/web/src/b.ts", expected: hashOf("b"), actual: null },
          {
            path: B_REGION,
            expected: hashOf("b-region"),
            actual: hashOf("edited"),
          },
        ],
      },
    ]);
    // Same version: drift is reported, nothing is replaced.
    expect(compact(plan)).toEqual(["lock a noop", "lock b noop"]);
  });

  it("skips a drifted upgrade and everything that needs its new version", () => {
    const plan = reconcile(desiredWith({ a: 2, b: 2 }), cleanLock(1, 1), {
      ...cleanTree,
      files: { ...cleanTree.files, "apps/web/src/b.ts": hashOf("user edit") },
    });
    expect(decisionOf(plan, "b")).toEqual({
      capability: "b",
      op: "skip",
      from: 1,
      to: 2,
      reason: "drifted",
    });
    expect(decisionOf(plan, "a")).toMatchObject({
      op: "skip",
      reason: "dependency-skipped",
      detail: "needs b@2; skipped: b",
    });
    expect(compact(plan)).toEqual([
      "lock a skip (dependency-skipped)",
      "lock b skip (drifted)",
    ]);
  });

  it("does not skip a dependent whose requirement the installed version already meets", () => {
    const desired = desiredWith({
      a: 2,
      b: 3,
      extraA: { requires: [{ target: "b", minVersion: 1 }] },
    });
    const plan = reconcile(desired, cleanLock(1, 1), {
      ...cleanTree,
      files: { ...cleanTree.files, "apps/web/src/b.ts": hashOf("user edit") },
    });
    expect(decisionOf(plan, "b")?.reason).toBe("drifted");
    expect(decisionOf(plan, "a")?.op).toBe("upgrade");
  });

  it("only reports on unverified ownership: never upgrades or removes it", () => {
    const lock = lockOf({
      a: locked(1, { "apps/web/src/a.ts": hashOf("a") }),
      b: locked(
        1,
        { "apps/web/src/b.ts": hashOf("b") },
        { ownership: "unverified" },
      ),
      old: locked(
        1,
        { "apps/old.ts": hashOf("o") },
        { ownership: "unverified" },
      ),
    });
    const plan = reconcile(desiredWith({ a: 1, b: 2 }), lock, {
      files: {
        ...cleanTree.files,
        "apps/web/src/b.ts": hashOf("legacy"),
        "apps/old.ts": hashOf("o"),
      },
      regions: {},
    });
    expect(decisionOf(plan, "b")).toMatchObject({
      op: "skip",
      reason: "ownership-unverified",
    });
    expect(decisionOf(plan, "old")).toMatchObject({
      op: "skip",
      reason: "ownership-unverified",
    });
    expect(plan.drift.map((d) => [d.capability, d.ownership])).toEqual([
      ["b", "unverified"],
    ]);
    expect(plan.ops.every((o) => o.op === "skip" || o.op === "noop")).toBe(
      true,
    );
  });

  it("refuses downgrades and adds over unowned files", () => {
    const desired = resolve(
      spec(),
      registryOf([
        cap("b", 1, { files: ["apps/web/src/b.ts"] }),
        cap("c", 1, { packages: ["packages/c"] }),
      ]),
    );
    const plan = reconcile(
      desired,
      lockOf({ b: locked(2, { "apps/web/src/b.ts": hashOf("b") }) }),
      {
        files: {
          "apps/web/src/b.ts": hashOf("b"),
          "packages/c/package.json": hashOf("user"),
        },
        regions: {},
      },
    );
    expect(decisionOf(plan, "b")).toMatchObject({
      op: "skip",
      reason: "downgrade-refused",
    });
    expect(decisionOf(plan, "c")).toMatchObject({
      op: "skip",
      reason: "unowned-collision",
      detail: "packages/c/package.json",
    });
  });

  it("orders ops stably by phase, capability, path and is deterministic", () => {
    const run = () =>
      reconcile(desiredWith({ a: 2, b: 2 }), cleanLock(1, 1), cleanTree);
    const plan = run();
    const order = new Map(PHASES.map((p, i) => [p, i]));
    for (let i = 1; i < plan.ops.length; i += 1) {
      const prev = plan.ops[i - 1];
      const next = plan.ops[i];
      if (!prev || !next) continue;
      const key = (o: typeof prev) =>
        [order.get(o.phase) ?? -1, o.capability, o.path] as const;
      const [pa, ca, xa] = key(prev);
      const [pb, cb, xb] = key(next);
      expect(
        pa < pb || (pa === pb && (ca < cb || (ca === cb && xa <= xb))),
      ).toBe(true);
    }
    expect(JSON.stringify(run())).toBe(JSON.stringify(plan));
    expect(compact(plan).some((line) => line.startsWith("renames"))).toBe(
      false,
    );
  });
});
