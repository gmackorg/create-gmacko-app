import os from "node:os";
import path from "node:path";
import { templateDigest } from "@gmacko/foundry";
import fs from "fs-extra";
import { afterEach, describe, expect, it } from "vitest";
import { DEFAULT_TEMPLATE_REPO, templateFromEnv } from "../app-spec.js";
import {
  CLI_VERSION,
  resolveTemplate,
  templateTag,
} from "../template-source.js";

let dir: string | undefined;

afterEach(() => {
  if (dir) fs.removeSync(dir);
  dir = undefined;
});

describe("template source", () => {
  it("clones the git template at this CLI version's tag by default", () => {
    const template = templateFromEnv({});
    expect(template).toEqual({ source: DEFAULT_TEMPLATE_REPO, ref: undefined });
    expect(resolveTemplate(template, "1.4.0")).toEqual({
      source: { kind: "git", repo: DEFAULT_TEMPLATE_REPO },
      templateRef: "template-v1.4.0",
    });
    expect(templateTag(CLI_VERSION)).toBe(`template-v${CLI_VERSION}`);
  });

  it("CREATE_GMACKO_APP_TEMPLATE_REF picks another ref; a branch is recorded as git:<ref>", () => {
    const repo = "https://git.example.com/acme/template.git";
    const branch = templateFromEnv({
      CREATE_GMACKO_APP_TEMPLATE_REPO: repo,
      CREATE_GMACKO_APP_TEMPLATE_REF: "main",
    });
    expect(resolveTemplate(branch, "1.4.0")).toEqual({
      source: { kind: "git", repo },
      templateRef: "git:main",
    });
    const tag = templateFromEnv({
      CREATE_GMACKO_APP_TEMPLATE_REPO: repo,
      CREATE_GMACKO_APP_TEMPLATE_REF: "template-v1.3.2",
    });
    expect(resolveTemplate(tag, "1.4.0").templateRef).toBe("template-v1.3.2");
  });

  it("pins a local template directory by the CLI version and its content", () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "template-source-"));
    fs.outputFileSync(path.join(dir, "README.md"), "# Template\n");
    const resolved = resolveTemplate({ source: dir, ref: "ignored" }, "1.4.0");
    expect(resolved.source).toEqual({ kind: "local", dir: path.resolve(dir) });
    expect(resolved.templateRef).toBe(
      `npm:create-gmacko-app@1.4.0+sha256:${templateDigest(dir)}`,
    );
  });
});
