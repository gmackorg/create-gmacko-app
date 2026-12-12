import {
  applyEdits,
  type FormattingOptions,
  findNodeAtLocation,
  getNodeValue,
  type JSONPath,
  modify,
  type Node,
  type ParseError,
  parseTree,
} from "jsonc-parser";
import { digest, type JsonValue } from "../hash.js";
import { RegionNotFoundError } from "./errors.js";

/**
 * JSON/JSONC regions through `jsonc-parser`: a value at an RFC 6901 pointer
 * (never an array index), or the one array element whose `key` field equals
 * `value`. Edits go through `modify`, so comments and the formatting of the
 * rest of the document are preserved.
 */

export interface JsonSelect {
  readonly key: string;
  readonly value: string;
}

/** Where a region lives in one concrete document (names already applied). */
export interface JsonLocation {
  /** Decoded pointer segments (object keys only). */
  readonly segments: readonly string[];
  readonly select?: JsonSelect | undefined;
}

export interface JsonHit {
  readonly value: JsonValue;
  /** The value's exact source text. */
  readonly raw: string;
  /** The member's source text: `"key": value` for a property, else the value. */
  readonly entry: string;
  /** Leading whitespace of the line the member starts on. */
  readonly indent: string;
  /**
   * Sibling identities in document order, used to insert at the same place
   * elsewhere: object keys, or the `select.key` values of array elements.
   */
  readonly siblings: readonly string[];
  /** This region's identity among `siblings`. */
  readonly identity: string;
}

/** Decodes an RFC 6901 pointer (`/a/b~1c` → `["a", "b/c"]`). */
export function decodePointer(pointer: string): string[] {
  return pointer
    .slice(1)
    .split("/")
    .map((segment) => segment.replaceAll("~1", "/").replaceAll("~0", "~"));
}

function parseDocument(text: string, file: string, label: string): Node {
  const errors: ParseError[] = [];
  const root = parseTree(text, errors, {
    allowTrailingComma: true,
    disallowComments: false,
  });
  if (root === undefined || errors.length > 0) {
    throw new RegionNotFoundError(
      file,
      label,
      "unsupported-file",
      "not valid JSON/JSONC",
    );
  }
  return root;
}

function propertyValue(element: Node, key: string): string | null {
  if (element.type !== "object") return null;
  for (const property of element.children ?? []) {
    const [keyNode, valueNode] = property.children ?? [];
    if (keyNode?.value === key && valueNode?.type === "string") {
      return String(valueNode.value);
    }
  }
  return null;
}

function objectKeys(node: Node | undefined): string[] {
  if (node?.type !== "object") return [];
  return (node.children ?? []).flatMap((property) => {
    const keyNode = property.children?.[0];
    return keyNode === undefined ? [] : [String(keyNode.value)];
  });
}

function elementIds(node: Node | undefined, key: string): string[] {
  if (node?.type !== "array") return [];
  return (node.children ?? []).map(
    (element) => propertyValue(element, key) ?? "",
  );
}

interface Located {
  readonly node: Node;
  readonly path: JSONPath;
}

function locate(
  root: Node,
  location: JsonLocation,
  file: string,
  label: string,
): Located | null {
  const segments = [...location.segments];
  const node = findNodeAtLocation(root, segments);
  if (location.select === undefined) {
    return node === undefined ? null : { node, path: segments };
  }
  if (node === undefined) return null;
  if (node.type !== "array") {
    throw new RegionNotFoundError(
      file,
      label,
      "missing",
      `/${segments.join("/")} is not an array`,
    );
  }
  const { key, value } = location.select;
  const hits: Located[] = [];
  (node.children ?? []).forEach((element, index) => {
    if (propertyValue(element, key) === value) {
      hits.push({ node: element, path: [...segments, index] });
    }
  });
  if (hits.length > 1) {
    throw new RegionNotFoundError(
      file,
      label,
      "duplicate",
      `${hits.length} elements have ${key} = ${value}`,
    );
  }
  return hits[0] ?? null;
}

function lineIndent(text: string, offset: number): string {
  const lineStart = text.lastIndexOf("\n", offset - 1) + 1;
  return /^[ \t]*/.exec(text.slice(lineStart, offset))?.[0] ?? "";
}

/** The member (property or element) node holding a located value. */
function entryNode(hit: Located, select: JsonSelect | undefined): Node {
  return select === undefined ? (hit.node.parent ?? hit.node) : hit.node;
}

/** The region's value, or `null` when it is absent. */
export function readJsonRegion(
  text: string,
  file: string,
  label: string,
  location: JsonLocation,
): JsonHit | null {
  const root = parseDocument(text, file, label);
  const hit = locate(root, location, file, label);
  if (hit === null) return null;
  const parent = findNodeAtLocation(root, [...location.segments]);
  const select = location.select;
  const entry = entryNode(hit, select);
  const value: JsonValue = getNodeValue(hit.node);
  return {
    value,
    raw: text.slice(hit.node.offset, hit.node.offset + hit.node.length),
    entry: text.slice(entry.offset, entry.offset + entry.length),
    indent: lineIndent(text, entry.offset),
    siblings:
      select === undefined
        ? objectKeys(hit.node.parent?.parent)
        : elementIds(parent, select.key),
    identity:
      select === undefined
        ? (location.segments[location.segments.length - 1] ?? "")
        : select.value,
  };
}

/** sha256 of the canonical JSON of a region value. */
export function hashJsonValue(value: JsonValue): string {
  return digest(value);
}

function formattingOf(text: string): FormattingOptions {
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const indented = /\n([ \t]+)\S/.exec(text)?.[1];
  if (indented?.startsWith("\t")) {
    return { insertSpaces: false, tabSize: 1, eol };
  }
  return { insertSpaces: true, tabSize: indented?.length ?? 2, eol };
}

/** Where to insert `identity` among `existing`, following `order`. */
function insertionIndex(
  existing: readonly string[],
  order: readonly string[],
  identity: string,
): number {
  const at = order.indexOf(identity);
  if (at !== -1) {
    for (let i = at - 1; i >= 0; i -= 1) {
      const found = existing.indexOf(order[i] ?? "");
      if (found !== -1) return found + 1;
    }
    for (let i = at + 1; i < order.length; i += 1) {
      const found = existing.indexOf(order[i] ?? "");
      if (found !== -1) return found;
    }
  }
  return existing.length;
}

/** Moves continuation lines of `raw` from indent `from` to indent `to`. */
function reindent(raw: string, from: string, to: string): string {
  return raw
    .split("\n")
    .map((line, i) =>
      i > 0 && line.startsWith(from) ? to + line.slice(from.length) : line,
    )
    .join("\n");
}

const end = (node: Node) => node.offset + node.length;

/**
 * Sets the region from the template's source text (names already applied).
 * Present: the value is replaced in place. Absent: the member is inserted
 * where the template has it relative to its siblings, using the
 * container's own separator, so nothing else in the document is
 * reformatted and remove-then-insert is byte-stable. Only a missing or
 * empty container falls back to `jsonc-parser`'s formatter.
 */
export function setJsonRegion(
  text: string,
  file: string,
  label: string,
  location: JsonLocation,
  incoming: Pick<JsonHit, "raw" | "entry" | "indent" | "siblings" | "identity">,
): string {
  const root = parseDocument(text, file, label);
  const hit = locate(root, location, file, label);
  const segments = [...location.segments];
  if (hit !== null) {
    const entry = entryNode(hit, location.select);
    const indent = lineIndent(text, entry.offset);
    return (
      text.slice(0, hit.node.offset) +
      reindent(incoming.raw, incoming.indent, indent) +
      text.slice(end(hit.node))
    );
  }
  const container =
    location.select === undefined
      ? findNodeAtLocation(root, segments.slice(0, -1))
      : findNodeAtLocation(root, segments);
  const members = container?.children ?? [];
  const expected = location.select === undefined ? "object" : "array";
  if (container === undefined || members.length === 0) {
    if (container !== undefined && container.type !== expected) {
      throw new RegionNotFoundError(
        file,
        label,
        "missing",
        `parent is not an ${expected}`,
      );
    }
    const placeholder = "__gmacko_foundry_region_value__";
    if (text.includes(placeholder)) {
      throw new RegionNotFoundError(
        file,
        label,
        "unsupported-file",
        "placeholder",
      );
    }
    const value = location.select === undefined ? placeholder : [placeholder];
    const edited = applyEdits(
      text,
      modify(text, segments, value, { formattingOptions: formattingOf(text) }),
    );
    const literal = JSON.stringify(placeholder);
    const at = edited.indexOf(literal);
    return (
      edited.slice(0, at) +
      reindent(incoming.raw, incoming.indent, lineIndent(edited, at)) +
      edited.slice(at + literal.length)
    );
  }
  if (container.type !== expected) {
    throw new RegionNotFoundError(
      file,
      label,
      "missing",
      `parent is not an ${expected}`,
    );
  }
  const ids =
    location.select === undefined
      ? objectKeys(container)
      : elementIds(container, location.select.key);
  const index = insertionIndex(ids, incoming.siblings, incoming.identity);
  const first = members[0];
  const second = members[1];
  const anchor = members[Math.max(0, index - 1)];
  if (first === undefined || anchor === undefined) {
    throw new RegionNotFoundError(file, label, "missing", "insertion failed");
  }
  // The separator between two members, comma included, e.g. ",\n    ".
  const sep =
    second === undefined
      ? text.slice(container.offset, first.offset).includes("\n")
        ? `,\n${lineIndent(text, first.offset)}`
        : ", "
      : text.slice(end(first), second.offset);
  const indent = lineIndent(text, anchor.offset);
  const item = reindent(incoming.entry, incoming.indent, indent);
  if (index === 0) {
    return text.slice(0, first.offset) + item + sep + text.slice(first.offset);
  }
  return text.slice(0, end(anchor)) + sep + item + text.slice(end(anchor));
}

/**
 * Removes the region's member together with one separator (the one before
 * it, or after it for the first member); throws `RegionNotFoundError` when
 * it is absent.
 */
export function removeJsonRegion(
  text: string,
  file: string,
  label: string,
  location: JsonLocation,
): string {
  const root = parseDocument(text, file, label);
  const hit = locate(root, location, file, label);
  if (hit === null) throw new RegionNotFoundError(file, label, "missing");
  const entry = entryNode(hit, location.select);
  const container = entry.parent;
  const members = container?.children ?? [];
  const index = members.indexOf(entry);
  const previous = members[index - 1];
  const next = members[index + 1];
  if (container === undefined || index === -1) {
    throw new RegionNotFoundError(file, label, "missing");
  }
  if (previous !== undefined) {
    return text.slice(0, end(previous)) + text.slice(end(entry));
  }
  if (next !== undefined) {
    return text.slice(0, entry.offset) + text.slice(next.offset);
  }
  // The only member. With nothing else inside, the container collapses to
  // `{}` / `[]` (what a JSON serializer writes); otherwise drop the member
  // (and its line, when it had one to itself), keeping the comments.
  const inner =
    text.slice(container.offset + 1, entry.offset) +
    text.slice(end(entry), end(container) - 1);
  if (/^\s*$/.test(inner)) {
    return text.slice(0, container.offset + 1) + text.slice(end(container) - 1);
  }
  const lineStart = text.lastIndexOf("\n", entry.offset - 1) + 1;
  const newline = text.indexOf("\n", end(entry));
  const lineEnd = newline === -1 ? text.length : newline + 1;
  const ownLine =
    /^[ \t]*$/.test(text.slice(lineStart, entry.offset)) &&
    /^[ \t]*\r?\n?$/.test(text.slice(end(entry), lineEnd)) &&
    newline !== -1;
  return ownLine
    ? text.slice(0, lineStart) + text.slice(lineEnd)
    : text.slice(0, entry.offset) + text.slice(end(entry));
}

/** The dependency maps of a package.json. */
const DEPENDENCY_MAPS: ReadonlySet<string> = new Set([
  "dependencies",
  "devDependencies",
  "optionalDependencies",
  "peerDependencies",
]);

/**
 * A package.json dependency map emptied by a region removal is removed
 * outright: sherif (the generated app's `lint:ws`, run on postinstall)
 * rejects an empty `dependencies` / `devDependencies` field.
 */
export function dropEmptyDependencyMap(
  text: string,
  file: string,
  segments: readonly string[],
): string {
  const [map, ...rest] = segments;
  if (
    !/(?:^|\/)package\.json$/.test(file) ||
    map === undefined ||
    rest.length !== 1 ||
    !DEPENDENCY_MAPS.has(map)
  ) {
    return text;
  }
  const root = parseDocument(text, file, map);
  const node = findNodeAtLocation(root, [map]);
  if (node?.type !== "object" || (node.children ?? []).length > 0) {
    return text;
  }
  return removeJsonRegion(text, file, map, { segments: [map] });
}
