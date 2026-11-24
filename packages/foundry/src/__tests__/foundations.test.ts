import { describe, expect, it } from "vitest";
import {
  assertInside,
  canonicalJson,
  digest,
  FoundryError,
  LockValidationError,
  PathEscapeError,
  parseLock,
} from "../index.js";
import { hashOf, locked, lockOf } from "./fixtures.js";

describe("assertInside", () => {
  it("returns the normalised repo-relative path", () => {
    expect(assertInside("/repo", "apps/web/src/index.ts")).toBe(
      "apps/web/src/index.ts",
    );
  });

  it.each([
    ["../outside"],
    ["apps/../../outside"],
    ["/etc/passwd"],
    ["C:/windows"],
    ["apps\\web"],
    ["apps/./web"],
    ["apps//web"],
    [""],
  ])("refuses %j", (relPath) => {
    expect(() => assertInside("/repo", relPath)).toThrow(PathEscapeError);
  });

  it("requires an absolute root", () => {
    expect(() => assertInside("repo", "apps")).toThrow(PathEscapeError);
  });
});

describe("canonicalJson / digest", () => {
  it("sorts keys at every depth and drops undefined members", () => {
    expect(
      canonicalJson({
        b: 1,
        a: { d: [2, { z: true, y: null }], c: "x" },
        u: undefined,
      }),
    ).toBe('{"a":{"c":"x","d":[2,{"y":null,"z":true}]},"b":1}');
  });

  it("gives equal digests for equal data in any key order", () => {
    expect(digest({ a: 1, b: [1, 2] })).toBe(digest({ b: [1, 2], a: 1 }));
    expect(digest({ a: 1 })).toMatch(/^[0-9a-f]{64}$/);
  });

  it("refuses non-finite numbers", () => {
    expect(() => canonicalJson(Number.NaN)).toThrow(RangeError);
  });
});

describe("parseLock", () => {
  const valid = lockOf({
    "analytics.acme-web": locked(
      1,
      { "apps/web/src/lib/acme.ts": hashOf("p") },
      {
        regions: {
          "json:apps/web/wrangler.jsonc#/vars|name=ACME": hashOf("r"),
        },
      },
    ),
  });

  const issuesOf = (text: string) => {
    try {
      parseLock(text);
    } catch (error) {
      expect(error).toBeInstanceOf(LockValidationError);
      if (error instanceof FoundryError) return error.issues;
    }
    throw new Error("lock unexpectedly parsed");
  };

  it("accepts a valid lock", () => {
    expect(parseLock(JSON.stringify(valid))).toEqual(valid);
  });

  it("accepts an npm templateRef pinned by digest", () => {
    const lock = lockOf({
      x: locked(
        1,
        {},
        { templateRef: `npm:create-gmacko-app@0.2.0+sha256:${hashOf("t")}` },
      ),
    });
    expect(
      parseLock(JSON.stringify(lock)).capabilities.x?.templateRef,
    ).toContain("npm:");
  });

  it.each([
    ["install", "maybe", "install", "invalid_value"],
    ["cli", "latest", "cli", "semver"],
    ["version", 2, "version", "invalid_value"],
  ])("rejects top-level %s", (field, value, path, ruleName) => {
    const raw = JSON.parse(JSON.stringify(valid));
    raw[field] = value;
    expect(issuesOf(JSON.stringify(raw))).toContainEqual(
      expect.objectContaining({ path, rule: ruleName }),
    );
  });

  it("rejects a bad templateRef, sha, ownership and escaping paths", () => {
    const raw = JSON.parse(JSON.stringify(valid));
    const cap = raw.capabilities["analytics.acme-web"];
    cap.templateRef = "main";
    cap.ownership = "mine";
    cap.files = { "../../etc/passwd": hashOf("x"), "apps/ok.ts": "abc" };
    cap.regions = {
      "marker:../x.ts#analytics.acme-web": hashOf("y"),
      nonsense: hashOf("z"),
    };
    const issues = issuesOf(JSON.stringify(raw));
    const at = (p: string) => `capabilities.analytics.acme-web.${p}`;
    expect(issues).toContainEqual(
      expect.objectContaining({
        path: at("templateRef"),
        rule: "template-ref",
      }),
    );
    expect(issues).toContainEqual(
      expect.objectContaining({ path: at("ownership"), rule: "invalid_value" }),
    );
    expect(issues).toContainEqual(
      expect.objectContaining({
        path: at("files.../../etc/passwd"),
        rule: "path-escape",
      }),
    );
    expect(issues).toContainEqual(
      expect.objectContaining({ path: at("files.apps/ok.ts"), rule: "sha256" }),
    );
    expect(issues).toContainEqual(
      expect.objectContaining({
        path: at("regions.marker:../x.ts#analytics.acme-web"),
        rule: "path-escape",
      }),
    );
    expect(issues).toContainEqual(
      expect.objectContaining({
        path: at("regions.nonsense"),
        rule: "region-id",
      }),
    );
  });
});
