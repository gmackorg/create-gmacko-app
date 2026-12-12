import { defineConfig } from "tsup";

export default defineConfig({
  entry: ["src/index.ts"],
  format: ["esm"],
  // No `dts`: this package is a CLI bin with no type consumers, and tsup's
  // dts build needs the TypeScript compiler API, which TypeScript 7 no
  // longer ships as `typescript`.
  clean: true,
  minify: false,
  sourcemap: true,
  target: "node26",
  // @gmacko/foundry is a private workspace package: bundle it (and the zod it
  // uses) into dist so the published CLI never imports an unpublished
  // package. scripts/pack-smoke.mjs installs the packed tarball outside the
  // workspace to prove it.
  noExternal: ["@gmacko/foundry"],
  banner: {
    js: "#!/usr/bin/env node",
  },
});
