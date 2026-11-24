/**
 * Which template a scaffold copies, and how the lock names it.
 *
 * A git template is cloned at the tag the release of this CLI version
 * pushed (`template-v<version>`, decision OV-TEMPLATE-PIN / D24), so an app
 * scaffolded by create-gmacko-app@X is the template as it was when X was
 * published, not whatever `main` holds today.
 * `CREATE_GMACKO_APP_TEMPLATE_REF` picks another branch or tag; the lock
 * then records it as `git:<ref>`, which is not a pin. A local directory
 * (`CREATE_GMACKO_APP_TEMPLATE_REPO=<dir>`, the tests' checkout) is pinned
 * by its content: `npm:create-gmacko-app@<version>+sha256:<digest>`.
 */
import { createRequire } from "node:module";
import path from "node:path";
import { type TemplateSource, templateDigest } from "@gmacko/foundry";
import fs from "fs-extra";
import type { RunOptions } from "./app-spec.js";

// dist/index.js and src/*.ts both sit one level below package.json; the CLI
// reports the version changesets publish rather than a hand-maintained string.
// SAFETY: `../package.json` resolves to this package's own manifest, which is
// checked into the repo and republished by changesets; npm rejects a package
// whose manifest has no `version`, so the field is always a string here.
const { version } = createRequire(import.meta.url)("../package.json") as {
  version: string;
};

/** This CLI's published version. */
export const CLI_VERSION: string = version;

/** The template tag a CLI version's release pushes. */
export function templateTag(cliVersion: string): string {
  return `template-v${cliVersion}`;
}

const TEMPLATE_TAG = /^template-v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

/** True for an existing directory: copy it instead of cloning. */
export function isLocalTemplatePath(source: string): boolean {
  return fs.existsSync(source) && fs.statSync(source).isDirectory();
}

export interface ResolvedTemplate {
  readonly source: TemplateSource;
  /** What the lock records (and, for git, which ref is cloned). */
  readonly templateRef: string;
}

/** Where the template comes from: a local directory or a git URL. */
export function templateSourceOf(
  template: RunOptions["template"],
): TemplateSource {
  return isLocalTemplatePath(template.source)
    ? { kind: "local", dir: path.resolve(template.source) }
    : { kind: "git", repo: template.source };
}

/** The engine's template source and ref for this run's template options. */
export function resolveTemplate(
  template: RunOptions["template"],
  cliVersion: string = CLI_VERSION,
): ResolvedTemplate {
  const source = templateSourceOf(template);
  if (source.kind === "local") {
    return {
      source,
      templateRef: `npm:create-gmacko-app@${cliVersion}+sha256:${templateDigest(source.dir)}`,
    };
  }
  const ref = template.ref ?? templateTag(cliVersion);
  return {
    source,
    templateRef: TEMPLATE_TAG.test(ref) ? ref : `git:${ref}`,
  };
}
