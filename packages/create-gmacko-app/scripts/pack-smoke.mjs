#!/usr/bin/env node
/**
 * Pack smoke check for the published CLI.
 *
 * Packs this package exactly as it would be published, installs the tarball
 * with npm into a fresh directory OUTSIDE the workspace, and runs the bin.
 * It fails if the bundle still imports @gmacko/foundry (a private workspace
 * package tsup must inline via `noExternal`) or if the tarball carries it.
 *
 *   pnpm --dir packages/create-gmacko-app test:pack
 *
 * Set KEEP_PACK_SMOKE=1 to keep the temp directory for inspection.
 */
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const packageDir = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const manifest = JSON.parse(
  fs.readFileSync(path.join(packageDir, "package.json"), "utf8"),
);
const workspaceRoot = path.resolve(packageDir, "../..");

const failures = [];
const check = (ok, message) => {
  if (!ok) failures.push(message);
  console.log(`${ok ? "ok  " : "FAIL"} ${message}`);
};

const tmp = fs.realpathSync(
  fs.mkdtempSync(path.join(os.tmpdir(), "cga-pack-smoke-")),
);
check(
  path.relative(workspaceRoot, tmp).startsWith(".."),
  `temp dir ${tmp} is outside the workspace`,
);

// pnpm and npm export npm_config_* into child processes; a clean install must
// not inherit the workspace's settings.
const cleanEnv = Object.fromEntries(
  Object.entries(process.env).filter(
    ([key]) => !/^(npm_|pnpm_|PNPM_)/i.test(key),
  ),
);

try {
  if (!fs.existsSync(path.join(packageDir, "dist/index.js"))) {
    throw new Error("dist/index.js is missing: run `pnpm build` first");
  }
  const bundle = fs.readFileSync(
    path.join(packageDir, "dist/index.js"),
    "utf8",
  );
  check(
    !/from\s+["']@gmacko\/foundry["']|import\(\s*["']@gmacko\/foundry["']\s*\)/.test(
      bundle,
    ),
    "dist/index.js does not import @gmacko/foundry (it is bundled)",
  );

  execFileSync("pnpm", ["pack", "--pack-destination", tmp], {
    cwd: packageDir,
    stdio: ["ignore", "inherit", "inherit"],
  });
  const tarball = fs.readdirSync(tmp).find((file) => file.endsWith(".tgz"));
  if (!tarball) throw new Error("pnpm pack produced no tarball");
  const tarballPath = path.join(tmp, tarball);
  check(true, `packed ${tarball}`);

  const entries = execFileSync("tar", ["-tzf", tarballPath], {
    encoding: "utf8",
  })
    .split("\n")
    .filter(Boolean);
  check(
    entries.includes("package/dist/index.js"),
    "tarball contains dist/index.js",
  );
  check(
    !entries.some((entry) => entry.includes("foundry/")),
    "tarball does not contain packages/foundry",
  );

  const installDir = path.join(tmp, "install");
  fs.mkdirSync(installDir);
  fs.writeFileSync(
    path.join(installDir, "package.json"),
    JSON.stringify({ name: "pack-smoke", private: true }),
  );
  execFileSync(
    "npm",
    ["install", tarballPath, "--no-audit", "--no-fund", "--loglevel=error"],
    { cwd: installDir, env: cleanEnv, stdio: "inherit" },
  );
  check(
    !fs.existsSync(path.join(installDir, "node_modules/@gmacko/foundry")),
    "npm did not install @gmacko/foundry",
  );

  const bin = path.join(installDir, "node_modules/.bin/create-gmacko-app");
  const run = (...args) =>
    spawnSync(bin, args, { cwd: installDir, env: cleanEnv, encoding: "utf8" });
  const noFoundryError = (result) =>
    !/@gmacko\/foundry|ERR_MODULE_NOT_FOUND/.test(
      `${result.stdout}${result.stderr}`,
    );

  const help = run("--help");
  check(help.status === 0, "create-gmacko-app --help exits 0");
  check(
    help.stdout.includes("Usage: create-gmacko-app"),
    "--help prints usage",
  );
  check(noFoundryError(help), "--help has no module resolution error");

  const version = run("--version");
  check(version.status === 0, "create-gmacko-app --version exits 0");
  check(
    version.stdout.trim() === manifest.version,
    `--version prints ${manifest.version}`,
  );

  const info = run("--foundry-info");
  check(
    info.status === 0 && noFoundryError(info),
    "create-gmacko-app --foundry-info exits 0",
  );
  let parsed = null;
  try {
    parsed = JSON.parse(info.stdout);
  } catch {
    parsed = null;
  }
  check(
    parsed?.cli === manifest.version &&
      parsed?.specVersion === 1 &&
      parsed?.lockVersion === 1,
    `--foundry-info reports cli ${manifest.version}, spec v1, lock v1 (got ${info.stdout.trim()})`,
  );

  // The `gmacko` alias: same file, same handlers, its own name.
  const alias = path.join(installDir, "node_modules/.bin/gmacko");
  check(fs.existsSync(alias), "the tarball installs a gmacko bin");
  const runAlias = (...args) =>
    spawnSync(alias, args, {
      cwd: installDir,
      env: cleanEnv,
      encoding: "utf8",
    });
  const aliasHelp = runAlias("--help");
  check(
    aliasHelp.status === 0 && aliasHelp.stdout.includes("Usage: gmacko"),
    "gmacko --help exits 0 and prints its usage",
  );
  check(
    ["add", "doctor", "upgrade", "adopt"].every((command) =>
      aliasHelp.stdout.includes(`${command} [options]`),
    ),
    "gmacko --help lists add, doctor, upgrade and adopt",
  );
  const doctor = run("doctor");
  const aliasDoctor = runAlias("doctor");
  check(
    doctor.status === 3 && aliasDoctor.status === 3,
    "create-gmacko-app doctor and gmacko doctor exit 3 outside a managed app",
  );
  check(
    aliasDoctor.stderr.includes("gmacko adopt") &&
      noFoundryError(aliasDoctor) &&
      noFoundryError(doctor),
    "gmacko doctor suggests `gmacko adopt` without a module error",
  );
  const plan = run("demo-app", "--plan", "--json");
  const aliasPlan = runAlias("demo-app", "--plan", "--json");
  check(
    plan.status === 0 && plan.stdout === aliasPlan.stdout,
    "create --plan --json prints the same plan from both bins",
  );
} catch (error) {
  failures.push(error instanceof Error ? error.message : String(error));
  console.error(error);
} finally {
  if (process.env.KEEP_PACK_SMOKE) {
    console.log(`kept ${tmp}`);
  } else {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

if (failures.length > 0) {
  console.error(
    `\npack smoke failed:\n${failures.map((f) => `  - ${f}`).join("\n")}`,
  );
  process.exit(1);
}
console.log("\npack smoke passed");
