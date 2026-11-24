import {
  type Capability,
  type CapabilityDefinition,
  CapabilitySchema,
  type Region,
  regionId,
} from "./capability.js";
import {
  compareStrings,
  type FoundryIssue,
  RegistryValidationError,
} from "./errors.js";
import { isSameOrBelow } from "./paths.js";
import { collectIssues } from "./schema-issues.js";

/** Not exported: only `validateRegistry` can mint a registry. */
const MINT: unique symbol = Symbol("gmacko.foundry.registry");

/**
 * A registry that passed `validateRegistry`. The private field makes the
 * type nominal and the constructor needs a module-private token, so
 * `resolve` can only ever see validated capability data.
 */
export class CapabilityRegistry {
  readonly #mint: typeof MINT;
  readonly capabilities: readonly Capability[];
  readonly transforms: readonly string[];

  constructor(
    mint: typeof MINT,
    capabilities: readonly Capability[],
    transforms: readonly string[],
  ) {
    if (mint !== MINT) {
      throw new TypeError("CapabilityRegistry is created by validateRegistry");
    }
    this.#mint = mint;
    this.capabilities = capabilities;
    this.transforms = transforms;
  }

  /** True for every instance; present so the private brand is read. */
  get isValidated(): boolean {
    return this.#mint === MINT;
  }
}

export interface RegistrySource {
  readonly capabilities: readonly CapabilityDefinition[];
  /**
   * Stub file contents by stub id, written in place of an absent
   * capability's owned files (see `absent.stubs`). Plain strings only.
   */
  readonly stubs?: Readonly<Record<string, string>>;
}

/**
 * Validates capability data and returns the registry, sorted by id, or
 * throws `RegistryValidationError` listing every problem: executable or
 * non-plain values, schema violations (including paths escaping the repo
 * root), duplicate ids, unknown transforms, unknown or ambiguous
 * requires/conflicts targets, unsatisfiable versions, and overlapping or
 * duplicate ownership of packages, files and regions.
 */
export function validateRegistry(
  source: RegistrySource,
  knownTransforms: readonly string[],
): CapabilityRegistry {
  const issues: FoundryIssue[] = [];
  findExecutableValues(source, "", issues);

  const capabilities: Capability[] = [];
  const indexOf = new Map<Capability, number>();
  source.capabilities.forEach((definition, index) => {
    const result = CapabilitySchema.safeParse(definition);
    if (!result.success) {
      for (const issue of collectIssues(result.error.issues)) {
        const prefix = `capabilities[${index}]`;
        issues.push({
          ...issue,
          path: issue.path ? `${prefix}.${issue.path}` : prefix,
        });
      }
      return;
    }
    const c = result.data;
    const capability: Capability = {
      id: c.id,
      version: c.version,
      description: c.description,
      when: c.when,
      provides: c.provides ?? [],
      requires: c.requires ?? [],
      conflicts: c.conflicts ?? [],
      packages: c.packages ?? [],
      files: c.files ?? [],
      regions: c.regions ?? [],
      secrets: c.secrets ?? [],
      transforms: c.transforms ?? [],
      transformInputs: c.transformInputs ?? [],
      absent: {
        stubs: c.absent?.stubs ?? [],
        retainUnlessPruned: c.absent?.retainUnlessPruned ?? false,
      },
    };
    capability.absent.stubs.forEach((entry, i) => {
      if (!Object.hasOwn(source.stubs ?? {}, entry.stub)) {
        issues.push({
          path: `capabilities[${index}].absent.stubs[${i}].stub`,
          rule: "unknown-stub",
          message: `stub "${entry.stub}" is not in the registry's stub table`,
        });
      }
    });
    capabilities.push(capability);
    indexOf.set(capability, index);
  });

  const at = (capability: Capability, field: string) =>
    `capabilities[${indexOf.get(capability) ?? -1}]${field ? `.${field}` : ""}`;

  // Ids and feature tokens.
  const byId = new Map<string, Capability>();
  for (const capability of capabilities) {
    if (byId.has(capability.id)) {
      issues.push({
        path: at(capability, "id"),
        rule: "duplicate-id",
        message: `capability id "${capability.id}" is defined more than once`,
      });
    } else {
      byId.set(capability.id, capability);
    }
  }
  const tokens = new Set<string>();
  for (const capability of capabilities) {
    capability.provides.forEach((token, i) => {
      tokens.add(token);
      if (byId.has(token)) {
        issues.push({
          path: at(capability, `provides[${i}]`),
          rule: "ambiguous-token",
          message: `"${token}" is also a capability id; provides tokens and ids must not collide`,
        });
      }
    });
  }

  const known = new Set(knownTransforms);
  for (const capability of capabilities) {
    capability.transforms.forEach((name, i) => {
      if (!known.has(name)) {
        issues.push({
          path: at(capability, `transforms[${i}]`),
          rule: "unknown-transform",
          message: `transform "${name}" is not registered with the engine`,
        });
      }
    });
    capability.requires.forEach((requirement, i) => {
      const path = at(capability, `requires[${i}].target`);
      const target = byId.get(requirement.target);
      if (!target && !tokens.has(requirement.target)) {
        issues.push({
          path,
          rule: "unknown-target",
          message: `requires "${requirement.target}", which no capability is or provides`,
        });
        return;
      }
      if (requirement.minVersion !== undefined) {
        if (!target) {
          issues.push({
            path: at(capability, `requires[${i}].minVersion`),
            rule: "version-on-token",
            message:
              "minVersion applies to capability ids, not provides tokens",
          });
        } else if (target.version < requirement.minVersion) {
          issues.push({
            path: at(capability, `requires[${i}].minVersion`),
            rule: "unsatisfiable-version",
            message: `"${target.id}" is version ${target.version}; ${requirement.minVersion} can never be met`,
          });
        }
      }
      if (requirement.target === capability.id) {
        issues.push({
          path,
          rule: "self-reference",
          message: "a capability cannot require itself",
        });
      }
    });
    capability.conflicts.forEach((conflict, i) => {
      const path = at(capability, `conflicts[${i}].target`);
      if (!byId.has(conflict.target) && !tokens.has(conflict.target)) {
        issues.push({
          path,
          rule: "unknown-target",
          message: `conflicts with "${conflict.target}", which no capability is or provides`,
        });
      }
      if (conflict.target === capability.id) {
        issues.push({
          path,
          rule: "self-reference",
          message: "a capability cannot conflict with itself",
        });
      }
    });
  }

  checkOwnership(capabilities, at, issues);

  if (issues.length > 0) throw new RegistryValidationError(issues);

  const sorted = [...capabilities].sort((a, b) => compareStrings(a.id, b.id));
  return new CapabilityRegistry(MINT, sorted, [...known].sort());
}

/** One thing a capability owns, with where it was declared. */
type Claim =
  | {
      readonly kind: "path";
      readonly capability: Capability;
      readonly at: string;
      readonly path: string;
    }
  | {
      readonly kind: "region";
      readonly capability: Capability;
      readonly at: string;
      readonly region: Region;
      readonly id: string;
    };

function checkOwnership(
  capabilities: readonly Capability[],
  at: (capability: Capability, field: string) => string,
  issues: FoundryIssue[],
): void {
  const claims: Claim[] = [];
  for (const capability of capabilities) {
    capability.packages.forEach((path, i) => {
      claims.push({
        kind: "path",
        capability,
        at: at(capability, `packages[${i}]`),
        path,
      });
    });
    capability.files.forEach((path, i) => {
      claims.push({
        kind: "path",
        capability,
        at: at(capability, `files[${i}]`),
        path,
      });
    });
    capability.regions.forEach((region, i) => {
      claims.push({
        kind: "region",
        capability,
        at: at(capability, `regions[${i}]`),
        region,
        id: regionId(region),
      });
      if (
        region.kind === "marker" &&
        region.id !== capability.id &&
        !region.id.startsWith(`${capability.id}.`)
      ) {
        issues.push({
          path: at(capability, `regions[${i}].id`),
          rule: "marker-id",
          message: `marker id must be "${capability.id}" or start with "${capability.id}."`,
        });
      }
    });
  }

  for (let i = 0; i < claims.length; i += 1) {
    for (let j = i + 1; j < claims.length; j += 1) {
      const a = claims[i];
      const b = claims[j];
      if (!a || !b) continue;
      const same = a.capability === b.capability;
      const verdict = overlap(a, b);
      if (verdict === "none") continue;
      if (same && verdict !== "duplicate") continue;
      issues.push({
        path: b.at,
        rule: same ? "duplicate-ownership" : "overlapping-ownership",
        message: same
          ? `declared twice in "${a.capability.id}" (also ${a.at})`
          : `overlaps ${a.at} owned by "${a.capability.id}"`,
      });
    }
  }
}

function overlap(a: Claim, b: Claim): "none" | "duplicate" | "overlap" {
  if (a.kind === "path" && b.kind === "path") {
    if (a.path === b.path) return "duplicate";
    return isSameOrBelow(a.path, b.path) || isSameOrBelow(b.path, a.path)
      ? "overlap"
      : "none";
  }
  if (a.kind === "path" && b.kind === "region") {
    return isSameOrBelow(a.path, b.region.file) ? "overlap" : "none";
  }
  if (a.kind === "region" && b.kind === "path") {
    return isSameOrBelow(b.path, a.region.file) ? "overlap" : "none";
  }
  if (a.kind !== "region" || b.kind !== "region") return "none";
  if (a.region.file !== b.region.file) return "none";
  if (a.id === b.id) return "duplicate";
  if (a.region.kind === "marker" && b.region.kind === "marker") {
    return "none"; // distinct marker ids never overlap
  }
  if (a.region.kind !== "json" || b.region.kind !== "json") {
    return "overlap"; // JSON and marker ownership of one file: ambiguous
  }
  const pa = a.region.pointer;
  const pb = b.region.pointer;
  if (pa === pb) {
    const sa = a.region.select;
    const sb = b.region.select;
    // Distinct elements of one array, picked by the same key field.
    if (sa && sb && sa.key === sb.key && sa.value !== sb.value) return "none";
    return "overlap";
  }
  return isSameOrBelow(pa, pb) || isSameOrBelow(pb, pa) ? "overlap" : "none";
}

/**
 * Capability modules are data. Functions, accessors and non-plain objects
 * (class instances, Map, Date, RegExp) are executable or opaque and are
 * refused before schema validation.
 */
function findExecutableValues(
  // oxlint-disable-next-line anti-slop/no-unknown-parameters -- this walker is the boundary that proves authored registry data holds no executable values; it must accept anything.
  value: unknown,
  path: string,
  issues: FoundryIssue[],
): void {
  if (value instanceof Function) {
    issues.push({
      path,
      rule: "executable-value",
      message:
        "capabilities are data; functions are not allowed (name an engine transform instead)",
    });
    return;
  }
  if (value === null || !(value instanceof Object)) return;
  if (Array.isArray(value)) {
    value.forEach((item, i) => {
      findExecutableValues(item, `${path}[${i}]`, issues);
    });
    return;
  }
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) {
    issues.push({
      path,
      rule: "non-plain-value",
      message: "only plain objects, arrays and scalars are allowed",
    });
    return;
  }
  for (const [key, descriptor] of Object.entries(
    Object.getOwnPropertyDescriptors(value),
  )) {
    const child = path ? `${path}.${key}` : key;
    if (descriptor.get || descriptor.set) {
      issues.push({
        path: child,
        rule: "executable-value",
        message: "accessor properties are not allowed",
      });
      continue;
    }
    findExecutableValues(descriptor.value, child, issues);
  }
}
