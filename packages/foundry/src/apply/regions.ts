import type { JsonRegion, Region } from "../capability.js";
import { regionId } from "../capability.js";
import { RegionConflictError, RegionNotFoundError } from "./errors.js";
import {
  decodePointer,
  dropEmptyDependencyMap,
  hashJsonValue,
  type JsonHit,
  type JsonLocation,
  readJsonRegion,
  removeJsonRegion,
  setJsonRegion,
} from "./json.js";
import {
  findMarker,
  hashMarkerBody,
  readMarkerBody,
  replaceMarkerBody,
} from "./markers.js";
import { type RenderNames, renderFile } from "./render.js";

/**
 * Region operations over one document's text, for either kind. `names` is
 * the naming the document is in: `null` for raw template text, the app's
 * names for a renamed app (JSON pointers and select values spell package
 * names, so they are rendered before lookup).
 */

/** The concrete JSON location of a region in a document named `names`. */
export function jsonLocation(
  region: JsonRegion,
  names: RenderNames | null,
): JsonLocation {
  const render = (value: string) => renderFile(region.file, value, names);
  return {
    segments: decodePointer(region.pointer).map(render),
    select:
      region.select === undefined
        ? undefined
        : { key: region.select.key, value: render(region.select.value) },
  };
}

/** sha256 of a region's content, or `null` when it is absent. */
export function regionHash(
  text: string,
  region: Region,
  names: RenderNames | null,
): string | null {
  const label = regionId(region);
  if (region.kind === "marker") {
    return hashMarkerBody(readMarkerBody(text, region.file, region.id));
  }
  const hit = readJsonRegion(
    text,
    region.file,
    label,
    jsonLocation(region, names),
  );
  return hit === null ? null : hashJsonValue(hit.value);
}

/** Template content of a region, rendered for insertion into an app. */
export type RegionContent =
  | { readonly kind: "marker"; readonly body: string }
  | {
      readonly kind: "json";
      readonly hit: Pick<
        JsonHit,
        "raw" | "entry" | "indent" | "siblings" | "identity"
      >;
    };

/**
 * Reads a region from raw template text and renders it with `names` (or
 * leaves it raw for `null`). Throws `RegionNotFoundError` when absent.
 */
export function templateRegion(
  templateText: string,
  region: Region,
  names: RenderNames | null,
): RegionContent {
  const render = (value: string) => renderFile(region.file, value, names);
  if (region.kind === "marker") {
    return {
      kind: "marker",
      body: render(readMarkerBody(templateText, region.file, region.id)),
    };
  }
  const label = regionId(region);
  const hit = readJsonRegion(
    templateText,
    region.file,
    label,
    jsonLocation(region, null),
  );
  if (hit === null)
    throw new RegionNotFoundError(region.file, label, "missing");
  return {
    kind: "json",
    hit: {
      raw: render(hit.raw),
      entry: render(hit.entry),
      indent: hit.indent,
      siblings: hit.siblings.map(render),
      identity: render(hit.identity),
    },
  };
}

/** Writes `content` into the region (insert or replace). */
export function writeRegion(
  text: string,
  region: Region,
  names: RenderNames | null,
  content: RegionContent,
): string {
  if (region.kind === "marker" && content.kind === "marker") {
    return replaceMarkerBody(text, region.file, region.id, content.body);
  }
  if (region.kind === "json" && content.kind === "json") {
    return setJsonRegion(
      text,
      region.file,
      regionId(region),
      jsonLocation(region, names),
      content.hit,
    );
  }
  throw new TypeError(`region ${regionId(region)}: content kind mismatch`);
}

/**
 * The absent form of a region: a JSON value is removed, a marker body is
 * emptied (markers stay). With `allowMissing`, an absent JSON value is
 * left alone; a missing marker pair always throws.
 */
export function clearRegion(
  text: string,
  region: Region,
  names: RenderNames | null,
  allowMissing = false,
): string {
  if (region.kind === "marker") {
    return replaceMarkerBody(text, region.file, region.id, "");
  }
  const location = jsonLocation(region, names);
  const label = regionId(region);
  if (
    allowMissing &&
    readJsonRegion(text, region.file, label, location) === null
  ) {
    return text;
  }
  return dropEmptyDependencyMap(
    removeJsonRegion(text, region.file, label, location),
    region.file,
    location.segments,
  );
}

/**
 * Refuses to fill a region that already holds other content: a marker body
 * must be empty (or already equal), a JSON value absent (or already equal).
 */
export function assertRegionFillable(
  text: string,
  region: Region,
  names: RenderNames | null,
  content: RegionContent,
): void {
  const label = regionId(region);
  if (region.kind === "marker") {
    const span = findMarker(text, region.file, region.id);
    const body = text.slice(span.bodyStart, span.bodyEnd);
    if (body !== "" && (content.kind !== "marker" || body !== content.body)) {
      throw new RegionConflictError(region.file, label);
    }
    return;
  }
  const current = readJsonRegion(
    text,
    region.file,
    label,
    jsonLocation(region, names),
  );
  if (
    current !== null &&
    (content.kind !== "json" || current.raw !== content.hit.raw)
  ) {
    throw new RegionConflictError(region.file, label);
  }
}
