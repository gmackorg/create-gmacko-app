#!/usr/bin/env node
/**
 * The release side of the template pin (decision OV-TEMPLATE-PIN / D24): a
 * published create-gmacko-app@X clones the template at the git tag
 * `template-vX`, so the release that publishes X pushes that tag at the
 * commit it published from.
 *
 *   node template-tag.mjs check   # before publishing: is this version new?
 *   node template-tag.mjs tag     # after publishing: push template-v<version>
 *
 * `check` writes `unpublished=true|false` to $GITHUB_OUTPUT. `tag` runs
 * only when `check` said true, so a version published before this step
 * existed (or by an earlier run) is never tagged at a later commit. It
 * refuses to tag a version npm does not have, and leaves an existing tag
 * alone. Every command is an argument array; nothing goes through a shell.
 */
import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const manifestPath = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "package.json",
);
const { name, version } = JSON.parse(readFileSync(manifestPath, "utf8"));
const tag = `template-v${version}`;

/** True when the registry has `name@version`. */
function published() {
  try {
    const out = execFileSync("npm", ["view", `${name}@${version}`, "version"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    return out.trim() === version;
  } catch {
    // E404: the package (or this version) is not on the registry.
    return false;
  }
}

function remoteHasTag() {
  const out = execFileSync(
    "git",
    ["ls-remote", "--tags", "origin", `refs/tags/${tag}`],
    { encoding: "utf8" },
  );
  return out.trim() !== "";
}

const command = process.argv[2];
if (command === "check") {
  const unpublished = !published();
  console.log(
    `${name}@${version} is ${unpublished ? "not yet" : "already"} published`,
  );
  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(process.env.GITHUB_OUTPUT, `unpublished=${unpublished}\n`);
  }
} else if (command === "tag") {
  if (!published()) {
    throw new Error(`${name}@${version} is not published; not tagging ${tag}`);
  }
  if (remoteHasTag()) {
    console.log(`${tag} already exists; leaving it`);
  } else {
    execFileSync("git", ["config", "user.name", "Forgejo release bot"]);
    execFileSync("git", ["config", "user.email", "release-bot@forgegraf.com"]);
    execFileSync(
      "git",
      ["tag", "-a", tag, "-m", `Template for ${name}@${version}`, "HEAD"],
      { stdio: "inherit" },
    );
    execFileSync("git", ["push", "origin", `refs/tags/${tag}`], {
      stdio: "inherit",
    });
    console.log(`pushed ${tag}`);
  }
} else {
  throw new Error(`usage: template-tag.mjs check|tag (got ${command})`);
}
