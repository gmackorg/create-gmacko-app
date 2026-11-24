import { describe, expect, it } from "vitest";
import {
  type CapabilityDefinition,
  CapabilityRegistry,
  FoundryError,
  RegistryValidationError,
  validateRegistry,
} from "../index.js";
import { analyticsCapabilities, registryOf, TRANSFORMS } from "./fixtures.js";

const cap = (
  id: string,
  extra: Partial<CapabilityDefinition> = {},
): CapabilityDefinition => ({
  id,
  version: 1,
  description: `${id} capability`,
  ...extra,
});

function issuesOf(capabilities: CapabilityDefinition[]) {
  try {
    registryOf(capabilities);
  } catch (error) {
    expect(error).toBeInstanceOf(RegistryValidationError);
    if (error instanceof FoundryError) return error.issues;
  }
  throw new Error("registry unexpectedly validated");
}

describe("validateRegistry", () => {
  it("accepts valid data and sorts capabilities by id", () => {
    const registry = registryOf([...analyticsCapabilities].reverse());
    expect(registry).toBeInstanceOf(CapabilityRegistry);
    expect(registry.capabilities.map((c) => c.id)).toEqual([
      "analytics.acme-native",
      "analytics.acme-web",
      "analytics.dataflare-native",
      "analytics.dataflare-web",
    ]);
    expect(registry.transforms).toEqual([...TRANSFORMS]);
  });

  it("cannot be constructed without validation", () => {
    // SAFETY: deliberately forging the private mint token to prove the guard.
    const forged = Symbol("gmacko.foundry.registry") as never;
    expect(() => new CapabilityRegistry(forged, [], [])).toThrow(TypeError);
  });

  it("rejects duplicate ids", () => {
    expect(issuesOf([cap("a"), cap("a")])).toContainEqual(
      expect.objectContaining({
        path: "capabilities[1].id",
        rule: "duplicate-id",
      }),
    );
  });

  it("rejects unknown transform names", () => {
    expect(
      issuesOf([cap("a", { transforms: ["rename-scope", "run-shell"] })]),
    ).toContainEqual(
      expect.objectContaining({
        path: "capabilities[0].transforms[1]",
        rule: "unknown-transform",
      }),
    );
  });

  it("rejects functions, accessors and non-plain values", () => {
    const withFunction = { ...cap("a"), apply: () => undefined };
    const withAccessor = Object.defineProperty({ ...cap("b") }, "description", {
      get: () => "computed",
      enumerable: true,
    });
    const withDate = { ...cap("c"), when: new Date(0) };
    // SAFETY: the point of this test is data that violates the declared type.
    const capabilities = [withFunction, withAccessor, withDate] as never;
    const issues = issuesOf(capabilities);
    expect(issues).toContainEqual(
      expect.objectContaining({
        path: "capabilities[0].apply",
        rule: "executable-value",
      }),
    );
    expect(issues).toContainEqual(
      expect.objectContaining({
        path: "capabilities[1].description",
        rule: "executable-value",
      }),
    );
    expect(issues).toContainEqual(
      expect.objectContaining({
        path: "capabilities[2].when",
        rule: "non-plain-value",
      }),
    );
    // Also refused by the strict schema: unknown executable field names.
    expect(issues).toContainEqual(
      expect.objectContaining({
        path: "capabilities[0].apply",
        rule: "unknown_key",
      }),
    );
  });

  it("rejects unknown requires and conflicts targets", () => {
    const issues = issuesOf([
      cap("a", {
        requires: [{ target: "nope" }],
        conflicts: [{ target: "ghost" }],
      }),
    ]);
    expect(issues).toContainEqual(
      expect.objectContaining({
        path: "capabilities[0].requires[0].target",
        rule: "unknown-target",
      }),
    );
    expect(issues).toContainEqual(
      expect.objectContaining({
        path: "capabilities[0].conflicts[0].target",
        rule: "unknown-target",
      }),
    );
  });

  it("accepts provides tokens as targets but rejects unsatisfiable versions", () => {
    expect(() =>
      registryOf([
        cap("a", { provides: ["feature"] }),
        cap("b", { requires: [{ target: "feature" }] }),
      ]),
    ).not.toThrow();
    const issues = issuesOf([
      cap("a"),
      cap("b", { requires: [{ target: "a", minVersion: 2 }] }),
    ]);
    expect(issues).toContainEqual(
      expect.objectContaining({
        path: "capabilities[1].requires[0].minVersion",
        rule: "unsatisfiable-version",
      }),
    );
  });

  it("rejects selectors over unknown spec paths", () => {
    const issues = issuesOf([
      cap("a", {
        when: {
          // SAFETY: a misspelt path the type rejects; the point is the runtime check.
          path: "integrations.strype" as never,
          equals: true,
        },
      }),
    ]);
    expect(issues.some((i) => i.path.startsWith("capabilities[0].when"))).toBe(
      true,
    );
  });

  it("rejects overlapping file and package ownership", () => {
    const issues = issuesOf([
      cap("a", { packages: ["packages/payments"] }),
      cap("b", { files: ["packages/payments/src/index.ts"] }),
      cap("c", { files: ["README.md"] }),
      cap("d", { files: ["README.md"] }),
    ]);
    expect(issues).toContainEqual(
      expect.objectContaining({
        path: "capabilities[1].files[0]",
        rule: "overlapping-ownership",
      }),
    );
    expect(issues).toContainEqual(
      expect.objectContaining({
        path: "capabilities[3].files[0]",
        rule: "overlapping-ownership",
      }),
    );
  });

  it("rejects a region inside a file another capability owns whole", () => {
    const issues = issuesOf([
      cap("a", { files: ["apps/web/wrangler.jsonc"] }),
      cap("b", {
        regions: [
          { kind: "json", file: "apps/web/wrangler.jsonc", pointer: "/vars" },
        ],
      }),
    ]);
    expect(issues).toContainEqual(
      expect.objectContaining({
        path: "capabilities[1].regions[0]",
        rule: "overlapping-ownership",
      }),
    );
  });

  it("allows distinct array elements by semantic key and rejects overlaps", () => {
    const file = "apps/web/wrangler.jsonc";
    expect(() =>
      registryOf([
        cap("a", {
          regions: [
            {
              kind: "json",
              file,
              pointer: "/r2_buckets",
              select: { key: "binding", value: "UPLOADS" },
            },
          ],
        }),
        cap("b", {
          regions: [
            {
              kind: "json",
              file,
              pointer: "/r2_buckets",
              select: { key: "binding", value: "AVATARS" },
            },
          ],
        }),
      ]),
    ).not.toThrow();

    const sameElement = issuesOf([
      cap("a", {
        regions: [
          {
            kind: "json",
            file,
            pointer: "/r2_buckets",
            select: { key: "binding", value: "UPLOADS" },
          },
        ],
      }),
      cap("b", {
        regions: [
          {
            kind: "json",
            file,
            pointer: "/r2_buckets",
            select: { key: "binding", value: "UPLOADS" },
          },
        ],
      }),
    ]);
    expect(sameElement).toContainEqual(
      expect.objectContaining({
        path: "capabilities[1].regions[0]",
        rule: "overlapping-ownership",
      }),
    );

    const nested = issuesOf([
      cap("a", { regions: [{ kind: "json", file, pointer: "/vars" }] }),
      cap("b", {
        regions: [{ kind: "json", file, pointer: "/vars/ACME_HOST" }],
      }),
    ]);
    expect(nested).toContainEqual(
      expect.objectContaining({
        path: "capabilities[1].regions[0]",
        rule: "overlapping-ownership",
      }),
    );

    const wholeArray = issuesOf([
      cap("a", { regions: [{ kind: "json", file, pointer: "/r2_buckets" }] }),
      cap("b", {
        regions: [
          {
            kind: "json",
            file,
            pointer: "/r2_buckets",
            select: { key: "binding", value: "X" },
          },
        ],
      }),
    ]);
    expect(wholeArray).toContainEqual(
      expect.objectContaining({
        path: "capabilities[1].regions[0]",
        rule: "overlapping-ownership",
      }),
    );
  });

  it("rejects duplicate regions within one capability", () => {
    const region = {
      kind: "marker" as const,
      file: "apps/web/src/main.ts",
      id: "a",
    };
    expect(issuesOf([cap("a", { regions: [region, region] })])).toContainEqual(
      expect.objectContaining({
        path: "capabilities[0].regions[1]",
        rule: "duplicate-ownership",
      }),
    );
  });

  it("rejects array-index pointers", () => {
    const issues = issuesOf([
      cap("a", {
        regions: [
          { kind: "json", file: "package.json", pointer: "/workspaces/0" },
        ],
      }),
    ]);
    expect(issues).toContainEqual(
      expect.objectContaining({
        path: "capabilities[0].regions[0].pointer",
        rule: "json-pointer-index",
      }),
    );
  });

  it("rejects a marker id that belongs to another capability", () => {
    const issues = issuesOf([
      cap("a", {
        regions: [{ kind: "marker", file: "apps/web/src/main.ts", id: "b" }],
      }),
      cap("b"),
    ]);
    expect(issues).toContainEqual(
      expect.objectContaining({
        path: "capabilities[0].regions[0].id",
        rule: "marker-id",
      }),
    );
  });

  it("rejects paths that escape the repo root everywhere they appear", () => {
    const issues = issuesOf([
      cap("a", {
        packages: ["../outside"],
        files: ["/etc/hosts"],
        transformInputs: ["apps/../../x"],
        regions: [{ kind: "marker", file: "..\\evil.ts", id: "a" }],
      }),
    ]);
    for (const path of [
      "capabilities[0].packages[0]",
      "capabilities[0].files[0]",
      "capabilities[0].transformInputs[0]",
      "capabilities[0].regions[0].file",
    ]) {
      expect(issues).toContainEqual(
        expect.objectContaining({ path, rule: "path-escape" }),
      );
    }
  });

  it("rejects secret values posing as names", () => {
    expect(
      issuesOf([cap("a", { secrets: ["sk_live_abc123"] })]),
    ).toContainEqual(
      expect.objectContaining({
        path: "capabilities[0].secrets[0]",
        rule: "env-name",
      }),
    );
  });

  it("validates with the transforms it is given", () => {
    expect(() =>
      validateRegistry({ capabilities: [cap("a", { transforms: ["x"] })] }, [
        "x",
      ]),
    ).not.toThrow();
  });
});
