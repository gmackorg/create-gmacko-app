import type { ApplyResult } from "@gmacko/foundry";
import pc from "picocolors";
import type { CommandContext } from "./context.js";

/** What an apply changed, and what is left to do. */
export function printApplied(
  context: CommandContext,
  result: ApplyResult,
  alsoWritten: readonly string[] = [],
): void {
  const written = [...new Set([...result.written, ...alsoWritten])].sort();
  const lines = [pc.green(`Wrote ${written.length} path(s):`)];
  for (const file of written) lines.push(`  ${file}`);
  if (result.removed.length > 0) {
    lines.push(pc.yellow(`Removed ${result.removed.length} path(s):`));
    for (const file of result.removed) lines.push(`  ${file}`);
  }
  for (const skipped of result.skipped) {
    lines.push(
      pc.yellow(
        `Skipped ${skipped.capability}: ${skipped.reason ?? "skip"}${skipped.detail === undefined ? "" : ` (${skipped.detail})`}`,
      ),
    );
  }
  if (result.lock.install === "pending") {
    lines.push(
      pc.dim(
        "Dependencies not installed (install: pending); run `pnpm install`.",
      ),
    );
  }
  lines.push(pc.dim("Review the changes and commit them."));
  context.io.stdout(`${lines.join("\n")}\n`);
}
