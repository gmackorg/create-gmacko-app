import type { TransformDefinition } from "../transform.js";
import {
  type LegacyOptions,
  legacyOptions,
  MOBILE_APP_DIR,
  named,
  WEB_APP_DIR,
  workerName,
} from "./shared.js";

export const FORGEGRAPH_CONFIG_PATH = ".forgegraph.yaml";

/**
 * `.forgegraph.yaml`: the ForgeGraph repo contract for the web lane (one
 * `cloudflare-workers` target per stage, the D1 resources, the health URL and
 * the migrate-then-deploy sequence). A mobile-only app registers no stages.
 * Ported verbatim from scaffold.ts `createForgeGraphConfig`.
 */
export function renderForgeGraphConfig(options: LegacyOptions): string {
  const worker = workerName(options.appName);
  const notes = `# ForgeGraph operator notes:
# primary web service path: ${options.platforms.web ? WEB_APP_DIR : options.platforms.mobile ? MOBILE_APP_DIR : "."}
# healthcheck path: ${options.platforms.web ? "/.well-known/forge-health" : "n/a (mobile-only scaffold)"}
# database strategy: ${options.platforms.web ? `cloudflare-d1 (per stage; previews share ${worker}-preview)` : "n/a (mobile-only scaffold)"}
# preview domain: ${options.forgegraphPreviewDomain}
# production domain: ${options.forgegraphProductionDomain}
`;

  if (!options.platforms.web) {
    return `# ForgeGraph repo contract. This scaffold has no web app: the Expo app talks
# to a separately hosted API, so no stage is registered here. Add stages
# once a backend repo exists (see deploy/README.md for the Workers shape).
app: ${options.appName}
server: ${options.forgegraphServer}

${notes}`;
  }

  const stage = (name: string, sortOrder: number, workerSuffix: string) =>
    `  - name: ${name}
    sortOrder: ${sortOrder}
    targets:
      - name: web
        platform: cloudflare-workers
        config:
          workerName: ${worker}${workerSuffix}
          configPath: ${WEB_APP_DIR}/wrangler.jsonc
          environment: ${name}
          deploy: pnpm -F @gmacko/web deploy:${name}`;

  return `# ForgeGraph repo contract for the web lane (${WEB_APP_DIR} on Cloudflare Workers + D1).
# \`forge diff\` / \`forge apply\` sync this file with the server; \`forge deploy
# create <stage> --wait\` (pnpm forge:deploy:<stage>) runs the repo's deploy
# workflow for a cloudflare-workers target (deploy/forgegraph/deploy.yml).
#
# Deploy sequence per stage:
#   1. pnpm -F @gmacko/db migrate:remote --env <stage>   # D1 migrations, forward-only
#   2. pnpm -F @gmacko/web deploy:<stage>                # CLOUDFLARE_ENV=<stage> vite build && wrangler deploy
# scripts/deploy-stage.mjs is the single place that ordering lives: \`pnpm
# deploy:<stage>\` and deploy/forgegraph/deploy.yml both run it once and it
# does 1 then 2. ForgeGraph's own stage machinery runs the two halves
# separately — \`db.migrate\` below is step 1 (deploy-stage.mjs --migrate-only)
# and each target's \`deploy\` is step 2 alone — so a stage is migrated exactly
# once either way. A failing migration aborts the deploy. Migrations are expand/contract
# only (docs/drizzle-migrations.md).
#
# D1 is NOT provisioned by \`forge db create\`. Create the databases once with
# wrangler and put their ids in ${WEB_APP_DIR}/wrangler.jsonc (\`env.<stage>.d1_databases\`):
#   pnpm -F @gmacko/web exec wrangler d1 create ${worker}-staging
#   pnpm -F @gmacko/web exec wrangler d1 create ${worker}
#   pnpm -F @gmacko/web exec wrangler d1 create ${worker}-preview   # shared by PR previews
# Stage secrets live in ForgeGraph (\`forge secret set KEY --stage <stage>\`)
# and reach the Worker with \`pnpm secrets:push --stage <stage>\`.

app: ${options.appName}
server: ${options.forgegraphServer}

db:
  type: d1
  name: ${worker}
  # Run by ForgeGraph before the deploy step; FG_STAGE selects the stage.
  migrate: node scripts/deploy-stage.mjs --migrate-only
  migrateType: wrangler

stages:
${stage("staging", 10, "-staging")}
${stage("production", 20, "")}

resources:
  d1:
    - name: ${worker}-staging
      binding: DB
    - name: ${worker}
      binding: DB
    - name: ${worker}-preview
      binding: DB

health:
  # Served by the Worker (packages/api HealthApi); generic outside development.
  url: /.well-known/forge-health
  interval: 60
  timeout: 10

${notes}`;
}

/**
 * `.forgegraph.yaml` generated from the spec (the template's own file is
 * the template repo's contract). The README lines about ForgeGraph are the
 * capability's marker regions.
 */
export const forgegraphConfig: TransformDefinition = {
  name: "forgegraph-config",
  phase: "content",
  run(ctx) {
    if (ctx.mode === "remove" || !ctx.spec.forgegraph.enabled) return;
    ctx.app.writeText(
      FORGEGRAPH_CONFIG_PATH,
      named(ctx, renderForgeGraphConfig(legacyOptions(ctx.spec))),
    );
  },
};
