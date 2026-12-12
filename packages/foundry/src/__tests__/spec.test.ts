import { describe, expect, it } from "vitest";
import {
  FoundryError,
  type JsonValue,
  parseSpec,
  SPEC_SELECTOR_PATHS,
  SpecValidationError,
} from "../index.js";
import { type SpecInput, spec, specInput } from "./fixtures.js";

function issuesOf(text: string) {
  try {
    parseSpec(text);
  } catch (error) {
    expect(error).toBeInstanceOf(SpecValidationError);
    if (error instanceof FoundryError) return error.issues;
  }
  throw new Error("spec unexpectedly parsed");
}

function issuesFor(edit: (draft: SpecInput) => void) {
  const draft = specInput();
  edit(draft);
  return issuesOf(JSON.stringify(draft));
}

type FieldValue = JsonValue | undefined;

/** The valid spec as JSON text with one field (dotted path) replaced. */
function withField(path: string, value: FieldValue): string {
  const root = JSON.parse(JSON.stringify(specInput()));
  const segments = path.split(".");
  const last = segments.pop() ?? "";
  let node = root;
  for (const segment of segments) node = node[segment];
  node[last] = value;
  return JSON.stringify(root);
}

// Each case replaces ONE field of a valid spec; the error must name that
// field's path and the rule that failed.
const cases: Array<[string, FieldValue, string, string]> = [
  ["version", 2, "version", "invalid_value"],
  ["name", "Acme", "name", "npm-name"],
  ["name", "node_modules", "name", "npm-name"],
  ["name", "a".repeat(215), "name", "too_big"],
  ["displayName", "", "displayName", "too_small"],
  ["displayName", "bad\nname", "displayName", "printable"],
  ["packageScope", "acme", "packageScope", "npm-scope"],
  ["preset", "maximal", "preset", "invalid_value"],
  ["platforms.web", "yes", "platforms.web", "invalid_type"],
  ["integrations.sentry", 1, "integrations.sentry", "invalid_type"],
  ["integrations.stripe", "true", "integrations.stripe", "invalid_type"],
  ["integrations.revenuecat", null, "integrations.revenuecat", "invalid_type"],
  [
    "integrations.notifications",
    0,
    "integrations.notifications",
    "invalid_type",
  ],
  [
    "integrations.email.provider",
    "mailgun",
    "integrations.email.provider",
    "invalid_value",
  ],
  [
    "integrations.realtime.provider",
    "kafka",
    "integrations.realtime.provider",
    "invalid_value",
  ],
  [
    "integrations.storage.provider",
    "s3",
    "integrations.storage.provider",
    "invalid_value",
  ],
  ["analytics.web", ["mixpanel"], "analytics.web[0]", "invalid_value"],
  ["analytics.web", ["posthog"], "analytics.web[0]", "invalid_value"],
  ["analytics.web", ["dataflare", "dataflare"], "analytics.web", "unique"],
  ["analytics.native", "dataflare", "analytics.native", "invalid_type"],
  [
    "dataflare.host",
    "http://observe.example.com",
    "dataflare.host",
    "https-url",
  ],
  ["dataflare.project", "has space", "dataflare.project", "slug"],
  ["dataflare.service", "", "dataflare.service", "slug"],
  ["forgegraph.enabled", "on", "forgegraph.enabled", "invalid_type"],
  [
    "forgegraph.server",
    "ftp://forge.example.com",
    "forgegraph.server",
    "https-url",
  ],
  [
    "forgegraph.previewDomain",
    "https://x.example.com",
    "forgegraph.previewDomain",
    "hostname",
  ],
  [
    "forgegraph.productionDomain",
    "localhost",
    "forgegraph.productionDomain",
    "hostname",
  ],
  ["saas.collaboration", "no", "saas.collaboration", "invalid_type"],
  ["saas.billing", 1, "saas.billing", "invalid_type"],
  ["saas.metering", null, "saas.metering", "invalid_type"],
  ["saas.support", "x", "saas.support", "invalid_type"],
  ["saas.launch", 0, "saas.launch", "invalid_type"],
  ["saas.referrals", [], "saas.referrals", "invalid_type"],
  ["saas.operatorApis", "y", "saas.operatorApis", "invalid_type"],
  ["saas.bootstrap", {}, "saas.bootstrap", "invalid_type"],
  ["operatorLane", "true", "operatorLane", "invalid_type"],
  ["aiPack", 1, "aiPack", "invalid_type"],
  ["provisionScript", null, "provisionScript", "invalid_type"],
  ["kanbanger", { project: "not-a-uuid" }, "kanbanger.project", "uuid"],
];

describe("parseSpec", () => {
  it("accepts a complete spec", () => {
    const parsed = spec((d) => {
      d.analytics.web = ["dataflare"];
    });
    expect(parsed.analytics.web).toEqual(["dataflare"]);
  });

  it.each(cases)("rejects %s = %j", (field, value, path, ruleName) => {
    const issues = issuesOf(withField(field, value));
    expect(issues).toContainEqual(
      expect.objectContaining({ path, rule: ruleName }),
    );
  });

  it("rejects a spec with no platform", () => {
    const issues = issuesFor((d) => {
      d.platforms = { web: false, mobile: false };
    });
    expect(issues).toContainEqual(
      expect.objectContaining({
        path: "platforms",
        rule: "at-least-one-platform",
      }),
    );
  });

  it("rejects operator APIs without the operator lane", () => {
    const issues = issuesFor((d) => {
      d.saas.operatorApis = true;
    });
    expect(issues).toContainEqual(
      expect.objectContaining({
        path: "operatorLane",
        rule: "requires:saas.operatorApis",
      }),
    );
  });

  it("rejects native analytics without the mobile platform", () => {
    const issues = issuesFor((d) => {
      d.platforms.mobile = false;
    });
    expect(issues).toContainEqual(
      expect.objectContaining({
        path: "analytics.native",
        rule: "requires:platforms.mobile",
      }),
    );
  });

  it("rejects web analytics without the web platform", () => {
    const issues = issuesFor((d) => {
      d.platforms.web = false;
    });
    expect(issues).toContainEqual(
      expect.objectContaining({
        path: "analytics.web",
        rule: "requires:platforms.web",
      }),
    );
  });

  it("rejects unknown fields at the root and nested, naming the key", () => {
    const root = JSON.parse(withField("prune", true));
    root.integrations.mixpanel = true;
    const issues = issuesOf(JSON.stringify(root));
    expect(issues).toContainEqual(
      expect.objectContaining({ path: "prune", rule: "unknown_key" }),
    );
    expect(issues).toContainEqual(
      expect.objectContaining({
        path: "integrations.mixpanel",
        rule: "unknown_key",
      }),
    );
  });

  it("rejects a missing required field", () => {
    const issues = issuesOf(withField("integrations.email", undefined));
    expect(issues).toContainEqual(
      expect.objectContaining({
        path: "integrations.email",
        rule: "invalid_type",
      }),
    );
  });

  it("reports malformed JSON as a typed error", () => {
    expect(() => parseSpec("{")).toThrow(SpecValidationError);
    try {
      parseSpec("{");
    } catch (error) {
      expect(error instanceof FoundryError && error.issues[0]?.rule).toBe(
        "json-syntax",
      );
    }
  });

  it("keeps SPEC_SELECTOR_PATHS in step with the schema", () => {
    const leaves: string[] = [];
    const walk = (node: JsonValue | undefined, prefix: string) => {
      if (
        node === null ||
        node === undefined ||
        Array.isArray(node) ||
        !(node instanceof Object)
      ) {
        if (prefix !== "version") leaves.push(prefix);
        return;
      }
      for (const [key, value] of Object.entries(node)) {
        walk(value, prefix ? `${prefix}.${key}` : key);
      }
    };
    walk(
      spec((d) => {
        d.dataflare = {
          host: "https://observe.example.com",
          project: "p",
          service: "s",
        };
        d.kanbanger = { project: "4d97d806-7d42-402d-bf0e-8cf37f1ecd93" };
      }),
      "",
    );
    expect([...SPEC_SELECTOR_PATHS].sort()).toEqual(leaves.sort());
  });
});
