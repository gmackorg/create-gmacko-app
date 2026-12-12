import fs from "node:fs";
import path from "node:path";
import { compareStrings } from "../errors.js";
import { assertInside } from "../paths.js";
import type { TransformFs } from "../transform.js";
import { existsNoFollow, safePath, shellQuote, walkFiles } from "./fs.js";

/**
 * Every path the apply touched, with whether it existed before the first
 * touch, so a failure can say exactly what was written and how to undo it.
 */
export class WriteRecorder {
  readonly #root: string;
  readonly #touched = new Map<string, boolean>();

  constructor(root: string) {
    this.#root = root;
  }

  note(relPath: string): void {
    if (this.#touched.has(relPath)) return;
    this.#touched.set(
      relPath,
      existsNoFollow(path.join(this.#root, ...relPath.split("/"))),
    );
  }

  /** Every touched path, sorted. */
  paths(): string[] {
    return [...this.#touched.keys()].sort(compareStrings);
  }

  /** Touched paths that exist now (created or changed). */
  written(): string[] {
    return this.paths().filter((p) =>
      existsNoFollow(path.join(this.#root, ...p.split("/"))),
    );
  }

  /** Touched paths that are gone now. */
  removed(): string[] {
    return this.paths().filter(
      (p) => !existsNoFollow(path.join(this.#root, ...p.split("/"))),
    );
  }

  /**
   * Shell that undoes the writes: tracked paths come back from HEAD, new
   * ones are cleaned. For `create` (an empty target) it removes the root.
   */
  restoreHint(create: boolean): string {
    if (create) return `rm -rf ${shellQuote(this.#root)}`;
    const tracked = this.paths().filter((p) => this.#touched.get(p) === true);
    const created = this.paths().filter((p) => this.#touched.get(p) !== true);
    const lines = [`cd ${shellQuote(this.#root)}`];
    if (tracked.length > 0) {
      lines.push(
        `git restore --source=HEAD -- ${tracked.map(shellQuote).join(" ")}`,
      );
    }
    if (created.length > 0) {
      lines.push(`git clean -fd -- ${created.map(shellQuote).join(" ")}`);
    }
    return lines.join("\n");
  }
}

/** The app being written: confined to the root, every change recorded. */
export class AppTree implements TransformFs {
  readonly root: string;
  readonly #recorder: WriteRecorder;

  constructor(root: string, recorder: WriteRecorder) {
    this.root = root;
    this.#recorder = recorder;
  }

  abs(relPath: string): string {
    return safePath(this.root, relPath);
  }

  exists(relPath: string): boolean {
    return existsNoFollow(this.abs(relPath));
  }

  readText(relPath: string): string {
    return fs.readFileSync(this.abs(relPath), "utf8");
  }

  writeText(relPath: string, text: string): void {
    this.writeBytes(relPath, text);
  }

  /** Writes a file (replacing a symlink rather than writing through it). */
  writeBytes(relPath: string, data: string | Buffer, mode?: number): void {
    const abs = this.abs(relPath);
    this.#recorder.note(relPath);
    const stat = existsNoFollow(abs) ? fs.lstatSync(abs) : null;
    if (stat?.isSymbolicLink() || stat?.isDirectory()) {
      fs.rmSync(abs, { recursive: true, force: true });
    }
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, data);
    if (mode !== undefined) fs.chmodSync(abs, mode);
  }

  writeSymlink(relPath: string, target: string): void {
    const abs = this.abs(relPath);
    this.#recorder.note(relPath);
    fs.rmSync(abs, { recursive: true, force: true });
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.symlinkSync(target, abs);
  }

  /**
   * Removes a file or tree, then every directory the removal left empty
   * (up to, not including, the root): an app without the AI pack has no
   * empty `.claude/skills/`.
   */
  remove(relPath: string): void {
    const abs = this.abs(relPath);
    if (!existsNoFollow(abs)) return;
    this.#recorder.note(relPath);
    fs.rmSync(abs, { recursive: true, force: true });
    let dir = path.dirname(abs);
    while (dir !== this.root && dir.startsWith(`${this.root}${path.sep}`)) {
      if (fs.readdirSync(dir).length > 0) break;
      fs.rmdirSync(dir);
      dir = path.dirname(dir);
    }
  }

  list(dir: string): readonly string[] {
    if (dir !== "") this.abs(dir);
    return walkFiles(this.root, dir);
  }
}

/** The fetched template, read-only. `null` dir: nothing was fetched. */
export class TemplateTree {
  readonly dir: string | null;

  constructor(dir: string | null) {
    this.dir = dir;
  }

  #abs(relPath: string): string | null {
    if (this.dir === null) {
      assertInside(path.resolve("/"), relPath);
      return null;
    }
    return path.join(this.dir, ...assertInside(this.dir, relPath).split("/"));
  }

  exists(relPath: string): boolean {
    const abs = this.#abs(relPath);
    return abs !== null && existsNoFollow(abs);
  }

  stat(relPath: string): fs.Stats {
    const abs = this.#abs(relPath);
    if (abs === null) throw new Error(`template has no ${relPath}`);
    return fs.lstatSync(abs);
  }

  readBytes(relPath: string): Buffer {
    const abs = this.#abs(relPath);
    if (abs === null) throw new Error(`template has no ${relPath}`);
    return fs.readFileSync(abs);
  }

  readText(relPath: string): string {
    return this.readBytes(relPath).toString("utf8");
  }

  readLink(relPath: string): string {
    const abs = this.#abs(relPath);
    if (abs === null) throw new Error(`template has no ${relPath}`);
    return fs.readlinkSync(abs);
  }

  list(dir: string): readonly string[] {
    if (this.dir === null) return [];
    if (dir !== "") this.#abs(dir);
    return walkFiles(this.dir, dir);
  }
}

/** File access to an app directory for code outside an apply (tools, tests). */
export function appFs(root: string): TransformFs {
  return new AppTree(root, new WriteRecorder(root));
}
