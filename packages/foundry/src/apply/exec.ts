import { execFileSync } from "node:child_process";

export interface ExecOptions {
  readonly cwd?: string;
}

/**
 * Runs a program with an argument array (never a shell string) and returns
 * its stdout; throws on a non-zero exit with the output attached (as
 * `execFileSync` does). Injected in tests.
 */
export type Exec = (
  file: string,
  args: readonly string[],
  options?: ExecOptions,
) => string;

export const defaultExec: Exec = (file, args, options) =>
  execFileSync(file, [...args], {
    cwd: options?.cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 256 * 1024 * 1024,
  });

function field(error: Error, name: "stdout" | "stderr"): string {
  if (!(name in error)) return "";
  const value = Object.getOwnPropertyDescriptor(error, name)?.value;
  if (value instanceof Buffer) return value.toString("utf8");
  return value === undefined || value === null ? "" : String(value);
}

/** The last `lines` lines of a failed command's stdout + stderr, or its message. */
export function outputTail(cause: Error, lines = 40): string {
  const combined =
    `${field(cause, "stdout")}\n${field(cause, "stderr")}`.trim();
  const text = combined === "" ? cause.message : combined;
  return redactUrl(text.split("\n").slice(-lines).join("\n"));
}

/** Hides `user:password@` in URLs so errors never carry credentials. */
export function redactUrl(value: string): string {
  return value.replace(/(\/\/)[^/@\s]+@/g, "$1***@");
}
