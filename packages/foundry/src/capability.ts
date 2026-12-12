import * as z from "zod/mini";
import { isJsonObject, type JsonValue } from "./hash.js";
import { rule } from "./schema-issues.js";
import { type AppSpec, repoPath, SPEC_SELECTOR_PATHS } from "./spec.js";

/**
 * A capability is DATA: which spec choices select it, what it provides and
 * needs, and which paths, JSON regions and marker regions of the generated
 * app it owns. It has no functions; the one generic engine plans, applies
 * and verifies every capability the same way, and anything exceptional is a
 * transform the engine registers and the capability names.
 */

const ID = /^[a-z][a-z0-9]*(?:[-.][a-z0-9]+)*$/;
const ENV_NAME = /^[A-Z][A-Z0-9_]*$/;
const TRANSFORM_NAME = /^[a-z][a-z0-9]*(?:[-:][a-z0-9]+)*$/;

export const capabilityId = () =>
  z
    .string()
    .check(
      z.refine(
        (v) => ID.test(v),
        rule(
          "capability-id",
          "must be lower-case kebab/dot case, e.g. analytics.native",
        ),
      ),
    );

/** A scalar a selector compares a spec field against. */
export type SelectorScalar = string | number | boolean | null;

/**
 * A declarative predicate over the spec.
 * - `{ path, equals }`: the field equals the value (`null` also matches an
 *   absent optional field);
 * - `{ path, contains }`: the field is an array containing the value;
 * - `{ path, in }`: the field equals one of the values;
 * - `allOf` / `anyOf` / `not` combine selectors (`allOf: []` is true).
 */
export type Selector =
  | { readonly path: SpecSelectorPathName; readonly equals: SelectorScalar }
  | { readonly path: SpecSelectorPathName; readonly contains: string }
  | {
      readonly path: SpecSelectorPathName;
      readonly in: readonly SelectorScalar[];
    }
  | { readonly allOf: readonly Selector[] }
  | { readonly anyOf: readonly Selector[] }
  | { readonly not: Selector };

type SpecSelectorPathName = (typeof SPEC_SELECTOR_PATHS)[number];

const selectorPath = z.enum(SPEC_SELECTOR_PATHS);
const scalar = z.union([z.string(), z.number(), z.boolean(), z.null()]);

export const SelectorSchema: z.ZodMiniType<Selector> = z.union([
  z.strictObject({ path: selectorPath, equals: scalar }),
  z.strictObject({ path: selectorPath, contains: z.string() }),
  z.strictObject({ path: selectorPath, in: z.array(scalar) }),
  z.strictObject({
    get allOf() {
      return z.array(SelectorSchema);
    },
  }),
  z.strictObject({
    get anyOf() {
      return z.array(SelectorSchema);
    },
  }),
  z.strictObject({
    get not() {
      return SelectorSchema;
    },
  }),
]);

/**
 * RFC 6901 pointer into a JSON/JSONC document. Never the whole document
 * (own the file instead) and never an array index: array elements are
 * addressed semantically with `select`.
 */
const jsonPointer = z.string().check(
  z.superRefine((value: string, ctx) => {
    const fail = (message: string, ruleName: string) =>
      ctx.issues.push({
        code: "custom",
        input: value,
        message,
        params: { rule: ruleName },
      });
    if (!value.startsWith("/")) {
      fail(
        "must start with '/' (use `files` to own a whole document)",
        "json-pointer",
      );
      return;
    }
    const segments = value.slice(1).split("/");
    for (const segment of segments) {
      if (/~(?![01])/.test(segment))
        fail(`segment "${segment}" has an invalid ~ escape`, "json-pointer");
      if (segment === "") fail("empty segment", "json-pointer");
      if (/^(?:\d+|-)$/.test(segment)) {
        fail(
          `segment "${segment}" addresses an array by index; use select: { key, value }`,
          "json-pointer-index",
        );
      }
    }
  }),
);

export const JsonRegionSchema = z.strictObject({
  kind: z.literal("json"),
  file: repoPath(),
  pointer: jsonPointer,
  /** Own the array element whose `key` field equals `value`. */
  select: z.optional(
    z.strictObject({
      key: z.string().check(z.minLength(1)),
      value: z.string().check(z.minLength(1)),
    }),
  ),
});

/** Text between `gmacko:begin <id>` and `gmacko:end <id>` comment markers. */
export const MarkerRegionSchema = z.strictObject({
  kind: z.literal("marker"),
  file: repoPath(),
  id: capabilityId(),
});

export const RegionSchema = z.discriminatedUnion("kind", [
  JsonRegionSchema,
  MarkerRegionSchema,
]);

export type JsonRegion = z.infer<typeof JsonRegionSchema>;
export type MarkerRegion = z.infer<typeof MarkerRegionSchema>;
export type Region = z.infer<typeof RegionSchema>;

export const CapabilitySchema = z.strictObject({
  id: capabilityId(),
  version: z.number().check(z.int(), z.gte(1)),
  description: z.string().check(z.minLength(1)),
  /** Absent: always selected. */
  when: z.optional(SelectorSchema),
  /** Feature tokens other capabilities can require or conflict with. */
  provides: z.optional(z.array(capabilityId())),
  requires: z.optional(
    z.array(
      z.strictObject({
        /** A capability id or a `provides` token. */
        target: capabilityId(),
        /** Only for capability-id targets: the lowest acceptable version. */
        minVersion: z.optional(z.number().check(z.int(), z.gte(1))),
      }),
    ),
  ),
  conflicts: z.optional(
    z.array(
      z.strictObject({
        target: capabilityId(),
        /** The conflict is waived when this selector holds for the spec. */
        unless: z.optional(SelectorSchema),
      }),
    ),
  ),
  /** Workspace directories the capability owns outright. */
  packages: z.optional(z.array(repoPath())),
  /** Whole files the capability owns. */
  files: z.optional(z.array(repoPath())),
  regions: z.optional(z.array(RegionSchema)),
  /** Environment variable NAMES the capability needs; never values. */
  secrets: z.optional(
    z.array(
      z
        .string()
        .check(
          z.refine(
            (v) => ENV_NAME.test(v),
            rule(
              "env-name",
              "must be an UPPER_SNAKE environment variable name",
            ),
          ),
        ),
    ),
  ),
  /** Engine-registered transforms, by name. */
  transforms: z.optional(
    z.array(
      z
        .string()
        .check(
          z.refine(
            (v) => TRANSFORM_NAME.test(v),
            rule("transform-name", "must be a kebab-case transform name"),
          ),
        ),
    ),
  ),
  /** Repo paths those transforms read. */
  transformInputs: z.optional(z.array(repoPath())),
  /**
   * What the generated app holds while this capability is NOT selected.
   * - `stubs`: files written in place of owned files (by stub id from the
   *   registry's stub table), deleted again when the capability is added.
   * Marker regions of an absent capability keep their begin/end markers with
   * an empty body so `add` can re-insert at the same place; JSON regions of an
   * absent capability are removed entirely.
   * - `retainUnlessPruned`: an optional integration. A `create` that does
   *   not prune (`create-gmacko-app` without `--prune`) leaves its content
   *   as the template has it, inert behind the integration flag; only a
   *   pruning create removes it. Every other verb treats it like any
   *   capability.
   */
  absent: z.optional(
    z.strictObject({
      stubs: z.optional(
        z.array(z.strictObject({ path: repoPath(), stub: capabilityId() })),
      ),
      retainUnlessPruned: z.optional(z.boolean()),
    }),
  ),
});

/** A capability as authored: optional lists may be omitted. */
export type CapabilityDefinition = z.input<typeof CapabilitySchema>;

/** A validated capability with every list present. */
export interface Capability {
  readonly id: string;
  readonly version: number;
  readonly description: string;
  readonly when: Selector | undefined;
  readonly provides: readonly string[];
  readonly requires: readonly {
    readonly target: string;
    readonly minVersion?: number | undefined;
  }[];
  readonly conflicts: readonly {
    readonly target: string;
    readonly unless?: Selector | undefined;
  }[];
  readonly packages: readonly string[];
  readonly files: readonly string[];
  readonly regions: readonly Region[];
  readonly secrets: readonly string[];
  readonly transforms: readonly string[];
  readonly transformInputs: readonly string[];
  readonly absent: {
    readonly stubs: readonly { readonly path: string; readonly stub: string }[];
    readonly retainUnlessPruned: boolean;
  };
}

/**
 * Stable id of an owned region, used as the lock key:
 * - `json:<file>#<pointer>` or `json:<file>#<pointer>|<key>=<value>`
 *   (value percent-encoded);
 * - `marker:<file>#<id>`.
 */
export function regionId(region: Region): string {
  if (region.kind === "marker") return `marker:${region.file}#${region.id}`;
  const base = `json:${region.file}#${region.pointer}`;
  return region.select === undefined
    ? base
    : `${base}|${region.select.key}=${encodeURIComponent(region.select.value)}`;
}

const REGION_ID = /^(json|marker):([^#]+)#(.+)$/;

/** The file a region id lives in, or `null` when the id is malformed. */
export function regionIdFile(id: string): string | null {
  const match = REGION_ID.exec(id);
  return match?.[2] ?? null;
}

function specField(
  spec: AppSpec,
  path: SpecSelectorPathName,
): JsonValue | undefined {
  let node: JsonValue | undefined = spec;
  for (const segment of path.split(".")) {
    if (node === undefined || !isJsonObject(node)) return undefined;
    node = node[segment];
  }
  return node;
}

/** Evaluates a selector against a spec. Pure. */
export function evaluateSelector(selector: Selector, spec: AppSpec): boolean {
  if ("allOf" in selector)
    return selector.allOf.every((s) => evaluateSelector(s, spec));
  if ("anyOf" in selector)
    return selector.anyOf.some((s) => evaluateSelector(s, spec));
  if ("not" in selector) return !evaluateSelector(selector.not, spec);
  const value = specField(spec, selector.path);
  if ("equals" in selector) {
    return selector.equals === null
      ? value === null || value === undefined
      : value === selector.equals;
  }
  if ("contains" in selector) {
    return Array.isArray(value) && value.includes(selector.contains);
  }
  return selector.in.some((candidate) => candidate === value);
}
