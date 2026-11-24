/**
 * Both bins run dist/index.js: `gmacko` must dispatch exactly like
 * `create-gmacko-app` (same handlers, same output but for its own name).
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { ensureCliBuilt, getCliPath } from "../helpers.js";
import { tmpDir } from "./fixture.js";

let binDir = "";

beforeAll(() => {
  ensureCliBuilt();
  binDir = tmpDir("bins");
  for (const name of ["create-gmacko-app", "gmacko"]) {
    fs.symlinkSync(getCliPath(), path.join(binDir, name));
  }
}, 120000);

function runBin(bin: string, args: string[], cwd: string) {
  const result = spawnSync(
    process.execPath,
    [path.join(binDir, bin), ...args],
    {
      cwd,
      encoding: "utf8",
      env: {
        ...process.env,
        NO_COLOR: "1",
        CREATE_GMACKO_APP_TEMPLATE_REF: "template-v0.2.0",
      },
    },
  );
  return {
    status: result.status,
    stdout: result.stdout,
    stderr: result.stderr,
  };
}

describe("bins", () => {
  it("create --plan --json is identical from both bins", () => {
    const cwd = tmpDir("plan");
    const args = ["demo-app", "--plan", "--json", "--integrations", "stripe"];
    const a = runBin("create-gmacko-app", args, cwd);
    const b = runBin("gmacko", args, cwd);
    expect(a.status).toBe(0);
    expect(b).toEqual(a);
    expect(JSON.parse(a.stdout).command).toBe("create");
    expect(fs.readdirSync(cwd)).toEqual([]);
  });

  it("subcommands dispatch identically, naming the bin that ran", () => {
    const cwd = tmpDir("doctor");
    for (const args of [
      ["doctor", "--json"],
      ["add", "sentry", "--yes"],
      ["upgrade"],
    ]) {
      const a = runBin("create-gmacko-app", args, cwd);
      const b = runBin("gmacko", args, cwd);
      expect(a.status).toBe(3);
      expect(b.status).toBe(3);
      expect(a.stderr).toContain("Run `create-gmacko-app adopt`");
      expect(b.stderr).toBe(
        a.stderr.replace("Run `create-gmacko-app adopt`", "Run `gmacko adopt`"),
      );
      expect(a.stderr).not.toMatch(/\n\s+at /);
    }
  });

  it("help names the bin", () => {
    expect(runBin("gmacko", ["--help"], binDir).stdout).toContain(
      "Usage: gmacko [options] [command] <app-name>",
    );
    expect(runBin("gmacko", ["add", "--help"], binDir).stdout).toContain(
      "Usage: gmacko add [options] <name>",
    );
  });
});
