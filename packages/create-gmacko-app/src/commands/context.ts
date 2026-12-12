/**
 * What every lifecycle command shares: how it talks to the user, where the
 * capability data comes from, and how it reads an app's spec and lock.
 * Commands never call `process.exit`; they return an exit code (see exit.ts).
 */
import fs from "node:fs";
import path from "node:path";
import * as p from "@clack/prompts";
import {
  type AppSpec,
  type CapabilityRegistry,
  canonicalJson,
  type Exec,
  type JsonValue,
  KNOWN_TRANSFORMS,
  LOCK_FILE,
  type Lock,
  parseLock,
  parseSpec,
  type RegistrySource,
  registrySource,
  STUBS,
  type TemplateSource,
  type TransformTable,
  transformTable,
  validateRegistry,
} from "@gmacko/foundry";
import { formatJson, templateFromEnv } from "../app-spec.js";
import {
  resolveTemplate,
  templateSourceOf,
  templateTag,
} from "../template-source.js";
import type { DoctorReport } from "./doctor.js";
import { CommandError, EXIT } from "./exit.js";
import type { PlanReport } from "./plan.js";

/** The desired-state file, relative to the app root. */
export const SPEC_FILE = "app.spec.json";

/** The capability data and code the engine applies. Injected in tests. */
export interface Toolkit {
  readonly registrySource: RegistrySource;
  readonly knownTransforms: readonly string[];
  readonly transforms: TransformTable;
  readonly stubs: Readonly<Record<string, string>>;
}

export const DEFAULT_TOOLKIT: Toolkit = {
  registrySource,
  knownTransforms: KNOWN_TRANSFORMS,
  transforms: transformTable,
  stubs: STUBS,
};

export interface CommandIO {
  readonly cwd: string;
  readonly env: NodeJS.ProcessEnv;
  readonly stdout: (text: string) => void;
  readonly stderr: (text: string) => void;
  /** Asks a yes/no question; `null` when there is no TTY to ask on. */
  readonly confirm: ((message: string) => Promise<boolean>) | null;
  readonly exec?: Exec;
}

export interface CommandContext {
  /** The bin name the user ran (`create-gmacko-app` or `gmacko`). */
  readonly bin: string;
  /** This CLI's version. */
  readonly version: string;
  readonly io: CommandIO;
  readonly toolkit: Toolkit;
}

export function processIO(): CommandIO {
  const interactive = Boolean(process.stdin.isTTY && process.stdout.isTTY);
  return {
    cwd: process.cwd(),
    env: process.env,
    stdout: (text) => process.stdout.write(text),
    stderr: (text) => process.stderr.write(text),
    confirm: interactive
      ? async (message) => {
          const answer = await p.confirm({ message });
          return !p.isCancel(answer) && answer;
        }
      : null,
  };
}

export function registryOf(toolkit: Toolkit): CapabilityRegistry {
  return validateRegistry(toolkit.registrySource, toolkit.knownTransforms);
}

/** Confirms, or refuses without a TTY unless `--yes`. */
export async function confirmOrExit(
  context: CommandContext,
  yes: boolean | undefined,
  message: string,
): Promise<void> {
  if (yes) return;
  const ask = context.io.confirm;
  if (ask === null) {
    throw new CommandError(
      EXIT.cancelled,
      "Confirmation needed and there is no terminal to ask on; pass --yes.",
    );
  }
  if (!(await ask(message))) {
    throw new CommandError(EXIT.cancelled, "Cancelled; nothing was written.");
  }
}

/** The app root: `--cwd` or the working directory. */
export function appRoot(context: CommandContext, dir?: string): string {
  return path.resolve(context.io.cwd, dir ?? ".");
}

function notManaged(context: CommandContext, root: string, missing: string) {
  return new CommandError(
    EXIT.notManaged,
    `No ${missing} in ${root}: this app is not managed by create-gmacko-app yet.\n` +
      `Run \`${context.bin} adopt\` to infer its spec and start managing it` +
      " (add `--baseline <template-ref>` to claim the files that still match that template).",
  );
}

export interface LoadedApp {
  readonly root: string;
  readonly spec: AppSpec;
  readonly lock: Lock;
}

/** Reads and validates app.spec.json and app.lock.json. */
export function loadApp(context: CommandContext, root: string): LoadedApp {
  const specPath = path.join(root, SPEC_FILE);
  const lockPath = path.join(root, LOCK_FILE);
  if (!fs.existsSync(specPath)) throw notManaged(context, root, SPEC_FILE);
  const spec = parseSpec(fs.readFileSync(specPath, "utf8"));
  if (!fs.existsSync(lockPath)) throw notManaged(context, root, LOCK_FILE);
  const lock = parseLock(fs.readFileSync(lockPath, "utf8"));
  return { root, spec, lock };
}

/** Validates a spec built in memory (the one path to an AppSpec). */
export function validSpec(spec: AppSpec): AppSpec {
  return parseSpec(canonicalJson(spec));
}

/** `app.spec.json` text, laid out as `create` writes it. */
export function specText(spec: AppSpec): string {
  return formatJson(JSON.parse(canonicalJson(spec)));
}

/**
 * The template source: `CREATE_GMACKO_APP_TEMPLATE_REPO` (a local directory
 * or a git URL), else the published template repository.
 */
export function templateSource(env: NodeJS.ProcessEnv): TemplateSource {
  return templateSourceOf(templateFromEnv(env));
}

/** The template ref this CLI ships with, `template-v<version>`. */
export function cliTemplateRef(version: string): string {
  return templateTag(version);
}

/**
 * The template ref a command targets, as `create` records it:
 * `CREATE_GMACKO_APP_TEMPLATE_REF` when set (checked against the lock
 * schema), else this CLI's `template-v<version>` for a git template, or the
 * content-pinned `npm:create-gmacko-app@<version>+sha256:<digest>` of a
 * local template directory.
 */
export function targetTemplateRef(context: CommandContext): string {
  const explicit = context.io.env.CREATE_GMACKO_APP_TEMPLATE_REF;
  if (explicit) return assertTemplateRef(explicit, context.version);
  return resolveTemplate(templateFromEnv(context.io.env), context.version)
    .templateRef;
}

/** Refuses a ref the lock schema would not accept, before any write. */
export function assertTemplateRef(ref: string, version: string): string {
  try {
    parseLock(
      JSON.stringify({
        version: 1,
        cli: version,
        install: "done",
        capabilities: {
          probe: {
            version: 1,
            templateRef: ref,
            files: {},
            regions: {},
            ownership: "unverified",
          },
        },
      }),
    );
  } catch {
    throw new CommandError(
      EXIT.invalid,
      `Template ref "${ref}" is not usable: it must be template-v<semver>, npm:create-gmacko-app@<semver>+sha256:<hex> or git:<ref>.`,
    );
  }
  return ref;
}

/** The reports the commands print as JSON. */
export type PrintedReport = PlanReport | DoctorReport;

/** Sorted, 2-space JSON: equal data prints identical bytes. */
export function canonicalPretty(report: PrintedReport): string {
  // A JSON round trip turns the typed report into plain JSON data (and
  // drops undefined members) before it is put in canonical order.
  const json: JsonValue = JSON.parse(JSON.stringify(report));
  return `${JSON.stringify(JSON.parse(canonicalJson(json)), null, 2)}\n`;
}
