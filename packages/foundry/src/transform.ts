/**
 * Contract between the apply engine and the code it runs for capabilities.
 *
 * Capabilities stay data; anything a capability cannot express as owned
 * files, packages, regions or stubs is a named transform. The engine looks
 * transforms up by name in a `TransformTable`, runs them in their declared
 * phase, and routes every file access through `TransformFs` so it can record
 * writes (for the restore hint and the lock) and confine paths to the app.
 *
 * A transform must be deterministic: same spec, mode and input files give
 * the same writes. No clock, network or randomness.
 */
import type { AppSpec } from "./spec.js";

/**
 * Phases a transform may run in (fetch, install and lock are engine-only).
 * `renames` runs at create only, after the global rename, so its transforms
 * see the finished tree.
 */
export type TransformPhase = "structure" | "content" | "renames";

/**
 * What the engine is doing to the capability that owns the transform:
 * - `create`: scaffolding a new app from the full template;
 * - `add`: the capability is being added to an existing app;
 * - `remove`: the capability is being removed (or pruned at create);
 * - `upgrade`: the capability's owned content is moving to a newer template.
 */
export type TransformMode = "create" | "add" | "remove" | "upgrade";

/** File access for transforms. Paths are repo-relative POSIX paths. */
export interface TransformFs {
  exists(path: string): boolean;
  readText(path: string): string;
  /** Writes (creating parents); recorded by the engine. */
  writeText(path: string, text: string): void;
  /** Removes a file or directory tree; recorded by the engine. */
  remove(path: string): void;
  /** Sorted repo-relative file paths under `dir` (recursive). */
  list(dir: string): readonly string[];
}

export interface TransformContext {
  readonly spec: AppSpec;
  readonly mode: TransformMode;
  readonly capabilityId: string;
  /**
   * True when the app holds the capability (or `provides` token) once this
   * apply is done: the desired capabilities, plus at a non-pruning create
   * the optional integrations it leaves in place. Transforms that rewrite a
   * file several capabilities share converge on this, not on the spec
   * alone, so content that stays also stays wired.
   */
  holds(id: string): boolean;
  /** The app being written. */
  readonly app: TransformFs;
  /** The template the content comes from (read-only; may be sparse). */
  readonly template: Pick<TransformFs, "exists" | "readText" | "list">;
  /**
   * Applies the app's names (package scope, worker name, display name) to
   * template text before it is inserted. Used by add/upgrade; at create the
   * engine runs the global rename phase instead.
   */
  render(text: string): string;
}

export interface TransformDefinition {
  readonly name: string;
  readonly phase: TransformPhase;
  run(context: TransformContext): void;
}

/** Transforms by name; the names are what `validateRegistry` checks. */
export type TransformTable = ReadonlyMap<string, TransformDefinition>;
