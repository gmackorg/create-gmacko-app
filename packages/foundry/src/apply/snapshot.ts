import fs from "node:fs";
import path from "node:path";
import { type Region, regionId } from "../capability.js";
import { compareStrings } from "../errors.js";
import type { TreeSnapshot } from "../reconcile.js";
import { RegionNotFoundError } from "./errors.js";
import { existsNoFollow, hashFile, walkFiles } from "./fs.js";
import { regionHash } from "./regions.js";
import type { RenderNames } from "./render.js";

export interface SnapshotOptions {
  /** Regions to hash (by `regionId`); absent or unreadable ones are omitted. */
  readonly regions?: readonly Region[];
  /** The names the tree is rendered with; `null`/absent: template names. */
  readonly names?: RenderNames | null;
}

/**
 * The tree as `reconcile` sees it: sha256 of every file (symlinks hash as
 * their link text) except under node_modules/.git/.turbo/dist/.foundry,
 * plus the hash of every requested region that can be located exactly once.
 * A region that is missing, duplicated or malformed is left out, so
 * reconcile reports it as drift.
 */
export function snapshotTree(
  root: string,
  options: SnapshotOptions = {},
): TreeSnapshot {
  const files: Record<string, string> = {};
  for (const relPath of walkFiles(root)) {
    files[relPath] = hashFile(path.join(root, ...relPath.split("/")));
  }
  const regions: Record<string, string> = {};
  const sorted = [...(options.regions ?? [])].sort((a, b) =>
    compareStrings(regionId(a), regionId(b)),
  );
  for (const region of sorted) {
    const abs = path.join(root, ...region.file.split("/"));
    if (!existsNoFollow(abs) || fs.lstatSync(abs).isSymbolicLink()) continue;
    try {
      const hash = regionHash(
        fs.readFileSync(abs, "utf8"),
        region,
        options.names ?? null,
      );
      if (hash !== null) regions[regionId(region)] = hash;
    } catch (error) {
      // Missing/duplicated/malformed: absent from the snapshot (drift).
      if (!(error instanceof RegionNotFoundError)) throw error;
    }
  }
  return { files, regions };
}
