import { describe, expect, it } from "vitest";
import {
  type CapabilityDefinition,
  FoundryError,
  ResolveError,
  resolve,
} from "../index.js";
import { analyticsCapabilities, registryOf, spec } from "./fixtures.js";

const cap = (
  id: string,
  extra: Partial<CapabilityDefinition> = {},
): CapabilityDefinition => ({
  id,
  version: 1,
  description: `${id} capability`,
  ...extra,
});

function resolveIssues(run: () => void) {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(ResolveError);
    if (error instanceof FoundryError) return error.issues;
  }
  throw new Error("resolve unexpectedly succeeded");
}

const billing = [
  cap("core"),
  cap("payments", {
    when: { path: "integrations.stripe", equals: true },
    packages: ["packages/payments"],
    secrets: ["STRIPE_SECRET_KEY"],
  }),
  cap("saas.billing", {
    when: { path: "saas.billing", equals: true },
    requires: [{ target: "payments", minVersion: 1 }, { target: "core" }],
    files: ["apps/web/src/routes/billing.tsx"],
    secrets: ["STRIPE_WEBHOOK_SECRET"],
  }),
];

describe("resolve", () => {
  it("selects capabilities by their `when` selectors", () => {
    const desired = resolve(spec(), registryOf(billing));
    expect(desired.capabilities.map((c) => c.id)).toEqual(["core"]);
  });

  it("satisfies requirements from the selected set", () => {
    const desired = resolve(
      spec((d) => {
        d.integrations.stripe = true;
        d.saas.billing = true;
      }),
      registryOf(billing),
    );
    expect(desired.capabilities.map((c) => c.id)).toEqual([
      "core",
      "payments",
      "saas.billing",
    ]);
    expect(desired.capabilities[2]?.requires).toEqual([
      { target: "core", satisfiedBy: ["core"] },
      { target: "payments", minVersion: 1, satisfiedBy: ["payments"] },
    ]);
    expect(desired.secrets).toEqual([
      "STRIPE_SECRET_KEY",
      "STRIPE_WEBHOOK_SECRET",
    ]);
  });

  it("reports a requirement the spec does not select (no auto-selection)", () => {
    const issues = resolveIssues(() =>
      resolve(
        spec((d) => {
          d.saas.billing = true;
        }),
        registryOf(billing),
      ),
    );
    expect(issues).toContainEqual(
      expect.objectContaining({
        path: "saas.billing.requires",
        rule: "missing-requirement",
      }),
    );
  });

  it("rejects conflicting selections", () => {
    const issues = resolveIssues(() =>
      resolve(
        spec((d) => {
          d.analytics.web = ["dataflare"]; // the recommended preset still implies Acme
        }),
        registryOf(analyticsCapabilities),
      ),
    );
    expect(issues).toEqual([
      expect.objectContaining({
        rule: "conflict",
        message: expect.stringContaining("analytics.acme-web"),
      }),
    ]);
  });

  it("allows explicit dual instrumentation on one platform", () => {
    const desired = resolve(
      spec((d) => {
        d.analytics.web = ["acme", "dataflare"];
      }),
      registryOf(analyticsCapabilities),
    );
    expect(desired.capabilities.map((c) => c.id)).toEqual([
      "analytics.acme-web",
      "analytics.dataflare-native",
      "analytics.dataflare-web",
    ]);
  });

  it("never conflicts across platforms", () => {
    const desired = resolve(
      spec((d) => {
        d.preset = "custom";
        d.analytics.web = ["dataflare"];
        d.analytics.native = ["acme"];
      }),
      registryOf(analyticsCapabilities),
    );
    expect(desired.capabilities.map((c) => c.id)).toEqual([
      "analytics.acme-native",
      "analytics.dataflare-web",
    ]);
  });

  it("is deterministic: same inputs give byte-identical JSON", () => {
    const input = () =>
      spec((d) => {
        d.integrations.stripe = true;
        d.saas.billing = true;
        d.analytics.web = ["acme", "dataflare"];
      });
    const first = JSON.stringify(
      resolve(input(), registryOf([...billing, ...analyticsCapabilities])),
    );
    const second = JSON.stringify(
      resolve(
        input(),
        registryOf([...analyticsCapabilities, ...billing].reverse()),
      ),
    );
    expect(second).toBe(first);
    expect(JSON.parse(first).specDigest).toMatch(/^[0-9a-f]{64}$/);
  });
});
