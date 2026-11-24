/**
 * `adopt [--baseline <template-ref>]`: start managing an app scaffolded
 * before app.spec.json/app.lock.json. Infers a draft spec (each field shows
 * its source), writes it only after confirmation, and writes a lock whose
 * every capability is `ownership: "unverified"` (reported, never replaced).
 *
 * With `--baseline`, the template at that ref is rendered for the spec (a
 * `create` into a temporary directory) and only the files and regions that
 * are byte-equal to that rendering are claimed: their hashes are recorded,
 * and a capability whose owned content all matches is marked `verified`.
 * Without it, `templateRef` is this CLI's ref and is informational only.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  type AppSpec,
  acquireApplyLock,
  applyPlan,
  type CapabilityRegistry,
  type DesiredState,
  LOCK_FILE,
  type Lock,
  type LockedCapability,
  namesFromSpec,
  parseLock,
  parseSpec,
  reconcile,
  resolve,
  serializeLock,
  snapshotTree,
} from "@gmacko/foundry";
import pc from "picocolors";
import {
  appRoot,
  assertTemplateRef,
  type CommandContext,
  confirmOrExit,
  registryOf,
  SPEC_FILE,
  specText,
  targetTemplateRef,
  templateSource,
} from "./context.js";
import { CommandError, EXIT } from "./exit.js";
import { type InferredField, inferSpec } from "./infer.js";

export interface AdoptOptions {
  readonly baseline?: string;
  readonly yes?: boolean;
  readonly cwd?: string;
}

interface Claimed {
  readonly record: LockedCapability;
  readonly claimed: number;
  readonly total: number;
}

const sortRecord = (record: Record<string, string>) =>
  Object.fromEntries(
    Object.entries(record).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
  );

/** Renders the template at `ref` for `spec` and claims what matches. */
function claimAgainstBaseline(
  context: CommandContext,
  root: string,
  spec: AppSpec,
  desired: DesiredState,
  registry: CapabilityRegistry,
  ref: string,
): Map<string, Claimed> {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "gmacko-adopt-"));
  try {
    const rendered = applyPlan({
      root: path.join(tmp, "app"),
      mode: "create",
      spec,
      desired,
      plan: reconcile(desired, null, { files: {}, regions: {} }),
      lock: null,
      registry,
      transforms: context.toolkit.transforms,
      stubs: context.toolkit.stubs,
      source: templateSource(context.io.env),
      templateRef: ref,
      cliVersion: context.version,
      install: false,
      exec: context.io.exec,
      tmpRoot: tmp,
    }).lock;
    const snapshot = snapshotTree(root, {
      regions: desired.capabilities.flatMap((c) =>
        c.regions.map((r) => r.region),
      ),
      names: namesFromSpec(spec),
    });
    const out = new Map<string, Claimed>();
    for (const capability of desired.capabilities) {
      const base = rendered.capabilities[capability.id];
      if (base === undefined) continue;
      const files: Record<string, string> = {};
      const regions: Record<string, string> = {};
      for (const [file, hash] of Object.entries(base.files)) {
        if (snapshot.files[file] === hash) files[file] = hash;
      }
      for (const [region, hash] of Object.entries(base.regions)) {
        if (snapshot.regions[region] === hash) regions[region] = hash;
      }
      const total =
        Object.keys(base.files).length + Object.keys(base.regions).length;
      const claimed = Object.keys(files).length + Object.keys(regions).length;
      out.set(capability.id, {
        claimed,
        total,
        record: {
          version: capability.version,
          templateRef: ref,
          files: sortRecord(files),
          regions: sortRecord(regions),
          ownership: claimed === total ? "verified" : "unverified",
        },
      });
    }
    return out;
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function draftText(spec: AppSpec, fields: readonly InferredField[]): string {
  const lines = [pc.bold("Draft app.spec.json (inferred):"), specText(spec)];
  lines.push(pc.bold("Where each choice came from:"));
  for (const field of fields) {
    const color = field.source === "default" ? pc.yellow : pc.dim;
    lines.push(`  ${field.path.padEnd(28)} ${color(field.source)}`);
  }
  lines.push(
    pc.dim(
      "Values marked default were not found in the app; check them before confirming (or edit app.spec.json afterwards).",
    ),
  );
  return `${lines.join("\n")}\n`;
}

export async function runAdopt(
  context: CommandContext,
  options: AdoptOptions,
): Promise<number> {
  const root = appRoot(context, options.cwd);
  const specPath = path.join(root, SPEC_FILE);
  const lockPath = path.join(root, LOCK_FILE);
  if (fs.existsSync(specPath) && fs.existsSync(lockPath)) {
    throw new CommandError(
      EXIT.notManaged,
      `${root} is already managed (it has ${SPEC_FILE} and ${LOCK_FILE}); run \`${context.bin} doctor\` instead.`,
    );
  }
  if (!fs.existsSync(path.join(root, "package.json"))) {
    throw new CommandError(
      EXIT.notManaged,
      `${root} has no package.json; run adopt from the root of a create-gmacko-app app.`,
    );
  }
  const registry = registryOf(context.toolkit);
  const ref =
    options.baseline === undefined
      ? targetTemplateRef(context)
      : assertTemplateRef(options.baseline, context.version);

  // An existing spec is kept (only the lock is written); else infer one.
  const existing = fs.existsSync(specPath);
  let spec: AppSpec;
  if (existing) {
    spec = parseSpec(fs.readFileSync(specPath, "utf8"));
    context.io.stdout(`Using the existing ${SPEC_FILE}.\n`);
  } else {
    const inference = inferSpec(root, registry);
    spec = inference.spec;
    context.io.stdout(draftText(spec, inference.fields));
  }
  const desired = resolve(spec, registry);

  await confirmOrExit(
    context,
    options.yes,
    existing ? `Write ${LOCK_FILE}?` : `Write ${SPEC_FILE} and ${LOCK_FILE}?`,
  );

  const claims =
    options.baseline === undefined
      ? null
      : claimAgainstBaseline(context, root, spec, desired, registry, ref);
  const capabilities: Record<string, LockedCapability> = {};
  for (const capability of desired.capabilities) {
    capabilities[capability.id] = claims?.get(capability.id)?.record ?? {
      version: capability.version,
      templateRef: ref,
      files: {},
      regions: {},
      ownership: "unverified",
    };
  }
  const lock: Lock = parseLock(
    serializeLock({
      version: 1,
      cli: context.version,
      install: fs.existsSync(path.join(root, "node_modules"))
        ? "done"
        : "pending",
      capabilities: Object.fromEntries(
        Object.entries(capabilities).sort(([a], [b]) =>
          a < b ? -1 : a > b ? 1 : 0,
        ),
      ),
    }),
  );

  const release = acquireApplyLock(root);
  try {
    if (!existing) fs.writeFileSync(specPath, specText(spec));
    fs.writeFileSync(lockPath, serializeLock(lock));
  } finally {
    release();
  }

  const lines = [
    pc.green(
      `Wrote ${existing ? "" : `${SPEC_FILE} and `}${LOCK_FILE} (${Object.keys(capabilities).length} capabilities).`,
    ),
  ];
  if (claims === null) {
    lines.push(
      "Every capability is ownership: unverified; doctor reports them and upgrade leaves them alone.",
      `Rerun with --baseline <template-ref> to claim what still matches that template.`,
    );
  } else {
    for (const [id, claim] of [...claims.entries()].sort(([a], [b]) =>
      a < b ? -1 : a > b ? 1 : 0,
    )) {
      lines.push(
        `  ${claim.record.ownership === "verified" ? pc.green("verified  ") : pc.yellow("unverified")} ${id} ${pc.dim(`${claim.claimed}/${claim.total} matching ${ref}`)}`,
      );
    }
  }
  lines.push(pc.dim("Review and commit the new files."));
  context.io.stdout(`${lines.join("\n")}\n`);
  return EXIT.ok;
}
