import { createHash } from "node:crypto";

/** A JSON document: what spec, lock, plan and desired state serialise to. */
export type JsonValue =
  | string
  | number
  | boolean
  | null
  | readonly JsonValue[]
  | { readonly [key: string]: JsonValue | undefined };

/**
 * JSON with object keys sorted by code unit at every depth and no
 * whitespace. `undefined` members are dropped, as `JSON.stringify` does, so
 * an optional field that is absent and one that is `undefined` hash the same.
 */
export function canonicalJson(value: JsonValue): string {
  if (value === null) return "null";
  if (Array.isArray(value)) {
    return `[${value.map((item: JsonValue) => canonicalJson(item)).join(",")}]`;
  }
  if (isJsonObject(value)) {
    const members: string[] = [];
    for (const key of Object.keys(value).sort()) {
      const member = value[key];
      if (member === undefined) continue;
      members.push(`${JSON.stringify(key)}:${canonicalJson(member)}`);
    }
    return `{${members.join(",")}}`;
  }
  if (Number.isNaN(value) || value === Infinity || value === -Infinity) {
    throw new RangeError(`canonicalJson: ${String(value)} is not JSON`);
  }
  return JSON.stringify(value);
}

export function isJsonObject(
  value: JsonValue,
): value is { readonly [key: string]: JsonValue | undefined } {
  return value !== null && !Array.isArray(value) && value instanceof Object;
}

/** Lower-case hex sha256 of UTF-8 text. */
export function sha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

/** sha256 of the canonical JSON form: equal data, equal digest. */
export function digest(value: JsonValue): string {
  return sha256(canonicalJson(value));
}

export const SHA256_PATTERN = /^[0-9a-f]{64}$/;
