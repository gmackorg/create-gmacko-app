import path from "node:path";
import { sha256 } from "../hash.js";
import { RegionNotFoundError } from "./errors.js";

/**
 * Marker regions: the lines between `gmacko:begin <id>` and
 * `gmacko:end <id>` comment lines. The body is the exact text between the
 * end of the begin line and the start of the end line (empty when the end
 * line follows the begin line directly).
 */

type CommentStyle = "slash" | "jsx" | "block" | "hash" | "html";

const STYLE_PATTERNS: Readonly<Record<CommentStyle, RegExp>> = {
  slash: /^[ \t]*\/\/[ \t]*gmacko:(begin|end)[ \t]+(\S+)[ \t]*$/,
  jsx: /^[ \t]*\{\/\*[ \t]*gmacko:(begin|end)[ \t]+(\S+)[ \t]*\*\/\}[ \t]*$/,
  block: /^[ \t]*\/\*[ \t]*gmacko:(begin|end)[ \t]+(\S+)[ \t]*\*\/[ \t]*$/,
  hash: /^[ \t]*#[ \t]*gmacko:(begin|end)[ \t]+(\S+)[ \t]*$/,
  html: /^[ \t]*<!--[ \t]*gmacko:(begin|end)[ \t]+(\S+)[ \t]*-->[ \t]*$/,
};

/** Any mention of a marker for a capability-shaped id, whatever the syntax. */
const LOOSE = /gmacko:(begin|end)[ \t]+([a-z][a-z0-9]*(?:[-.][a-z0-9]+)*)/;

const STYLES_BY_EXTENSION = new Map<string, readonly CommentStyle[]>(
  Object.entries({
    ".ts": ["slash", "jsx"],
    ".tsx": ["slash", "jsx"],
    ".js": ["slash", "jsx"],
    ".jsx": ["slash", "jsx"],
    ".mjs": ["slash"],
    ".cjs": ["slash"],
    ".mts": ["slash"],
    ".cts": ["slash"],
    // JSONC allows comments; plain .json cannot carry markers.
    ".jsonc": ["slash"],
    ".css": ["block"],
    ".yml": ["hash"],
    ".yaml": ["hash"],
    ".sh": ["hash"],
    ".toml": ["hash"],
    ".env": ["hash"],
    ".md": ["html"],
    ".html": ["html"],
  } satisfies Record<string, readonly CommentStyle[]>),
);

/** The comment styles a file may use for markers, or `null` (none). */
export function markerStyles(file: string): readonly CommentStyle[] | null {
  const base = path.posix.basename(file);
  // `.env`, `.env.example`, `.env.local`: dotenv files.
  if (base === ".env" || base.startsWith(".env.")) return ["hash"];
  return STYLES_BY_EXTENSION.get(path.posix.extname(file)) ?? null;
}

export interface MarkerSpan {
  /** Offset of the first body character. */
  readonly bodyStart: number;
  /** Offset just past the last body character (start of the end line). */
  readonly bodyEnd: number;
}

interface Line {
  readonly start: number;
  /** Offset just past the line terminator. */
  readonly next: number;
  readonly text: string;
}

function lines(text: string): Line[] {
  const out: Line[] = [];
  let start = 0;
  while (start < text.length) {
    const newline = text.indexOf("\n", start);
    const end = newline === -1 ? text.length : newline;
    const next = newline === -1 ? text.length : newline + 1;
    const raw = text.slice(start, end);
    out.push({
      start,
      next,
      text: raw.endsWith("\r") ? raw.slice(0, -1) : raw,
    });
    start = next;
  }
  return out;
}

/**
 * Locates the marker pair for `id` in `text` (of repo file `file`). Throws
 * `RegionNotFoundError` when the file cannot carry markers, a marker uses
 * the wrong comment syntax, or the pair is missing, duplicated or reversed.
 */
export function findMarker(text: string, file: string, id: string): MarkerSpan {
  const label = `marker:${file}#${id}`;
  const styles = markerStyles(file);
  if (styles === null) {
    throw new RegionNotFoundError(
      file,
      label,
      "unsupported-file",
      `${path.posix.extname(file) || path.posix.basename(file)} files cannot carry markers`,
    );
  }
  const begins: Line[] = [];
  const ends: Line[] = [];
  for (const line of lines(text)) {
    const loose = LOOSE.exec(line.text);
    if (loose === null || loose[2] !== id) continue;
    const strict = styles
      .map((style) => STYLE_PATTERNS[style].exec(line.text))
      .find((match) => match !== null && match[2] === id);
    if (strict === undefined || strict === null) {
      throw new RegionNotFoundError(
        file,
        label,
        "bad-syntax",
        `"${line.text.trim()}" is not a ${styles.join("/")} comment marker`,
      );
    }
    (strict[1] === "begin" ? begins : ends).push(line);
  }
  if (begins.length === 0 && ends.length === 0) {
    throw new RegionNotFoundError(file, label, "missing");
  }
  if (begins.length > 1 || ends.length > 1) {
    throw new RegionNotFoundError(
      file,
      label,
      "duplicate",
      `${begins.length} begin / ${ends.length} end markers`,
    );
  }
  const begin = begins[0];
  const end = ends[0];
  if (begin === undefined || end === undefined || end.start < begin.next) {
    throw new RegionNotFoundError(
      file,
      label,
      "unbalanced",
      begin === undefined
        ? "no begin marker"
        : end === undefined
          ? "no end marker"
          : "end before begin",
    );
  }
  return { bodyStart: begin.next, bodyEnd: end.start };
}

export function readMarkerBody(text: string, file: string, id: string): string {
  const span = findMarker(text, file, id);
  return text.slice(span.bodyStart, span.bodyEnd);
}

/** Replaces the body, keeping both marker lines. */
export function replaceMarkerBody(
  text: string,
  file: string,
  id: string,
  body: string,
): string {
  const span = findMarker(text, file, id);
  return text.slice(0, span.bodyStart) + body + text.slice(span.bodyEnd);
}

/** sha256 of the exact body. */
export function hashMarkerBody(body: string): string {
  return sha256(body);
}
