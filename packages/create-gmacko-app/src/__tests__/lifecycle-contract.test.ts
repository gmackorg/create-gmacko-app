/**
 * The lifecycle contract against the real template, through the built CLI:
 * create (pruned, both platforms) → doctor → add dataflare → doctor →
 * add stripe → upgrade --plan. The golden suite pins what create writes;
 * this pins that what it writes is an app the other commands accept.
 */
import { execFileSync, spawnSync } from "node:child_process";
import path from "node:path";
import { type Lock, parseLock, parseSpec } from "@gmacko/foundry";
import fs from "fs-extra";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  cleanupApp,
  ensureCliBuilt,
  ensureTempDir,
  getCliPath,
  runCli,
  TEMPLATE_REPO,
} from "./helpers.js";

const GIT = [
  "-c",
  "user.email=contract@example.com",
  "-c",
  "user.name=contract",
  "-c",
  "core.hooksPath=/dev/null",
  "-c",
  "commit.gpgsign=false",
];

function commit(root: string, message: string): void {
  execFileSync("git", [...GIT, "add", "-A"], { cwd: root });
  execFileSync("git", [...GIT, "commit", "-q", "-m", message], { cwd: root });
}

interface Ran {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

function cli(root: string, args: readonly string[]): Ran {
  const result = spawnSync("node", [getCliPath(), ...args], {
    cwd: root,
    encoding: "utf8",
    env: {
      ...process.env,
      CI: "true",
      CREATE_GMACKO_APP_TEMPLATE_REPO: TEMPLATE_REPO,
      CREATE_GMACKO_APP_TEMPLATE_REF: "",
    },
  });
  return {
    status: result.status,
    stdout: result.stdout,
    stderr: result.stderr,
  };
}

const show = (ran: Ran) => `${ran.stdout}\n${ran.stderr}`.slice(-3000);

const lockOf = (root: string): Lock =>
  parseLock(fs.readFileSync(path.join(root, "app.lock.json"), "utf8"));
const specOf = (root: string) =>
  parseSpec(fs.readFileSync(path.join(root, "app.spec.json"), "utf8"));

interface DoctorJson {
  readonly healthy: boolean;
  readonly capabilities: readonly {
    readonly id: string;
    readonly status: string;
  }[];
}

describe("lifecycle contract (real template)", () => {
  let runDir: string;
  let root: string;

  beforeAll(() => {
    ensureCliBuilt();
    runDir = fs.mkdtempSync(path.join(ensureTempDir(), "contract-"));
  });

  afterAll(() => {
    cleanupApp(runDir);
  }, 120000);

  it("create → doctor → add dataflare → doctor → add stripe → upgrade --plan", async () => {
    const created = await runCli({
      appName: "contract-app",
      flags: [
        "--yes",
        "--no-install",
        "--no-git",
        "--integrations",
        "",
        "--prune",
      ],
      cwd: runDir,
    });
    expect(created.exitCode, show({ status: 1, ...created })).toBe(0);
    root = created.appPath;
    execFileSync("git", ["init", "-q", "-b", "main"], { cwd: root });
    commit(root, "create");

    const doctor = cli(root, ["doctor", "--json"]);
    expect(doctor.status, show(doctor)).toBe(0);
    // SAFETY: `doctor --json` prints a DoctorReport, of which DoctorJson is a part.
    expect((JSON.parse(doctor.stdout) as DoctorJson).healthy).toBe(true);

    const addDataflare = cli(root, [
      "add",
      "dataflare",
      "--yes",
      "--no-install",
    ]);
    expect(addDataflare.status, show(addDataflare)).toBe(0);
    expect(specOf(root).analytics).toEqual({
      web: ["dataflare"],
      native: ["dataflare"],
    });
    expect(Object.keys(lockOf(root).capabilities)).toEqual(
      expect.arrayContaining([
        "analytics",
        "analytics.dataflare-native",
        "analytics.dataflare-web",
        "analytics.native",
        "analytics.web",
      ]),
    );
    commit(root, "add dataflare");

    // Dataflare without its env is unconfigured, which is still healthy.
    const doctor2 = cli(root, ["doctor", "--json"]);
    expect(doctor2.status, show(doctor2)).toBe(0);
    // SAFETY: `doctor --json` prints a DoctorReport, of which DoctorJson is a part.
    const report = JSON.parse(doctor2.stdout) as DoctorJson;
    expect(report.healthy).toBe(true);
    expect(
      report.capabilities.find((c) => c.id === "analytics.dataflare-web")
        ?.status,
    ).toMatch(/^(ok|unconfigured)$/);

    const addStripe = cli(root, ["add", "stripe", "--yes", "--no-install"]);
    expect(addStripe.status, show(addStripe)).toBe(0);
    expect(specOf(root).integrations.stripe).toBe(true);
    const lock = lockOf(root);
    expect(lock.capabilities.stripe).toBeDefined();
    expect(lock.capabilities["stripe.web"]).toBeDefined();
    // The spec projection followed the spec.
    expect(
      fs.readFileSync(
        path.join(root, "packages/config/src/integrations.ts"),
        "utf8",
      ),
    ).toContain("stripe: true,");
    commit(root, "add stripe");

    const doctor3 = cli(root, ["doctor"]);
    expect(doctor3.status, show(doctor3)).toBe(0);

    const upgrade = cli(root, ["upgrade", "--plan", "--json"]);
    expect(upgrade.status, show(upgrade)).toBe(0);
    // SAFETY: `upgrade --plan --json` prints a PlanReport; these are its fields.
    const plan = JSON.parse(upgrade.stdout) as {
      plan: { decisions: readonly { capability: string; op: string }[] };
      restamp?: readonly string[];
    };
    expect(
      plan.plan.decisions.filter((d) => d.op !== "noop"),
      upgrade.stdout,
    ).toEqual([]);
    expect(plan.restamp ?? []).toEqual([]);
  }, 600000);
});
