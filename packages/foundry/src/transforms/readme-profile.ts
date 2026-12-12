import type { TransformDefinition } from "../transform.js";
import { buildSaasBootstrapContent } from "./saas-bootstrap-content.js";
import { type LegacyOptions, legacyOptions, named } from "./shared.js";

export const README_PATH = "README.md";
const startMarker = "<!-- SCAFFOLD_PROFILE_START -->";
const endMarker = "<!-- SCAFFOLD_PROFILE_END -->";

/**
 * Replaces README.md's `SCAFFOLD_PROFILE` block (inside the
 * `app.base.readme-profile` marker region) with the scaffold profile and the
 * agent quickstart, SaaS bootstrap and operator lane blocks the spec selects.
 * Ported from scaffold.ts `customizeGeneratedReadme`; a README without the
 * block is returned unchanged.
 */
export function applyReadmeProfile(
  readme: string,
  options: LegacyOptions,
): string {
  const profileBlock = buildScaffoldProfileBlock(options);
  const agentQuickstartBlock = options.includeAi
    ? `\n\n${buildAgentQuickstartBlock()}`
    : "";
  const saasBootstrapBlock =
    options.includeAi && options.saasBootstrap
      ? `\n\n${buildSaasBootstrapBlock(options)}`
      : "";
  const operatorLaneBlock = options.operatorLane
    ? `\n\n${buildOperatorLaneBlock()}`
    : "";
  const startIndex = readme.indexOf(startMarker);
  const endIndex = readme.indexOf(endMarker);

  if (startIndex === -1 || endIndex === -1 || endIndex < startIndex) {
    return readme;
  }

  return (
    readme.slice(0, startIndex) +
    profileBlock +
    agentQuickstartBlock +
    saasBootstrapBlock +
    operatorLaneBlock +
    readme.slice(endIndex + endMarker.length)
  );
}

export const readmeProfile: TransformDefinition = {
  name: "readme-profile",
  phase: "content",
  run(ctx) {
    if (ctx.mode === "remove" || !ctx.app.exists(README_PATH)) return;
    const readme = ctx.app.readText(README_PATH);
    const updated = applyReadmeProfile(readme, legacyOptions(ctx.spec));
    if (updated === readme) return;
    // Only the regenerated block needs naming; the rest is already the app's.
    const start = updated.indexOf(startMarker);
    const end = updated.lastIndexOf(endMarker) + endMarker.length;
    ctx.app.writeText(
      README_PATH,
      ctx.mode === "create"
        ? updated
        : updated.slice(0, start) +
            named(ctx, updated.slice(start, end)) +
            updated.slice(end),
    );
  },
};

function buildAgentQuickstartBlock(): string {
  return `## Agent quickstart

- Read \`AGENTS.md\` first for the shared repo rules.
- Use \`.mcp.json\` for the repo MCP server setup.
- Claude Code users should check \`.claude/settings.json\`.
- OpenCode users should check \`opencode.json\`.
`;
}

function buildSaasBootstrapBlock(options: LegacyOptions): string {
  return buildSaasBootstrapContent(options, true);
}

function buildOperatorLaneBlock(): string {
  return `## Operator lane

- This scaffold includes CLI + MCP wrappers over the same HTTP API (\`@gmacko/api-client\`).
- Use \`pnpm api:ops -- --help\` for the terminal operator surface.
- Start with \`pnpm api:ops -- auth_help\` for login guidance.
- Use \`pnpm api:ops -- get_workspace_context\` to inspect the current workspace.
- Use \`pnpm api:ops -- list_api_keys\` and \`pnpm api:ops -- create_api_key --name automation\` for automation credentials.
- Use \`pnpm api:ops -- get_billing_overview\` for usage and limits.
- Use \`pnpm mcp:app\` to run the local MCP server. \`auth_help\` works without an API key; protected tools require \`GMACKO_API_KEY\` (a key holding the \`admin\` scope).
`;
}

function buildScaffoldProfileBlock(options: LegacyOptions): string {
  const platforms = [
    options.platforms.web
      ? "Web (TanStack Start + Effect on Cloudflare Workers, D1)"
      : null,
    options.platforms.mobile ? "Expo" : null,
  ].filter(Boolean);

  const integrations = [
    options.integrations.sentry ? "Sentry" : null,
    options.integrations.dataflare ? "Dataflare" : null,
    options.integrations.stripe ? "Stripe" : null,
    options.integrations.revenuecat ? "RevenueCat" : null,
    options.integrations.notifications ? "Push notifications" : null,
    options.integrations.email.enabled
      ? `Email (${options.integrations.email.provider})`
      : null,
    options.integrations.forgegraph
      ? "ForgeGraph (.forgegraph.yaml + forge:* scripts)"
      : null,
    options.integrations.realtime.enabled
      ? "Realtime + Jobs (Redis + BullMQ, Node services only)"
      : null,
    options.integrations.storage.enabled
      ? `Storage (${options.integrations.storage.provider})`
      : null,
  ].filter(Boolean);

  const saasLayers = [
    options.saasCollaboration ? "collaboration" : null,
    options.saasBilling ? "billing" : null,
    options.saasMetering ? "metering" : null,
    options.saasSupport ? "support" : null,
    options.saasLaunch ? "launch" : null,
    options.saasReferrals ? "referrals" : null,
    options.saasOperatorApis ? "operator APIs" : null,
  ].filter(Boolean);

  const preferredDevCommands = [
    "- `pnpm bootstrap:local`",
    options.platforms.web ? "- `pnpm dev`" : null,
    options.platforms.mobile
      ? "- `pnpm --filter @gmacko/expo dev:client`"
      : null,
    options.operatorLane ? "- `pnpm api:ops -- --help`" : null,
  ]
    .filter(Boolean)
    .join("\n");

  const deployPath = options.platforms.web
    ? "ForgeGraph → one Cloudflare Worker + one D1 per stage (migrate, then deploy)"
    : "Preflight store builds (no web app scaffolded)";

  return `<!-- SCAFFOLD_PROFILE_START -->
> **Scaffold profile**
> - Platforms: ${platforms.join(", ") || "none selected"}
> - Integrations: ${integrations.join(", ") || "core only"}
> - SaaS layers: ${saasLayers.join(", ") || "none selected"}
> - Default deploy path: ${deployPath}
> - Claude SaaS bootstrap pack: ${options.saasBootstrap ? "enabled" : "not scaffolded"}
> - Operator lane: ${options.operatorLane ? "CLI + MCP wrappers over the same HTTP API" : "not scaffolded"}
> - Product API: Forge (\`forge/\` hosted by \`apps/forge\`, \`docs/INTEGRATE.md\`)
>
> **Recommended first commands**
${preferredDevCommands}
<!-- SCAFFOLD_PROFILE_END -->`;
}
