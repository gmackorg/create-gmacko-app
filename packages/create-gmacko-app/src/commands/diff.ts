/**
 * A small unified diff (LCS over lines, 3 lines of context), enough to show
 * a user what they changed in a file `upgrade` will not touch.
 */

const CONTEXT = 3;
/** Above this many line pairs the LCS table is not built. */
const MAX_CELLS = 4_000_000;

type Line = { readonly op: " " | "-" | "+"; readonly text: string };

function splitLines(text: string): string[] {
  if (text === "") return [];
  const lines = text.split("\n");
  if (lines[lines.length - 1] === "") lines.pop();
  return lines;
}

function lcsScript(a: readonly string[], b: readonly string[]): Line[] | null {
  // Trim the common prefix and suffix first: edits are usually small.
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const midA = a.slice(start, endA);
  const midB = b.slice(start, endB);
  const n = midA.length;
  const m = midB.length;
  if ((n + 1) * (m + 1) > MAX_CELLS) return null;
  // lcs[i * width + j]: LCS length of midA[i..] and midB[j..].
  const width = m + 1;
  const lcs = new Uint32Array((n + 1) * width);
  const at = (i: number, j: number) => lcs[i * width + j] ?? 0;
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lcs[i * width + j] =
        midA[i] === midB[j]
          ? at(i + 1, j + 1) + 1
          : Math.max(at(i + 1, j), at(i, j + 1));
    }
  }
  const script: Line[] = a.slice(0, start).map((text) => ({ op: " ", text }));
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    const left = midA[i];
    const right = midB[j];
    if (left !== undefined && right !== undefined && left === right) {
      script.push({ op: " ", text: left });
      i++;
      j++;
    } else if (
      left !== undefined &&
      (right === undefined || at(i + 1, j) >= at(i, j + 1))
    ) {
      // Deletions before insertions, as `diff -u` prints them.
      script.push({ op: "-", text: left });
      i++;
    } else if (right !== undefined) {
      script.push({ op: "+", text: right });
      j++;
    }
  }
  for (const text of a.slice(endA)) script.push({ op: " ", text });
  return script;
}

/**
 * Unified diff of `before` → `after`, labelled `a/<label>` and `b/<label>`.
 * Empty when equal.
 */
export function unifiedDiff(
  label: string,
  before: string | null,
  after: string | null,
): string {
  if (before === after) return "";
  const header = [
    `--- ${before === null ? "/dev/null" : `a/${label}`}`,
    `+++ ${after === null ? "/dev/null" : `b/${label}`}`,
  ];
  const a = splitLines(before ?? "");
  const b = splitLines(after ?? "");
  const script = lcsScript(a, b);
  if (script === null) {
    return `${header.join("\n")}\n@@ files differ (too large to diff) @@\n`;
  }
  const changed = script
    .map((line, index) => (line.op === " " ? -1 : index))
    .filter((index) => index >= 0);
  if (changed.length === 0) {
    // Only a trailing newline differs.
    return `${header.join("\n")}\n@@ trailing newline differs @@\n`;
  }
  // Group changes into hunks with CONTEXT lines around them.
  const hunks: [number, number][] = [];
  for (const index of changed) {
    const from = Math.max(0, index - CONTEXT);
    const to = Math.min(script.length - 1, index + CONTEXT);
    const last = hunks[hunks.length - 1];
    if (last !== undefined && from <= last[1] + 1) last[1] = to;
    else hunks.push([from, to]);
  }
  const out = [...header];
  for (const [from, to] of hunks) {
    let aLine = 1;
    let bLine = 1;
    for (const line of script.slice(0, from)) {
      if (line.op !== "+") aLine++;
      if (line.op !== "-") bLine++;
    }
    const body = script.slice(from, to + 1);
    const aCount = body.filter((l) => l.op !== "+").length;
    const bCount = body.filter((l) => l.op !== "-").length;
    out.push(
      `@@ -${aCount === 0 ? aLine - 1 : aLine},${aCount} +${bCount === 0 ? bLine - 1 : bLine},${bCount} @@`,
    );
    for (const line of body) out.push(`${line.op}${line.text}`);
  }
  return `${out.join("\n")}\n`;
}
