import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  defaultExec,
  type Exec,
  fetchTemplate,
  findMarker,
  hashJsonValue,
  RegionNotFoundError,
  readJsonRegion,
  readMarkerBody,
  removeJsonRegion,
  renderFile,
  renderText,
  replaceMarkerBody,
  setJsonRegion,
  TemplateFetchError,
} from "../index.js";
import {
  git,
  makeTemplate,
  TEMPLATE_V1,
  thrown,
  tmpDir,
} from "./apply-fixtures.js";

const NAMES = {
  packageScope: "@acme",
  appName: "acme-app",
  displayName: 'Acme "App"',
};

describe("renderText", () => {
  it("renames scope, worker and display names like the scaffold", () => {
    const input = [
      'import { x } from "@gmacko/ui";',
      'import { emulate } from "@gmacko/emulate";',
      'import { fault } from "@gmacko/cloudfault";',
      'name = "gmacko-web-staging"; other = "gmacko-webby";',
      "open https://gmacko.localhost/a; portless gmacko; gmacko.localhostx",
      'const TITLE = "Gmacko";',
      '  { name: "twitter:site", content: "@jullerino" },',
      'return "Gmacko";',
    ].join("\n");
    expect(renderText(input, NAMES)).toBe(
      [
        'import { x } from "@acme/ui";',
        'import { emulate } from "@gmacko/emulate";',
        'import { fault } from "@gmacko/cloudfault";',
        'name = "acme-app-web-staging"; other = "gmacko-webby";',
        "open https://acme-app.localhost/a; portless acme-app; gmacko.localhostx",
        'const TITLE = "Acme \\"App\\"";',
        // The Expo identity is app.config.ts's alone (renderFile).
        'return "Gmacko";',
      ].join("\n"),
    );
  });

  it("applies the per-file identity rules by path", () => {
    const expo = [
      'return "Gmacko";',
      'return "Gmacko (Preview)";',
      'const base = "com.gmacko.app";',
      'slug: "gmacko",',
    ].join("\n");
    expect(renderFile("apps/expo/app.config.ts", expo, NAMES)).toBe(
      [
        'return "Acme \\"App\\"";',
        'return "Acme \\"App\\" (Preview)";',
        'const base = "com.gmacko.acmeapp";',
        'slug: "acme-app",',
      ].join("\n"),
    );
    const ota = '"https://preflight.forgegraf.com/api/preflight/v1/ota/gmacko"';
    expect(
      renderFile("apps/expo/preflight/build-profiles.json", ota, NAMES),
    ).toBe('"https://preflight.forgegraf.com/api/preflight/v1/ota/acme-app"');
    expect(renderFile("apps/expo/src/x.test.ts", ota, NAMES)).toBe(ota);
    expect(
      renderFile(
        "portless.json",
        '{ "name": "gmacko", "apps": { "a": { "name": "gmacko" } } }',
        NAMES,
      ),
    ).toBe('{ "name": "acme-app", "apps": { "a": { "name": "acme-app" } } }');
    expect(
      renderFile(
        "package.json",
        '{\n  "name": "create-gmacko-app",\n  "x": "@gmacko/ui"\n}',
        NAMES,
      ),
    ).toBe('{\n  "name": "acme-app",\n  "x": "@acme/ui"\n}');
    // .env.example and flake.nix take the dev host only.
    expect(
      renderFile(
        ".env.example",
        "URL=https://gmacko.localhost @gmacko/x",
        NAMES,
      ),
    ).toBe("URL=https://acme-app.localhost @gmacko/x");
    expect(renderFile("bin/tool", "@gmacko/x gmacko.localhost", NAMES)).toBe(
      "@gmacko/x gmacko.localhost",
    );
  });

  it("is the identity for the template's own names", () => {
    const text = 'import "@gmacko/ui"; const w = "gmacko-web";';
    expect(
      renderText(text, {
        packageScope: "@gmacko",
        appName: "gmacko",
        displayName: "Gmacko",
      }),
    ).toBe(text);
  });

  it("does not expand $ patterns in names", () => {
    expect(
      renderFile("apps/expo/app.config.ts", 'return "Gmacko";', {
        ...NAMES,
        displayName: "Cost $& $1",
      }),
    ).toBe('return "Cost $& $1";');
  });
});

describe("marker regions", () => {
  it("reads and replaces bodies across comment syntaxes", () => {
    const cases: [string, string][] = [
      ["a.ts", "x\n// gmacko:begin cap\nbody\n// gmacko:end cap\ny\n"],
      [
        "a.tsx",
        "<div>\n  {/* gmacko:begin cap */}\n  body\n  {/* gmacko:end cap */}\n</div>\n",
      ],
      ["a.yml", "a: 1\n# gmacko:begin cap\nbody\n# gmacko:end cap\n"],
      [".env.example", "# gmacko:begin cap\nbody\n# gmacko:end cap\n"],
      ["x.toml", "# gmacko:begin cap\nbody\n# gmacko:end cap\n"],
      ["run.sh", "# gmacko:begin cap\nbody\n# gmacko:end cap\n"],
      ["a.md", "<!-- gmacko:begin cap -->\nbody\n<!-- gmacko:end cap -->\n"],
      ["a.html", "<!-- gmacko:begin cap -->\nbody\n<!-- gmacko:end cap -->\n"],
    ];
    for (const [file, text] of cases) {
      expect(readMarkerBody(text, file, "cap").trim()).toBe("body");
      const emptied = replaceMarkerBody(text, file, "cap", "");
      expect(readMarkerBody(emptied, file, "cap")).toBe("");
      expect(emptied).toContain("gmacko:begin cap");
      expect(emptied).toContain("gmacko:end cap");
      const body = readMarkerBody(text, file, "cap");
      expect(replaceMarkerBody(emptied, file, "cap", body)).toBe(text);
    }
  });

  it("is loud for missing, duplicated, reversed and mis-commented markers", () => {
    const problem = (text: string, file = "a.ts", id = "cap") =>
      thrown(() => findMarker(text, file, id), RegionNotFoundError).problem;
    expect(problem("nothing here\n")).toBe("missing");
    expect(
      problem(
        "// gmacko:begin cap\n// gmacko:end cap\n// gmacko:begin cap\n// gmacko:end cap\n",
      ),
    ).toBe("duplicate");
    expect(problem("// gmacko:end cap\n// gmacko:begin cap\n")).toBe(
      "unbalanced",
    );
    expect(problem("// gmacko:begin cap\n")).toBe("unbalanced");
    expect(problem("# gmacko:begin cap\n# gmacko:end cap\n")).toBe(
      "bad-syntax",
    );
    expect(problem('{ "a": 1 }', "a.json")).toBe("unsupported-file");
    // A marker for another id with a shared prefix is not a match.
    expect(problem("// gmacko:begin cap.x\n// gmacko:end cap.x\n")).toBe(
      "missing",
    );
  });
});

describe("JSON regions", () => {
  const doc = `{
  // services
  "services": [
    { "binding": "AUTH", "service": "auth" },
    { "binding": "DATAFLARE", "service": "dataflare" },
    { "binding": "OTHER", "service": "other" }
  ]
}
`;
  const at = {
    segments: ["services"],
    select: { key: "binding", value: "DATAFLARE" },
  };

  it("selects an array element by key, not index, across reordering", () => {
    const hit = readJsonRegion(doc, "w.jsonc", "r", at);
    expect(hit?.value).toEqual({ binding: "DATAFLARE", service: "dataflare" });
    const reordered = `{
  // services
  "services": [
    { "binding": "NEW", "service": "new" },
    { "binding": "OTHER", "service": "other" },
    { "binding": "DATAFLARE", "service": "dataflare" },
    { "binding": "AUTH", "service": "auth" }
  ]
}
`;
    const again = readJsonRegion(reordered, "w.jsonc", "r", at);
    expect(hashJsonValue(again?.value ?? null)).toBe(
      hashJsonValue(hit?.value ?? null),
    );
    const removed = removeJsonRegion(reordered, "w.jsonc", "r", at);
    expect(removed).not.toContain("DATAFLARE");
    expect(removed).toContain("// services");
    const restored = setJsonRegion(removed, "w.jsonc", "r", at, {
      raw: hit?.raw ?? "",
      entry: hit?.entry ?? "",
      indent: hit?.indent ?? "",
      siblings: hit?.siblings ?? [],
      identity: "DATAFLARE",
    });
    // Inserted after its template predecessor (AUTH)... which now comes last.
    expect(JSON.parse(restored.replace("// services", "")).services).toEqual([
      { binding: "NEW", service: "new" },
      { binding: "OTHER", service: "other" },
      { binding: "AUTH", service: "auth" },
      { binding: "DATAFLARE", service: "dataflare" },
    ]);
  });

  it("round-trips remove then insert byte-for-byte", () => {
    const hit = readJsonRegion(doc, "w.jsonc", "r", at);
    if (hit === null) throw new Error("no hit");
    const removed = removeJsonRegion(doc, "w.jsonc", "r", at);
    expect(setJsonRegion(removed, "w.jsonc", "r", at, hit)).toBe(doc);
    const property = { segments: ["services"] };
    const prop = readJsonRegion(doc, "w.jsonc", "p", property);
    if (prop === null) throw new Error("no property");
    const noServices = removeJsonRegion(doc, "w.jsonc", "p", property);
    expect(noServices).toBe("{\n  // services\n}\n");
    expect(setJsonRegion(noServices, "w.jsonc", "p", property, prop)).toContain(
      '"binding": "DATAFLARE"',
    );
  });

  it("rejects duplicate matches", () => {
    const dup = doc.replace('"OTHER"', '"DATAFLARE"');
    expect(() => readJsonRegion(dup, "w.jsonc", "r", at)).toThrow(
      RegionNotFoundError,
    );
  });

  it("returns null for an absent value and throws on removal", () => {
    const absent = { segments: ["nope"] };
    expect(readJsonRegion(doc, "w.jsonc", "r", absent)).toBeNull();
    expect(() => removeJsonRegion(doc, "w.jsonc", "r", absent)).toThrow(
      RegionNotFoundError,
    );
  });
});

describe("fetchTemplate", () => {
  function bareRepo(): string {
    const work = makeTemplate();
    git(work, "init", "-q", "-b", "template-v0.3.0");
    git(work, "add", "-A");
    git(work, "commit", "-q", "-m", "template");
    const bare = path.join(tmpDir("bare"), "template.git");
    git(work, "clone", "-q", "--bare", work, bare);
    git(bare, "config", "uploadpack.allowFilter", "true");
    git(bare, "config", "uploadpack.allowAnySHA1InWant", "true");
    return `file://${bare}`;
  }

  it("copies only the needed paths from a local directory", () => {
    const fetched = fetchTemplate({
      source: { kind: "local", dir: makeTemplate() },
      ref: "template-v0.3.0",
      paths: ["packages/analytics", "README.md"],
    });
    try {
      expect(fs.existsSync(path.join(fetched.dir, "README.md"))).toBe(true);
      expect(
        fs.existsSync(
          path.join(fetched.dir, "packages/analytics/package.json"),
        ),
      ).toBe(true);
      expect(fs.existsSync(path.join(fetched.dir, "package.json"))).toBe(false);
    } finally {
      fetched.dispose();
    }
    expect(fs.existsSync(fetched.dir)).toBe(false);
  });

  it("sparse-clones only the needed paths from git", () => {
    const repo = bareRepo();
    const calls: string[][] = [];
    const exec: Exec = (file, args, options) => {
      calls.push([file, ...args]);
      return defaultExec(file, args, options);
    };
    const fetched = fetchTemplate({
      source: { kind: "git", repo },
      ref: "template-v0.3.0",
      paths: ["packages/analytics", "apps/web/src/providers.tsx"],
      exec,
    });
    try {
      expect(fetched.fellBack).toBe(false);
      expect(calls[0]).toContain("--filter=blob:none");
      expect(calls[0]).toContain("--sparse");
      expect(
        fs.readFileSync(
          path.join(fetched.dir, "apps/web/src/providers.tsx"),
          "utf8",
        ),
      ).toBe(TEMPLATE_V1["apps/web/src/providers.tsx"]);
      expect(
        fs.existsSync(
          path.join(fetched.dir, "packages/analytics/src/index.ts"),
        ),
      ).toBe(true);
      expect(fs.existsSync(path.join(fetched.dir, "packages/billing"))).toBe(
        false,
      );
      expect(
        fs.existsSync(path.join(fetched.dir, "apps/web/src/main.ts")),
      ).toBe(false);
    } finally {
      fetched.dispose();
    }
  }, 30_000);

  it("falls back to a full shallow clone when filters are refused, logging once", () => {
    const repo = bareRepo();
    const logs: string[] = [];
    const exec: Exec = (file, args, options) => {
      if (args.includes("--filter=blob:none")) {
        throw new Error("fatal: filtering not recognized by server");
      }
      return defaultExec(file, args, options);
    };
    const fetched = fetchTemplate({
      source: { kind: "git", repo },
      ref: "template-v0.3.0",
      paths: ["packages/analytics"],
      exec,
      log: (m) => logs.push(m),
    });
    try {
      expect(fetched.fellBack).toBe(true);
      expect(logs).toHaveLength(1);
      expect(logs[0]).toContain("falling back");
      expect(
        fs.existsSync(
          path.join(fetched.dir, "packages/analytics/package.json"),
        ),
      ).toBe(true);
    } finally {
      fetched.dispose();
    }
  });

  it("raises TemplateFetchError when the repository is unreachable", () => {
    const tmpRoot = tmpDir("fetch-root");
    expect(() =>
      fetchTemplate({
        source: { kind: "git", repo: `file://${tmpDir("missing")}/nope.git` },
        ref: "template-v0.3.0",
        paths: ["README.md"],
        tmpRoot,
      }),
    ).toThrow(TemplateFetchError);
    expect(fs.readdirSync(tmpRoot)).toEqual([]);
  });
});
