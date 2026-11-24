import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "fs";
import { tmpdir } from "os";
import path from "path";
import { afterEach, describe, expect, it } from "vitest";

import {
  addDataflareServiceBinding,
  assertHttpsHost,
  cloudflareToken,
  type DataflareUi,
  dataflareChoices,
  discoverDataflare,
  type ExecFile,
  ensureProject,
  isDataflareScript,
  mergeEnv,
  parseInitOutput,
  probeHealth,
  provisionDataflare,
  resolveWorkerUrl,
  writeDataflareEnv,
} from "../dataflare.js";

const ACCOUNT = { id: "acc1", name: "Acme" };
const ADMIN_KEY = "admin-key-should-never-be-written";
const CF_TOKEN = "cf-token-should-never-be-written";

/** A fake endpoint's JSON answer. */
function json<Body>(body: Body, status = 200): Response {
  return new Response(JSON.stringify(body), { status });
}

interface RecordedCall {
  method: string;
  url: string;
  body?: string;
}

interface RoutedFetch {
  fetch: typeof fetch;
  calls: RecordedCall[];
}

/** A fetch that answers by "METHOD url" and records every call. */
function routedFetch(
  routes: Record<string, () => Response | Promise<Response>>,
): RoutedFetch {
  const calls: RecordedCall[] = [];
  const fakeFetch: typeof fetch = async (input, init) => {
    const method = init?.method ?? "GET";
    const url = String(input);
    calls.push({
      method,
      url,
      body: init?.body ? String(init.body) : undefined,
    });
    const handler = routes[`${method} ${url}`];
    if (!handler) return json({ success: false, errors: [] }, 404);
    return handler();
  };
  return { fetch: fakeFetch, calls };
}

const CF = "https://api.cloudflare.com/client/v4";

function cloudflareRoutes(
  scripts: string[],
  extra: Record<string, () => Response | Promise<Response>> = {},
) {
  return {
    [`GET ${CF}/accounts?per_page=50`]: () =>
      json({ success: true, result: [ACCOUNT] }),
    [`GET ${CF}/accounts/acc1/workers/scripts`]: () =>
      json({ success: true, result: scripts.map((id) => ({ id })) }),
    // Cloudflare answers this endpoint with `errors: null`.
    [`GET ${CF}/accounts/acc1/workers/domains`]: () =>
      json({
        success: true,
        errors: null,
        result: [
          { hostname: "observe.acme.dev", service: "dataflare-observe" },
        ],
      }),
    [`GET ${CF}/accounts/acc1/workers/subdomain`]: () =>
      json({ success: true, result: { subdomain: "acme" } }),
    ...extra,
  };
}

/** Scripted prompts: answers are consumed in order per prompt kind. */
function scriptedUi(answers: {
  select?: (string | null)[];
  confirm?: boolean[];
  text?: (string | null)[];
  password?: (string | null)[];
}): DataflareUi & { log: string[]; prompts: string[] } {
  const log: string[] = [];
  const prompts: string[] = [];
  const take = <T>(list: T[] | undefined, kind: string): T => {
    const [next, ...rest] = list ?? [];
    if (!list || list.length === 0 || next === undefined)
      throw new Error(`unexpected ${kind} prompt`);
    list.splice(0, list.length, ...rest);
    return next;
  };
  return {
    log,
    prompts,
    async select(message) {
      prompts.push(`select: ${message}`);
      return take(answers.select, "select");
    },
    async confirm(message) {
      prompts.push(`confirm: ${message}`);
      return take(answers.confirm, "confirm");
    },
    async text(message, initialValue) {
      prompts.push(`text: ${message} [${initialValue}]`);
      const value = take(answers.text, "text");
      return value === "" ? initialValue : value;
    },
    async password(message) {
      prompts.push(`password: ${message}`);
      return take(answers.password, "password");
    },
    info: (m) => log.push(`info: ${m}`),
    warn: (m) => log.push(`warn: ${m}`),
    error: (m) => log.push(`error: ${m}`),
    step: (m) => log.push(`step: ${m}`),
  };
}

const roots: string[] = [];

/** A generated app: .gitignore, .env and apps/web/wrangler.jsonc, inside a parent dir. */
function generatedApp(wrangler = WRANGLER): string {
  const parent = mkdtempSync(path.join(tmpdir(), "dataflare-provision-"));
  roots.push(parent);
  const root = path.join(parent, "acme-app");
  mkdirSync(path.join(root, "apps/web"), { recursive: true });
  writeFileSync(path.join(root, ".gitignore"), "node_modules\n.env\n");
  writeFileSync(path.join(root, ".env"), "# local\nAUTH_SECRET=keep-me\n");
  writeFileSync(path.join(root, "apps/web/wrangler.jsonc"), wrangler);
  return root;
}

afterEach(() => {
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true });
});

const WRANGLER = `{
  "name": "acme-web",
  // top-level comment stays
  "account_id": "acc1",
  "env": {
    // preview comment stays
    "preview": {
      "name": "acme-web-preview",
      "services": [{ "binding": "OTHER", "service": "other" }]
    },
    "production": { "name": "acme-web" }
  }
}
`;

describe("discovery", () => {
  it("keeps only glass*/dataflare* Worker names", () => {
    expect(
      [
        "glass",
        "glass-acme",
        "dataflare-observe",
        "dataflare",
        "glassware",
        "my-glass",
        "dataflarex",
        "acme-web",
      ].filter(isDataflareScript),
    ).toEqual(["glass", "glass-acme", "dataflare-observe", "dataflare"]);
  });

  it("prefers a custom domain, else workers.dev, else none", () => {
    const domains = [
      {
        hostname: "staging.observe.dev",
        service: "glass-a",
        environment: "staging",
      },
      {
        hostname: "observe.dev",
        service: "glass-a",
        environment: "production",
      },
    ];
    expect(resolveWorkerUrl("glass-a", domains, "acme")).toBe(
      "https://observe.dev",
    );
    expect(resolveWorkerUrl("glass-b", domains, "acme")).toBe(
      "https://glass-b.acme.workers.dev",
    );
    expect(resolveWorkerUrl("glass-b", domains, null)).toBeNull();
  });

  it("reports a health probe that times out as unreachable", async () => {
    const hanging: typeof fetch = (_input, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () =>
          reject(init.signal?.reason),
        );
      });
    const health = await probeHealth(
      "https://glass.acme.workers.dev",
      hanging,
      20,
    );
    expect(health).toEqual({
      state: "unreachable",
      reason: "no answer within 20ms",
    });
  });

  it("lists candidates with their URL and health, read-only", async () => {
    const { fetch, calls } = routedFetch(
      cloudflareRoutes(["acme-web", "dataflare-observe", "glass-acme"], {
        "GET https://observe.acme.dev/health": () => json({ version: "0.8.4" }),
        "GET https://glass-acme.acme.workers.dev/health": () => json({}, 503),
      }),
    );
    const result = await discoverDataflare({ token: CF_TOKEN, fetch });
    expect(
      result.candidates.map((c) => ({
        name: c.name,
        url: c.url,
        health: c.health,
      })),
    ).toEqual([
      {
        name: "dataflare-observe",
        url: "https://observe.acme.dev",
        health: { state: "healthy", version: "0.8.4" },
      },
      {
        name: "glass-acme",
        url: "https://glass-acme.acme.workers.dev",
        health: { state: "unhealthy", status: 503 },
      },
    ]);
    expect(calls.every((c) => c.method === "GET")).toBe(true);
  });

  it("offers every candidate plus set-up and skip", () => {
    const choices = dataflareChoices([
      {
        name: "glass-acme",
        account: ACCOUNT,
        url: "https://glass-acme.acme.workers.dev",
        health: { state: "healthy" },
      },
    ]);
    expect(choices.map((c) => c.value)).toEqual(["0", "setup", "skip"]);
    expect(choices[0]?.label).toContain("https://glass-acme.acme.workers.dev");
    expect(choices[0]?.hint).toContain("healthy");
    expect(choices[1]?.label).toBe("Set up a new Dataflare deployment");
  });

  it("takes the token from CLOUDFLARE_API_TOKEN, else wrangler auth token --json", () => {
    const calls: { file: string; args: string[] }[] = [];
    const exec: ExecFile = (file, args) => {
      calls.push({ file, args });
      return JSON.stringify({ type: "oauth", token: "from-wrangler" });
    };
    expect(
      cloudflareToken("/nowhere", { CLOUDFLARE_API_TOKEN: "from-env" }, exec),
    ).toEqual({ token: "from-env", source: "CLOUDFLARE_API_TOKEN" });
    expect(calls).toEqual([]);
    expect(cloudflareToken("/nowhere", {}, exec)).toEqual({
      token: "from-wrangler",
      source: "wrangler login",
    });
    expect(calls[0]?.args.slice(-3)).toEqual(["auth", "token", "--json"]);
  });
});

describe("registration on an existing deployment", () => {
  const HOST = "https://observe.acme.dev";

  it("does not POST when the project already exists", async () => {
    const { fetch, calls } = routedFetch({
      [`GET ${HOST}/api/projects`]: () =>
        json({
          projects: [{ id: "acme-app", name: "acme-app", allowedOrigins: [] }],
        }),
    });
    let asked = false;
    const result = await ensureProject(
      { host: HOST, adminKey: ADMIN_KEY, fetch },
      "acme-app",
      [],
      async () => {
        asked = true;
        return true;
      },
    );
    expect(result).toBe("exists");
    expect(asked).toBe(false);
    expect(calls.map((c) => c.method)).toEqual(["GET"]);
  });

  it("POSTs a missing project only after confirming the exact body", async () => {
    const { fetch, calls } = routedFetch({
      [`GET ${HOST}/api/projects`]: () => json({ projects: [] }),
      [`POST ${HOST}/api/projects`]: () => json({ ok: true }),
    });
    const shown: unknown[] = [];
    const declined = await ensureProject(
      { host: HOST, adminKey: ADMIN_KEY, fetch },
      "acme-app",
      ["https://acme.dev"],
      async (body) => {
        shown.push(body);
        return false;
      },
    );
    expect(declined).toBe("declined");
    expect(calls.map((c) => c.method)).toEqual(["GET"]);

    const created = await ensureProject(
      { host: HOST, adminKey: ADMIN_KEY, fetch },
      "acme-app",
      ["https://acme.dev"],
      async () => true,
    );
    expect(created).toBe("created");
    expect(shown).toEqual([
      { id: "acme-app", allowed_origins: ["https://acme.dev"] },
    ]);
    expect(calls.map((c) => c.method)).toEqual(["GET", "GET", "POST"]);
    expect(JSON.parse(calls[2]?.body ?? "")).toEqual({
      id: "acme-app",
      allowed_origins: ["https://acme.dev"],
    });
  });

  it("maps 401 to an auth error naming GLASS_API_KEY, without retrying", async () => {
    const { fetch, calls } = routedFetch({
      [`GET ${HOST}/api/projects`]: () => json({ error: "unauthorized" }, 401),
    });
    await expect(
      ensureProject(
        { host: HOST, adminKey: "wrong", fetch },
        "acme-app",
        [],
        async () => true,
      ),
    ).rejects.toThrow(/GLASS_API_KEY/);
    expect(calls).toHaveLength(1);
  });

  it("maps network failures and 5xx to 'unavailable, rerun is safe'", async () => {
    const down = routedFetch({
      [`GET ${HOST}/api/projects`]: () => json({}, 502),
    });
    await expect(
      ensureProject(
        { host: HOST, adminKey: ADMIN_KEY, fetch: down.fetch },
        "a",
        [],
        async () => true,
      ),
    ).rejects.toThrow(/unavailable.*Rerunning is safe/);
    const offline: typeof fetch = async () => {
      throw new TypeError("fetch failed");
    };
    await expect(
      ensureProject(
        { host: HOST, adminKey: ADMIN_KEY, fetch: offline },
        "a",
        [],
        async () => true,
      ),
    ).rejects.toThrow(/unavailable.*Rerunning is safe/);
  });

  it("refuses a non-https host before sending the key", async () => {
    const { fetch, calls } = routedFetch({});
    expect(() => assertHttpsHost("http://observe.acme.dev")).toThrow(/https/);
    await expect(
      ensureProject(
        { host: "http://observe.acme.dev", adminKey: ADMIN_KEY, fetch },
        "acme-app",
        [],
        async () => true,
      ),
    ).rejects.toThrow(/must be https/);
    expect(calls).toEqual([]);
  });

  it("rejects an invalid project id", async () => {
    await expect(
      ensureProject(
        { host: HOST, adminKey: ADMIN_KEY },
        "Acme App",
        [],
        async () => true,
      ),
    ).rejects.toThrow(/lowercase/);
  });
});

describe("app configuration", () => {
  it("merges .env: keeps other lines, replaces in place, appends the rest", () => {
    const { text, changed } = mergeEnv(
      "# comment\nAUTH_SECRET=keep\nDATAFLARE_PROJECT=old\n\nexport OTHER=1\n",
      { DATAFLARE_PROJECT: "acme", DATAFLARE_HOST: "https://h.dev" },
    );
    expect(text).toBe(
      "# comment\nAUTH_SECRET=keep\nDATAFLARE_PROJECT=acme\n\nexport OTHER=1\n\n# Dataflare analytics (written by create-gmacko-app)\nDATAFLARE_HOST=https://h.dev\n",
    );
    expect(changed).toEqual(["DATAFLARE_PROJECT", "DATAFLARE_HOST"]);
    expect(mergeEnv(text, { DATAFLARE_PROJECT: "acme" }).changed).toEqual([]);
  });

  it("writes the five variables to the git-ignored .env and no secrets, never .dev.vars", () => {
    const root = generatedApp();
    writeDataflareEnv(root, "https://observe.acme.dev", "acme-app");
    const env = readFileSync(path.join(root, ".env"), "utf-8");
    expect(env).toContain("AUTH_SECRET=keep-me");
    for (const line of [
      "VITE_DATAFLARE_HOST=https://observe.acme.dev",
      "VITE_DATAFLARE_PROJECT=acme-app",
      "DATAFLARE_HOST=https://observe.acme.dev",
      "DATAFLARE_PROJECT=acme-app",
      "EXPO_PUBLIC_DATAFLARE_PROJECT=acme-app",
    ]) {
      expect(env).toContain(line);
    }
    expect(env).not.toMatch(/GLASS_API_KEY|CLOUDFLARE_API_TOKEN/);
    expect(existsSync(path.join(root, "apps/web/.dev.vars"))).toBe(false);
  });

  it("refuses to write .env when it is not git-ignored", () => {
    const root = generatedApp();
    writeFileSync(path.join(root, ".gitignore"), "node_modules\n");
    expect(() => writeDataflareEnv(root, "https://h.dev", "acme")).toThrow(
      /not git-ignored/,
    );
  });

  it("adds the DATAFLARE binding at top level and in every env, keeping comments", () => {
    const first = addDataflareServiceBinding(WRANGLER, "glass-acme");
    expect(first.added).toEqual(["top level", "env.preview", "env.production"]);
    expect(first.text).toContain("// top-level comment stays");
    expect(first.text).toContain("// preview comment stays");
    // SAFETY: the edited file is the fixture above with only `services`
    // arrays added; stripping its line comments leaves plain JSON of this form.
    const parsed = JSON.parse(first.text.replace(/^\s*\/\/.*$/gm, "")) as {
      services: object[];
      env: Record<string, { services: object[] }>;
    };
    const binding = { binding: "DATAFLARE", service: "glass-acme" };
    expect(parsed.services).toEqual([binding]);
    expect(parsed.env.preview?.services).toEqual([
      { binding: "OTHER", service: "other" },
      binding,
    ]);
    expect(parsed.env.production?.services).toEqual([binding]);

    const second = addDataflareServiceBinding(first.text, "glass-acme");
    expect(second.added).toEqual([]);
    expect(second.text).toBe(first.text);
  });

  it("matches by binding name, not position, and never duplicates", () => {
    const text = `{
  "services": [
    { "binding": "DATAFLARE", "service": "dataflare-observe" },
    { "binding": "OTHER", "service": "other" }
  ]
}`;
    const edit = addDataflareServiceBinding(text, "glass-acme");
    expect(edit.added).toEqual([]);
    expect(edit.conflicts).toEqual(["top level"]);
    expect(edit.text).toBe(text);
  });
});

describe("dataflare init", () => {
  it("parses init --json output and refuses a non-https host", () => {
    expect(
      parseInitOutput(
        'npm warn\n{"host":"https://glass-acme.acme.workers.dev","project":"acme-app","steps":[]}\n',
      ),
    ).toEqual({
      host: "https://glass-acme.acme.workers.dev",
      project: "acme-app",
    });
    expect(() =>
      parseInitOutput('{"host":"http://x.dev","project":"a"}'),
    ).toThrow(/https/);
  });
});

describe("provisionDataflare", () => {
  it("skips without a TTY and touches nothing", async () => {
    const root = generatedApp();
    const { fetch, calls } = routedFetch({});
    const ui = scriptedUi({});
    const ok = await provisionDataflare(
      { projectPath: root, appName: "acme-app" },
      { ui, isTTY: false, env: { CLOUDFLARE_API_TOKEN: CF_TOKEN }, fetch },
    );
    expect(ok).toBe(false);
    expect(calls).toEqual([]);
    expect(ui.log.join("\n")).toMatch(/interactive terminal/);
  });

  it("registers on an existing deployment, writes .env and the binding after confirms", async () => {
    const root = generatedApp();
    const { fetch, calls } = routedFetch(
      cloudflareRoutes(["glass-acme"], {
        "GET https://glass-acme.acme.workers.dev/health": () =>
          json({ version: "0.8.4" }),
        "GET https://glass-acme.acme.workers.dev/api/projects": () =>
          json({ projects: [] }),
        "POST https://glass-acme.acme.workers.dev/api/projects": () => json({}),
      }),
    );
    const ui = scriptedUi({
      select: ["0"],
      text: ["", ""],
      password: [ADMIN_KEY],
      confirm: [true, true, true],
    });
    const ok = await provisionDataflare(
      {
        projectPath: root,
        appName: "acme-app",
        productionDomain: "acme.dev",
      },
      { ui, isTTY: true, env: { CLOUDFLARE_API_TOKEN: CF_TOKEN }, fetch },
    );
    expect(ok).toBe(true);
    expect(calls.filter((c) => c.method === "POST")).toHaveLength(1);
    expect(
      JSON.parse(calls.find((c) => c.method === "POST")?.body ?? ""),
    ).toEqual({
      id: "acme-app",
      allowed_origins: ["https://acme.dev"],
    });
    expect(ui.prompts.some((p) => p.includes("POST https://glass-acme"))).toBe(
      true,
    );

    const env = readFileSync(path.join(root, ".env"), "utf-8");
    expect(env).toContain("DATAFLARE_HOST=https://glass-acme.acme.workers.dev");
    const wrangler = readFileSync(
      path.join(root, "apps/web/wrangler.jsonc"),
      "utf-8",
    );
    expect(wrangler).toContain('"service": "glass-acme"');
    for (const file of [
      env,
      wrangler,
      ui.log.join("\n"),
      ui.prompts.join("\n"),
    ]) {
      expect(file).not.toContain(ADMIN_KEY);
      expect(file).not.toContain(CF_TOKEN);
    }
  });

  it("requires confirmation before dataflare init and runs it outside the repo with an args array", async () => {
    const root = generatedApp();
    const { fetch } = routedFetch(cloudflareRoutes([]));
    const execCalls: {
      file: string;
      args: string[];
      cwd: string;
      token?: string;
    }[] = [];
    const exec: ExecFile = (file, args, options) => {
      execCalls.push({
        file,
        args,
        cwd: options.cwd,
        token: options.env?.CLOUDFLARE_API_TOKEN,
      });
      return '{"host":"https://glass-acme-app.acme.workers.dev","project":"acme-app"}';
    };

    const declinedUi = scriptedUi({
      select: ["setup"],
      text: [""],
      confirm: [false],
    });
    expect(
      await provisionDataflare(
        { projectPath: root, appName: "acme-app" },
        {
          ui: declinedUi,
          isTTY: true,
          env: { CLOUDFLARE_API_TOKEN: CF_TOKEN },
          fetch,
          exec,
        },
      ),
    ).toBe(false);
    expect(execCalls).toEqual([]);
    const deploymentDir = path.join(path.dirname(root), "acme-app-dataflare");
    expect(existsSync(deploymentDir)).toBe(false);

    const ui = scriptedUi({
      select: ["setup"],
      text: [""],
      confirm: [true, true, true],
    });
    const ok = await provisionDataflare(
      { projectPath: root, appName: "acme-app" },
      { ui, isTTY: true, env: { CLOUDFLARE_API_TOKEN: CF_TOKEN }, fetch, exec },
    );
    expect(ok).toBe(true);
    expect(execCalls).toEqual([
      {
        file: "npx",
        args: [
          "--yes",
          "dataflare-cli@0.8.4",
          "init",
          "--project",
          "acme-app",
          "--no-ci",
          "--no-agent-files",
          "--json",
          "--account",
          "acc1",
        ],
        cwd: deploymentDir,
        token: CF_TOKEN,
      },
    ]);
    expect(path.relative(root, deploymentDir).startsWith("..")).toBe(true);
    expect(ui.prompts.some((p) => p.includes("dataflare-cli@0.8.4 init"))).toBe(
      true,
    );
    expect(readFileSync(path.join(root, ".env"), "utf-8")).toContain(
      "VITE_DATAFLARE_HOST=https://glass-acme-app.acme.workers.dev",
    );
    expect(
      readFileSync(path.join(root, "apps/web/wrangler.jsonc"), "utf-8"),
    ).toContain('"service": "glass-acme-app"');
  });

  it("prints the exact command to rerun when init fails", async () => {
    const root = generatedApp();
    const { fetch } = routedFetch(cloudflareRoutes([]));
    const exec: ExecFile = () => {
      throw Object.assign(new Error("exit 1"), {
        stdout: '{"error":"token lacks D1 Edit"}',
      });
    };
    const ui = scriptedUi({ select: ["setup"], text: [""], confirm: [true] });
    const ok = await provisionDataflare(
      { projectPath: root, appName: "acme-app" },
      { ui, isTTY: true, env: { CLOUDFLARE_API_TOKEN: CF_TOKEN }, fetch, exec },
    );
    expect(ok).toBe(false);
    const log = ui.log.join("\n");
    expect(log).toContain("token lacks D1 Edit");
    expect(log).toContain(
      "npx --yes dataflare-cli@0.8.4 init --project acme-app --no-ci --no-agent-files --json --account acc1",
    );
    expect(log).not.toContain(CF_TOKEN);
  });
});
