import { parseSpec, SpecValidationError } from "@gmacko/foundry";
import { beforeEach, describe, expect, it } from "vitest";
import {
  formatJson,
  PRESET_ANALYTICS,
  PRESET_INTEGRATIONS,
  serializeSpec,
  toSpec,
} from "../app-spec.js";
import {
  type CliFlags,
  flagsToRunInput,
  flagsToSpecInput,
  resolveRunOptions,
} from "../flags.js";
import { type PromptUi, runPrompts } from "../prompts.js";

/**
 * Commander's view of a bare invocation: the `--no-*`-only flags default to
 * true, everything else is absent.
 */
const BARE: CliFlags = { install: true, git: true, ai: true, provision: true };

const fromFlags = (flags: CliFlags) =>
  toSpec("acme", flagsToSpecInput({ ...BARE, ...flags }));

describe("toSpec", () => {
  it("records a Kanbanger project only when one is given", () => {
    expect(fromFlags({ yes: true })).not.toHaveProperty("kanbanger");
    expect(
      fromFlags({
        yes: true,
        kanbangerProject: "4D97D806-7D42-402D-BF0E-8CF37F1ECD93",
      }).kanbanger,
    ).toEqual({ project: "4d97d806-7d42-402d-bf0e-8cf37f1ecd93" });
    expect(() =>
      fromFlags({ yes: true, kanbangerProject: "create-gmacko-app" }),
    ).toThrow(/kanbanger\.project/);
  });

  it("builds a valid spec for --yes with no other flags", () => {
    const spec = fromFlags({ yes: true });
    expect(parseSpec(JSON.stringify(spec))).toEqual(spec);
    expect(spec.preset).toBe("recommended");
    expect(spec.displayName).toBe("Acme");
    expect(spec.platforms).toEqual({ web: true, mobile: true });
    expect(spec.aiPack).toBe(true);
    expect(spec.provisionScript).toBe(true);
  });

  it("serializes canonically: sorted keys, no timestamp", () => {
    const text = serializeSpec(fromFlags({ yes: true }));
    expect(text).not.toMatch(/scaffoldedAt|[0-9]{4}-[0-9]{2}-[0-9]{2}T/);
    const keys = Object.keys(JSON.parse(text));
    expect(keys).toEqual([...keys].sort());
    expect(serializeSpec(parseSpec(text))).toBe(text);
  });

  it("rejects an app with no platform", () => {
    expect(() => fromFlags({ web: false, mobile: false })).toThrow(
      SpecValidationError,
    );
  });

  // EXP-BUGS (a): the call site passed `opts.forgegraph === true`, always a
  // boolean, so `forgegraph ?? set.has("forgegraph")` never read the list.
  it("reads the forgegraph token from --integrations", () => {
    const spec = fromFlags({ yes: true, integrations: "sentry,forgegraph" });
    expect(spec.forgegraph.enabled).toBe(true);
    expect(spec.integrations.sentry).toBe(true);
    expect(fromFlags({ integrations: "sentry" }).forgegraph.enabled).toBe(
      false,
    );
  });

  // EXP-BUGS (b): the defaults were returned by reference and the caller
  // mutated them, so a second scaffold in one process saw the first's flags.
  it("never hands out the preset constants", () => {
    expect(Object.isFrozen(PRESET_INTEGRATIONS)).toBe(true);
    expect(Object.isFrozen(PRESET_INTEGRATIONS.recommended)).toBe(true);
    expect(Object.isFrozen(PRESET_INTEGRATIONS.everything.email)).toBe(true);
    expect(Object.isFrozen(PRESET_ANALYTICS.recommended)).toBe(true);

    const first = toSpec("acme");
    first.integrations.sentry = false;
    first.integrations.email.provider = "sendgrid";
    first.analytics.web.length = 0;
    const second = toSpec("acme");
    expect(second.integrations.sentry).toBe(true);
    expect(second.integrations.email.provider).toBe("none");
    expect(second.analytics).toEqual(toSpec("acme").analytics);
  });

  // EXP-BUGS (c): the manifest derived the preset from sentry && analytics.
  it("carries the chosen preset", () => {
    for (const preset of ["core", "recommended", "everything"] as const) {
      expect(toSpec("acme", { preset }).preset).toBe(preset);
    }
    expect(fromFlags({ integrations: "sentry,dataflare" }).preset).toBe(
      "custom",
    );
  });

  // DATAFLARE-DEFAULT: Dataflare is the analytics on each platform.
  it("puts Dataflare in the recommended and everything presets", () => {
    const recommended = fromFlags({ yes: true });
    expect(recommended.integrations).toEqual(PRESET_INTEGRATIONS.recommended);
    expect(recommended.integrations.sentry).toBe(true);
    expect(recommended.analytics).toEqual({
      web: ["dataflare"],
      native: ["dataflare"],
    });
    expect(fromFlags({ mobile: false }).analytics).toEqual({
      web: ["dataflare"],
      native: [],
    });
    expect(fromFlags({ web: false }).analytics).toEqual({
      web: [],
      native: ["dataflare"],
    });

    const everything = toSpec("acme", { preset: "everything" });
    expect(everything.integrations).toEqual({
      sentry: true,
      stripe: true,
      revenuecat: true,
      notifications: true,
      email: { provider: "resend" },
      realtime: { provider: "redis" },
      storage: { provider: "r2" },
    });
    expect(everything.analytics).toEqual({
      web: ["dataflare"],
      native: ["dataflare"],
    });

    const core = toSpec("acme", { preset: "core" });
    expect(core.analytics).toEqual({ web: [], native: [] });
    expect(core.integrations.sentry).toBe(false);
  });

  it("keeps a custom per-platform analytics choice", () => {
    const spec = toSpec("acme", {
      preset: "custom",
      analytics: { mode: "per-platform", web: ["dataflare"], native: [] },
    });
    expect(spec.analytics).toEqual({ web: ["dataflare"], native: [] });
  });

  it("maps analytics tokens to every platform the app has", () => {
    const both = fromFlags({ integrations: "dataflare" });
    expect(both.analytics).toEqual({
      web: ["dataflare"],
      native: ["dataflare"],
    });
    // `posthog` is a legacy alias for Dataflare (PostHog was removed).
    const legacy = fromFlags({ integrations: "dataflare,posthog" });
    expect(legacy.analytics).toEqual(both.analytics);
    const webOnly = fromFlags({ integrations: "posthog", mobile: false });
    expect(webOnly.analytics).toEqual({ web: ["dataflare"], native: [] });
    const none = fromFlags({ integrations: "" });
    expect(none.analytics).toEqual({ web: [], native: [] });
  });

  it("turns ForgeGraph on for --forgegraph and the server/domain flags", () => {
    expect(fromFlags({ forgegraph: true }).forgegraph.enabled).toBe(true);
    const custom = fromFlags({ forgegraphServer: "https://forge.gmac.io" });
    expect(custom.forgegraph).toMatchObject({
      enabled: true,
      server: "https://forge.gmac.io",
    });
  });

  it("turns the operator lane on with the operator APIs", () => {
    expect(fromFlags({ saasOperatorApis: true }).operatorLane).toBe(true);
    expect(fromFlags({ operatorLane: true }).saas.operatorApis).toBe(false);
  });

  it("reads --no-ai and --no-provision", () => {
    const spec = fromFlags({ ai: false, provision: false });
    expect(spec.aiPack).toBe(false);
    expect(spec.provisionScript).toBe(false);
  });
});

describe("formatJson", () => {
  it("lays JSON out as biome does: short scalar arrays inline", () => {
    expect(formatJson({ a: ["x", "y"], b: [], c: {}, d: { e: 1 } })).toBe(
      '{\n  "a": ["x", "y"],\n  "b": [],\n  "c": {},\n  "d": {\n    "e": 1\n  }\n}\n',
    );
    const long = Array.from({ length: 12 }, (_, i) => `item-${i}`);
    expect(formatJson({ long })).toBe(
      `{\n  "long": [\n${long.map((i) => `    "${i}"`).join(",\n")}\n  ]\n}\n`,
    );
  });
});

describe("run options", () => {
  it("defaults to install + git, no prune", () => {
    const template = { source: "/tmp/template" };
    expect(resolveRunOptions(flagsToRunInput(BARE), template)).toEqual({
      install: true,
      git: true,
      prune: false,
      template,
    });
    expect(
      resolveRunOptions(
        flagsToRunInput({ ...BARE, install: false, git: false, prune: true }),
        template,
      ),
    ).toEqual({ install: false, git: false, prune: true, template });
  });
});

/** A prompt UI that takes every default and records what it was asked. */
const asked: string[] = [];
const defaultsUi: PromptUi = {
  intro: () => {},
  warn: () => {},
  text: async (q) => {
    asked.push(q.message);
    return q.defaultValue;
  },
  multiselect: async (q) => {
    asked.push(q.message);
    return q.initialValues;
  },
  select: async (q) => {
    asked.push(q.message);
    return q.initialValue;
  },
  confirm: async (q) => {
    asked.push(q.message);
    return q.initialValue;
  },
};

describe("interactive mode", () => {
  beforeEach(() => {
    asked.length = 0;
  });

  async function interactive(flags: CliFlags) {
    const all = { ...BARE, ...flags };
    const answers = await runPrompts(
      "acme",
      flagsToSpecInput(all),
      flagsToRunInput(all),
      defaultsUi,
    );
    return { spec: toSpec("acme", answers.spec), run: answers.run };
  }

  it("asks everything when no flag is passed, and matches --yes", async () => {
    const { spec, run } = await interactive({});
    expect(asked.some((m) => m.startsWith("Which platforms"))).toBe(true);
    expect(
      asked.some((m) => m.startsWith("Choose an integration preset")),
    ).toBe(true);
    expect(spec).toEqual(fromFlags({ yes: true }));
    expect(run).toEqual({ prune: false, install: true, git: true });
  });

  // EXP-BUGS (d): interactive mode silently ignored these flags.
  it("lets explicit flags pre-answer the prompts, as under --yes", async () => {
    const flags: CliFlags = {
      web: false,
      integrations: "stripe,dataflare",
      ai: false,
      provision: false,
      forgegraph: true,
      install: false,
      git: false,
      prune: true,
      packageScope: "@acme",
    };
    const { spec, run } = await interactive(flags);

    expect(spec).toEqual(
      toSpec("acme", {
        ...flagsToSpecInput({ ...BARE, ...flags, yes: true }),
        displayName: "Acme",
      }),
    );
    expect(spec.platforms).toEqual({ web: false, mobile: true });
    expect(spec.integrations.stripe).toBe(true);
    expect(spec.analytics).toEqual({ web: [], native: ["dataflare"] });
    expect(spec.aiPack).toBe(false);
    expect(spec.provisionScript).toBe(false);
    expect(spec.forgegraph.enabled).toBe(true);
    expect(spec.packageScope).toBe("@acme");
    expect(run).toEqual({ prune: true, install: false, git: false });

    for (const skipped of [
      "Which platforms",
      "Package scope",
      "Choose an integration preset",
      "Enable integrations",
      "Enable ForgeGraph",
      "Include Gmacko AI",
      "Add the optional Claude SaaS bootstrap",
      "Include provisioning script",
      "Prune unused",
      "Run pnpm install",
      "Initialize a git",
    ]) {
      expect(asked.filter((m) => m.startsWith(skipped))).toEqual([]);
    }
  });

  it("asks for the Kanbanger project on web apps, skips it when flagged", async () => {
    await interactive({});
    expect(asked.filter((m) => m.startsWith("Kanbanger project"))).toHaveLength(
      1,
    );
    asked.length = 0;
    const { spec } = await interactive({
      kanbangerProject: "4d97d806-7d42-402d-bf0e-8cf37f1ecd93",
    });
    expect(asked.filter((m) => m.startsWith("Kanbanger project"))).toEqual([]);
    expect(spec.kanbanger?.project).toBe(
      "4d97d806-7d42-402d-bf0e-8cf37f1ecd93",
    );
    asked.length = 0;
    await interactive({ web: false });
    expect(asked.filter((m) => m.startsWith("Kanbanger project"))).toEqual([]);
  });

  it("keeps --web/--mobile answers and --no-mobile", async () => {
    const { spec } = await interactive({ mobile: false });
    expect(spec.platforms).toEqual({ web: true, mobile: false });
    expect(spec.analytics.native).toEqual([]);
  });
});
