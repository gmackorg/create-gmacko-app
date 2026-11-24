import os from "node:os";
import path from "node:path";
import { appFs, pruneUnusedPatches } from "@gmacko/foundry";
import fs from "fs-extra";
import { afterEach, describe, expect, it } from "vitest";
import { danglingWorkspaceDeps, unusedPatchedDependencies } from "./helpers.js";

const PATCH = "drizzle-orm@1.0.0-rc.5-169397b";

let dir: string;

const WORKSPACE_YAML = `packages:
  - apps/*
  - packages/*

patchedDependencies:
  ${PATCH}: patches/${PATCH}.patch
`;

interface Manifest {
  name: string;
  dependencies?: Record<string, string>;
}

/** A minimal workspace: the two failure shapes CREA-8 hit in pnpm install. */
function workspace(
  manifests: Record<string, Manifest>,
  texts: Record<string, string> = {},
): string {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "workspace-checks-"));
  fs.outputFileSync(path.join(dir, "pnpm-workspace.yaml"), WORKSPACE_YAML);
  for (const [file, manifest] of Object.entries(manifests)) {
    fs.outputJsonSync(path.join(dir, file), manifest);
  }
  for (const [file, text] of Object.entries(texts)) {
    fs.outputFileSync(path.join(dir, file), text);
  }
  return dir;
}

afterEach(() => {
  fs.removeSync(dir);
});

describe("install checks", () => {
  it("flag a workspace dependency on a deleted package", () => {
    const app = workspace(
      {
        "package.json": { name: "app" },
        "apps/web/package.json": {
          name: "@gmacko/web",
          dependencies: {
            "@gmacko/operator-core": "workspace:*",
            "@gmacko/db": "workspace:*",
          },
        },
        "packages/db/package.json": {
          name: "@gmacko/db",
          dependencies: { "drizzle-orm": "1.0.0-rc.5-169397b" },
        },
      },
      { [`patches/${PATCH}.patch`]: "" },
    );
    expect(danglingWorkspaceDeps(app)).toEqual([
      "apps/web/package.json dependencies: @gmacko/operator-core",
    ]);
    expect(unusedPatchedDependencies(app)).toEqual([]);
  });

  it("flag a patch whose package nothing depends on", () => {
    const app = workspace({
      "package.json": { name: "app" },
      "apps/web/package.json": { name: "@gmacko/web" },
    });
    expect(unusedPatchedDependencies(app)).toEqual([
      `${PATCH}: no workspace package depends on drizzle-orm`,
      `${PATCH}: patches/${PATCH}.patch is missing`,
    ]);
  });

  // CREA-8 item 7: removing packages/db left the drizzle-orm patch behind.
  it("are satisfied once the scaffolder prunes unused patches", () => {
    const app = workspace(
      {
        "package.json": { name: "app" },
        "apps/web/package.json": { name: "@gmacko/web" },
      },
      { [`patches/${PATCH}.patch`]: "" },
    );
    pruneUnusedPatches(appFs(app));
    expect(unusedPatchedDependencies(app)).toEqual([]);
    expect(fs.existsSync(path.join(app, "patches"))).toBe(false);
    expect(fs.readFileSync(path.join(app, "pnpm-workspace.yaml"), "utf8")).toBe(
      "packages:\n  - apps/*\n  - packages/*\n\n",
    );
  });

  it("keep a patch something still depends on", () => {
    const app = workspace(
      {
        "package.json": { name: "app" },
        "packages/db/package.json": {
          name: "@gmacko/db",
          dependencies: { "drizzle-orm": "1.0.0-rc.5-169397b" },
        },
      },
      { [`patches/${PATCH}.patch`]: "" },
    );
    pruneUnusedPatches(appFs(app));
    expect(fs.readFileSync(path.join(app, "pnpm-workspace.yaml"), "utf8")).toBe(
      WORKSPACE_YAML,
    );
    expect(fs.existsSync(path.join(app, `patches/${PATCH}.patch`))).toBe(true);
  });
});
