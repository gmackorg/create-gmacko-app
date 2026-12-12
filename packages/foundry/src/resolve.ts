import { evaluateSelector, type Region, regionId } from "./capability.js";
import { compareStrings, type FoundryIssue, ResolveError } from "./errors.js";
import { digest } from "./hash.js";
import type { CapabilityRegistry } from "./registry.js";
import type { AppSpec } from "./spec.js";
import { FOUNDRY_SPEC_VERSION } from "./spec.js";

export interface DesiredRequirement {
  readonly target: string;
  readonly minVersion?: number;
  /** Selected capabilities that satisfy it (id match or provides), sorted. */
  readonly satisfiedBy: readonly string[];
}

export interface DesiredRegion {
  readonly id: string;
  readonly region: Region;
}

export interface DesiredCapability {
  readonly id: string;
  readonly version: number;
  readonly provides: readonly string[];
  readonly requires: readonly DesiredRequirement[];
  readonly packages: readonly string[];
  readonly files: readonly string[];
  readonly regions: readonly DesiredRegion[];
  readonly secrets: readonly string[];
  readonly transforms: readonly string[];
  readonly transformInputs: readonly string[];
}

export interface DesiredState {
  readonly specVersion: typeof FOUNDRY_SPEC_VERSION;
  /** sha256 of the canonical spec JSON. */
  readonly specDigest: string;
  /** Selected capabilities, sorted by id. */
  readonly capabilities: readonly DesiredCapability[];
  /** Every secret name the selection needs, sorted and unique. */
  readonly secrets: readonly string[];
}

const sorted = (values: readonly string[]) =>
  [...new Set(values)].sort(compareStrings);

/**
 * Spec + validated registry → desired state. Pure and deterministic: no
 * clock, randomness, network or fs; equal inputs give byte-identical JSON.
 * Throws `ResolveError` for unmet requirements and unwaived conflicts.
 * Requirements are never auto-selected: the spec stays the only source of
 * what is installed, so a missing requirement is an error to fix there.
 */
export function resolve(
  spec: AppSpec,
  registry: CapabilityRegistry,
): DesiredState {
  const selected = registry.capabilities.filter(
    (capability) =>
      capability.when === undefined || evaluateSelector(capability.when, spec),
  );
  const matches = (target: string) =>
    selected.filter((c) => c.id === target || c.provides.includes(target));

  const issues: FoundryIssue[] = [];
  const desired: DesiredCapability[] = [];
  const reported = new Set<string>();

  for (const capability of selected) {
    const requires: DesiredRequirement[] = [];
    for (const requirement of capability.requires) {
      const providers = matches(requirement.target);
      if (providers.length === 0) {
        issues.push({
          path: `${capability.id}.requires`,
          rule: "missing-requirement",
          message: `"${capability.id}" requires "${requirement.target}", which the spec does not select`,
        });
      }
      if (requirement.minVersion !== undefined) {
        for (const provider of providers) {
          if (provider.version < requirement.minVersion) {
            issues.push({
              path: `${capability.id}.requires`,
              rule: "version-too-low",
              message: `"${capability.id}" requires "${provider.id}"@${requirement.minVersion}; registry has ${provider.version}`,
            });
          }
        }
      }
      const satisfiedBy = sorted(providers.map((p) => p.id));
      requires.push(
        requirement.minVersion === undefined
          ? { target: requirement.target, satisfiedBy }
          : {
              target: requirement.target,
              minVersion: requirement.minVersion,
              satisfiedBy,
            },
      );
    }

    for (const conflict of capability.conflicts) {
      if (
        conflict.unless !== undefined &&
        evaluateSelector(conflict.unless, spec)
      )
        continue;
      for (const other of matches(conflict.target)) {
        if (other.id === capability.id) continue;
        const pair = [capability.id, other.id]
          .sort(compareStrings)
          .join(" <> ");
        if (reported.has(pair)) continue;
        reported.add(pair);
        issues.push({
          path: `${capability.id}.conflicts`,
          rule: "conflict",
          message: `"${capability.id}" conflicts with "${other.id}" (${conflict.target})`,
        });
      }
    }

    desired.push({
      id: capability.id,
      version: capability.version,
      provides: sorted(capability.provides),
      requires: [...requires].sort((a, b) =>
        compareStrings(a.target, b.target),
      ),
      packages: sorted(capability.packages),
      files: sorted(capability.files),
      regions: capability.regions
        .map((region) => ({ id: regionId(region), region }))
        .sort((a, b) => compareStrings(a.id, b.id)),
      secrets: sorted(capability.secrets),
      transforms: sorted(capability.transforms),
      transformInputs: sorted(capability.transformInputs),
    });
  }

  if (issues.length > 0) throw new ResolveError(issues);

  desired.sort((a, b) => compareStrings(a.id, b.id));
  return {
    specVersion: FOUNDRY_SPEC_VERSION,
    specDigest: digest(spec),
    capabilities: desired,
    secrets: sorted(desired.flatMap((c) => c.secrets)),
  };
}
