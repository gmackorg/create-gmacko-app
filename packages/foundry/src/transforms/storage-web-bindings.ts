import type { TransformDefinition } from "../transform.js";
import { WEB_APP_DIR } from "./shared.js";

export const STORAGE_RUNTIME_PATH = `${WEB_APP_DIR}/src/server/runtime.ts`;
export const CF_TYPES_PATH = `${WEB_APP_DIR}/worker-configuration.d.ts`;
export const WRANGLER_PATH = `${WEB_APP_DIR}/wrangler.jsonc`;

const WITH_BUCKET = "createStorageHandlers(env.BUCKET, storageIdentity)";
const WITHOUT_BUCKET = "createStorageHandlers(undefined, storageIdentity)";

const R2_PROSE: readonly (readonly [string, string])[] = [
  [
    "`vars`, `d1_databases`, `r2_buckets` and `ratelimits` are not",
    "`vars`, `d1_databases` and `ratelimits` are not",
  ],
  ["`, and create each bucket with `wrangler r2 bucket create`.", "`."],
];

/**
 * Removes every `r2_buckets` binding (top level and each environment; the
 * json regions of storage.web, plus the comments above them) and the prose
 * that names them. Ported from scaffold.ts `removeR2Bindings`; also matches an
 * emptied `"r2_buckets": []`.
 */
export function removeR2Bindings(source: string): string {
  let out = source.replace(
    /\n[ \t]*(?:\/\/[^\n]*\n[ \t]*)*"r2_buckets": \[[^\]]*\],/g,
    "",
  );
  for (const [from, to] of R2_PROSE) out = out.replace(from, to);
  return out;
}

/** runtime.ts without the binding: the stub handlers take `undefined`. */
export const unbindStorageRuntime = (source: string): string =>
  source.replace(WITH_BUCKET, WITHOUT_BUCKET);

/** The generated types must agree with wrangler.jsonc (`check:cf-types`). */
export const removeBucketTypes = (source: string): string =>
  source.replace(/^[ \t]*BUCKET: R2Bucket;\r?\n/gm, "");

/**
 * The storage.web edits that cannot be regions: runtime.ts's call (an
 * argument, not a removable block), the generated worker-configuration.d.ts
 * (no markers allowed) and wrangler.jsonc's prose and binding comments. On
 * remove they are applied as the scaffolder did; on add or upgrade the
 * runtime call and generated types come back from the template.
 */
export const storageWebBindings: TransformDefinition = {
  name: "storage-web-bindings",
  phase: "content",
  run(ctx) {
    if (!ctx.app.exists(WRANGLER_PATH)) return;
    const edit = (path: string, change: (source: string) => string) => {
      if (!ctx.app.exists(path)) return;
      const source = ctx.app.readText(path);
      const next = change(source);
      if (next !== source) ctx.app.writeText(path, next);
    };
    if (ctx.mode === "remove") {
      edit(STORAGE_RUNTIME_PATH, unbindStorageRuntime);
      edit(CF_TYPES_PATH, removeBucketTypes);
      edit(WRANGLER_PATH, removeR2Bindings);
      return;
    }
    if (ctx.mode === "create") return;
    edit(STORAGE_RUNTIME_PATH, (s) => s.replace(WITHOUT_BUCKET, WITH_BUCKET));
    if (ctx.template.exists(CF_TYPES_PATH)) {
      edit(CF_TYPES_PATH, () =>
        ctx.render(ctx.template.readText(CF_TYPES_PATH)),
      );
    }
    edit(WRANGLER_PATH, (source) => {
      let out = source;
      for (const [from, to] of R2_PROSE) {
        if (!out.includes(from)) out = out.replace(to, from);
      }
      return out;
    });
  },
};
