/**
 * Test helpers over this repository as the template: tracked files, JSONC,
 * marker regions, an in-memory app for transforms, and the scaffolder's
 * golden digests.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { AppSpec } from "../index.js";
import {
  KNOWN_TRANSFORMS,
  parseSpec,
  registrySource,
  resolve,
  validateRegistry,
} from "../index.js";
import type {
  TransformContext,
  TransformDefinition,
  TransformFs,
  TransformMode,
} from "../transform.js";

export const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../..",
);

export const templatePath = (relPath: string) => path.join(REPO_ROOT, relPath);

/** True for files, directories and symlinks (dangling ones included). */
export const templateExists = (relPath: string) => {
  try {
    fs.lstatSync(templatePath(relPath));
    return true;
  } catch {
    return false;
  }
};

/** True for a regular file (not a directory or symlink). */
export const isTemplateFile = (relPath: string) =>
  templateExists(relPath) && fs.lstatSync(templatePath(relPath)).isFile();

export const templateText = (relPath: string) =>
  fs.readFileSync(templatePath(relPath), "utf8");

let tracked: readonly string[] | undefined;

/** The template's tracked files (what a clone of the template carries). */
export function trackedFiles(): readonly string[] {
  tracked ??= execFileSync("git", ["ls-files", "-z"], {
    cwd: REPO_ROOT,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  })
    .split("\0")
    .filter((file) => file.length > 0 && templateExists(file));
  return tracked;
}

const below = (outer: string, inner: string) =>
  inner === outer || inner.startsWith(`${outer}/`);

/**
 * The smallest set of paths that covers every tracked file under `dir`
 * except the `excluded` paths: a directory is listed whole when nothing in
 * it is excluded, otherwise its children are.
 */
export function minimalCover(
  dir: string,
  excluded: readonly string[],
): string[] {
  const files = trackedFiles().filter((file) => below(dir, file));
  const fileSet = new Set(files);
  const blocked = (p: string) =>
    excluded.some((e) => below(p, e) || below(e, p));
  const cover = (current: string): string[] => {
    const children = [
      ...new Set(
        files
          .filter((file) => file.startsWith(`${current}/`))
          .map(
            (file) =>
              `${current}/${file.slice(current.length + 1).split("/")[0]}`,
          ),
      ),
    ].sort();
    return children.flatMap((child) => {
      if (excluded.includes(child)) return [];
      if (fileSet.has(child) || !blocked(child)) return [child];
      return cover(child);
    });
  };
  return cover(dir);
}

/** JSONC → JSON text: drops comments and trailing commas outside strings. */
export function stripJsonc(text: string): string {
  let out = "";
  let i = 0;
  while (i < text.length) {
    const char = text[i];
    if (char === '"') {
      let j = i + 1;
      while (j < text.length && text[j] !== '"') j += text[j] === "\\" ? 2 : 1;
      out += text.slice(i, j + 1);
      i = j + 1;
    } else if (char === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i += 1;
    } else if (char === "/" && text[i + 1] === "*") {
      i = text.indexOf("*/", i + 2) + 2;
    } else {
      out += char;
      i += 1;
    }
  }
  return out.replace(/,(\s*[}\]])/g, "$1");
}

/** A parsed JSON document. */
export type Json =
  | string
  | number
  | boolean
  | null
  | Json[]
  | { readonly [key: string]: Json };

const jsonObject = (
  value: Json | undefined,
): { readonly [key: string]: Json } | undefined =>
  value instanceof Object && !Array.isArray(value) ? value : undefined;

/** Resolves an RFC 6901 pointer (with optional semantic select). */
export function resolvePointer(
  document: Json,
  pointer: string,
  select?: { key: string; value: string },
): Json | undefined {
  let node: Json | undefined = document;
  for (const raw of pointer.slice(1).split("/")) {
    const segment = raw.replaceAll("~1", "/").replaceAll("~0", "~");
    node = jsonObject(node)?.[segment];
    if (node === undefined) return undefined;
  }
  if (select === undefined) return node;
  if (!Array.isArray(node)) return undefined;
  const matches = node.filter(
    (item) => jsonObject(item)?.[select.key] === select.value,
  );
  return matches.length === 1 ? matches[0] : undefined;
}

const escapeRegExp = (value: string) =>
  value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const markerLine = (kind: "begin" | "end", id: string) =>
  new RegExp(`gmacko:${kind} ${escapeRegExp(id)}(?![\\w.-])`);

/** Line numbers of the begin and end markers of `id` in `text`. */
export function markerLines(text: string, id: string) {
  const lines = text.split("\n");
  const find = (kind: "begin" | "end") =>
    lines.flatMap((line, i) => (markerLine(kind, id).test(line) ? [i] : []));
  return { begin: find("begin"), end: find("end") };
}

/** Every marker id that appears in `text` (begin markers). */
export function markerIds(text: string): string[] {
  return [...text.matchAll(/gmacko:begin ([a-z0-9][a-z0-9.-]*)/g)].map(
    (match) => match[1] ?? "",
  );
}

/**
 * What the engine leaves for an absent capability's marker region: the
 * begin and end lines with nothing between them.
 */
export function emptyMarker(text: string, id: string): string {
  const { begin, end } = markerLines(text, id);
  const start = begin[0];
  const stop = end[0];
  if (start === undefined || stop === undefined) {
    throw new Error(`no marker ${id}`);
  }
  const lines = text.split("\n");
  return [...lines.slice(0, start + 1), ...lines.slice(stop)].join("\n");
}

/** An in-memory app tree seeded from template files. */
export class MemoryFs implements TransformFs {
  readonly files = new Map<string, string>();

  constructor(seed: Record<string, string> = {}) {
    for (const [file, text] of Object.entries(seed)) this.files.set(file, text);
  }

  exists(p: string): boolean {
    return this.files.has(p) || [...this.files.keys()].some((f) => below(p, f));
  }

  readText(p: string): string {
    const text = this.files.get(p);
    if (text === undefined) throw new Error(`missing ${p}`);
    return text;
  }

  writeText(p: string, text: string): void {
    this.files.set(p, text);
  }

  remove(p: string): void {
    for (const file of this.list(p)) {
      this.files.delete(file);
    }
  }

  list(dir: string): readonly string[] {
    return [...this.files.keys()].filter((f) => below(dir, f)).sort();
  }
}

/** The template itself, read-only, from disk. */
export const templateFs: TransformContext["template"] = {
  exists: templateExists,
  readText: templateText,
  list: (dir) => trackedFiles().filter((file) => below(dir, file)),
};

const registry = validateRegistry(registrySource, KNOWN_TRANSFORMS);

/** The capabilities (and provides tokens) a spec selects. */
export function heldBy(spec: AppSpec): ReadonlySet<string> {
  const desired = resolve(spec, registry);
  const held = new Set<string>();
  for (const capability of desired.capabilities) {
    held.add(capability.id);
    for (const token of capability.provides) held.add(token);
  }
  return held;
}

/**
 * Runs one transform against an in-memory app seeded with `files`. The app
 * holds what the spec selects (a pruning create), unless `held` says
 * otherwise.
 */
export function runTransform(
  transform: TransformDefinition,
  spec: AppSpec,
  files: Record<string, string>,
  mode: TransformMode = "create",
  held: ReadonlySet<string> = heldBy(spec),
): MemoryFs {
  const app = new MemoryFs(files);
  transform.run({
    spec,
    mode,
    capabilityId: "test",
    holds: (id) => held.has(id),
    app,
    template: templateFs,
    render: (text) => text.replaceAll("@gmacko/", `${spec.packageScope}/`),
  });
  return app;
}

/** The scaffolder's golden digests, one file per flag combo. */
export function goldenDigest(combo: string): Record<string, string> {
  return JSON.parse(
    fs.readFileSync(
      templatePath(
        `packages/create-gmacko-app/src/__tests__/golden/${combo}.json`,
      ),
      "utf8",
    ),
  );
}

export const sha256 = (text: string) =>
  createHash("sha256").update(text).digest("hex");

/**
 * The golden app's name, and the scaffolder's renames of what a transform
 * writes with the template's names (the Worker name and the local dev host).
 */
export const GOLDEN_APP = "golden-app";
export const goldenRename = (text: string) =>
  text
    .replace(/\bgmacko-web\b/g, `${GOLDEN_APP}-web`)
    .replace(/\bgmacko\.localhost\b/g, `${GOLDEN_APP}.localhost`)
    .replace(/\bportless gmacko\b/g, `portless ${GOLDEN_APP}`);

/**
 * The spec equivalent of `create-gmacko-app golden-app --yes` (today's CLI
 * defaults, the `recommended` preset: Sentry on, Dataflare on both
 * platforms, ForgeGraph off, web + mobile, AI pack and provision script),
 * edited per combo.
 */
export function goldenSpec(edit?: (draft: GoldenSpecInput) => void): AppSpec {
  const draft: GoldenSpecInput = {
    version: 1,
    name: GOLDEN_APP,
    displayName: "Golden App",
    packageScope: "@gmacko",
    preset: "recommended",
    platforms: { web: true, mobile: true },
    integrations: {
      sentry: true,
      stripe: false,
      revenuecat: false,
      notifications: false,
      email: { provider: "none" },
      realtime: { provider: "none" },
      storage: { provider: "none" },
    },
    analytics: { web: ["dataflare"], native: ["dataflare"] },
    dataflare: {},
    forgegraph: { enabled: false },
    saas: {
      collaboration: false,
      billing: false,
      metering: false,
      support: false,
      launch: false,
      referrals: false,
      operatorApis: false,
      bootstrap: false,
    },
    operatorLane: false,
    aiPack: true,
    provisionScript: true,
  };
  edit?.(draft);
  return parseSpec(JSON.stringify(draft));
}

export interface GoldenSpecInput {
  version: number;
  name: string;
  displayName: string;
  packageScope: string;
  preset: string;
  platforms: { web: boolean; mobile: boolean };
  integrations: {
    sentry: boolean;
    stripe: boolean;
    revenuecat: boolean;
    notifications: boolean;
    email: { provider: string };
    realtime: { provider: string };
    storage: { provider: string };
  };
  analytics: { web: string[]; native: string[] };
  dataflare: Record<string, string>;
  forgegraph: {
    enabled: boolean;
    server?: string;
    previewDomain?: string;
    productionDomain?: string;
  };
  saas: Record<
    | "collaboration"
    | "billing"
    | "metering"
    | "support"
    | "launch"
    | "referrals"
    | "operatorApis"
    | "bootstrap",
    boolean
  >;
  operatorLane: boolean;
  aiPack: boolean;
  provisionScript: boolean;
}
