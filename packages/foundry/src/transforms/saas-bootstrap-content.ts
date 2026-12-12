import type { LegacyOptions } from "./shared.js";

/**
 * The feature-aware SaaS bootstrap handoff, shared by the README block
 * (`readme-profile`) and docs/ai/BOOTSTRAP_PLAYBOOK.md
 * (`bootstrap-playbook`). Ported verbatim from scaffold.ts.
 */
export function buildSaasBootstrapContent(
  options: LegacyOptions,
  includeSummaryLink: boolean,
): string {
  const { claudeLines, codexLines, opencodeLines, selectedLayerLines } =
    getBootstrapRecommendations(options);

  const summaryLink = includeSummaryLink
    ? `
- Use [docs/ai/BOOTSTRAP_PLAYBOOK.md](docs/ai/BOOTSTRAP_PLAYBOOK.md) for the full handoff.`
    : "";

  const selectedLayerSection =
    selectedLayerLines.length > 0
      ? `
## Selected SaaS layers

${selectedLayerLines.join("\n")}
`
      : "";

  return `# Post-setup SaaS bootstrap

Run this after \`pnpm bootstrap:local\`.

## Claude-only

${claudeLines.join("\n")}

## Codex

${codexLines.join("\n")}

## OpenCode

${opencodeLines.join("\n")}${selectedLayerSection}${summaryLink}
`;
}

interface BootstrapRecommendations {
  claudeLines: string[];
  codexLines: string[];
  opencodeLines: string[];
  selectedLayerLines: string[];
}

function getBootstrapRecommendations(
  options: LegacyOptions,
): BootstrapRecommendations {
  const claudeLines = [
    "- Claude-only: run `/office-hours` to force clarity on customer, problem, and wedge.",
    "- Claude-only: if your user-level gstack install includes `/autoplan`, run it next.",
    "- Claude-only: run `/design-consultation` once the product direction is clear so `DESIGN.md` becomes the visual source of truth.",
  ];
  const codexLines = [
    "- Start from `AGENTS.md` and `docs/ai/IMPLEMENTATION_PLAN.md`.",
    "- Run `pnpm bootstrap:local`, then `pnpm run doctor` and `pnpm check:fast`.",
  ];
  const opencodeLines = [
    "- Start from `AGENTS.md`, `opencode.json`, and `docs/ai/IMPLEMENTATION_PLAN.md`.",
    "- Run `pnpm bootstrap:local`, then `pnpm run doctor` and `pnpm check:fast`.",
  ];
  const selectedLayerLines: string[] = [];

  const collaborationPaths =
    "`packages/db/src/schema.ts`, `packages/domain/src/settings/api.ts` (the contract) and `packages/api/src/settings/service.ts` (the `Workspaces` service)";
  const billingPaths =
    "`packages/billing`, `packages/domain/src/settings/api.ts` and `packages/api/src/settings/billing.ts`";
  const supportPaths =
    "`apps/web/src/routes` (pricing, faq, changelog, contact, privacy, terms), `packages/domain/src/admin/api.ts` and `packages/api/src/admin/service.ts`";
  const referralPaths = "`packages/api/src/admin/service.ts`";

  if (options.saasCollaboration) {
    selectedLayerLines.push(
      `- Collaboration: use ${collaborationPaths} for workspace membership and invites.`,
    );
    codexLines.push(
      `- Collaboration: inspect ${collaborationPaths} for workspace membership and invites.`,
    );
    opencodeLines.push(
      `- Collaboration: inspect ${collaborationPaths} for workspace membership and invites.`,
    );
  }

  if (options.saasBilling || options.saasMetering) {
    selectedLayerLines.push(
      `- Billing and metering: use ${billingPaths} for plan shape, limits, and usage rollups.`,
    );
    codexLines.push(
      `- Billing and metering: use ${billingPaths} for plans, limits, and usage rollups.`,
    );
    opencodeLines.push(
      `- Billing and metering: use ${billingPaths} for plans, limits, and usage rollups.`,
    );
    claudeLines.push(
      "- Claude-only: run `/setup-stripe-billing` once the workspace, plan, and usage model are clear.",
    );
  }

  if (options.saasSupport || options.saasLaunch) {
    selectedLayerLines.push(
      `- Support and launch: use ${supportPaths} for landing, contact, FAQ, changelog, maintenance mode, signup toggles, and waitlist review.`,
    );
    codexLines.push(
      `- Support and launch: use ${supportPaths} for landing, contact, FAQ, changelog, maintenance mode, signup toggles, and waitlist review.`,
    );
    opencodeLines.push(
      `- Support and launch: use ${supportPaths} for landing, contact, FAQ, changelog, maintenance mode, signup toggles, and waitlist review.`,
    );
    claudeLines.push(
      "- Claude-only: run `/launch-landing-page` once the public shell and support flow are ready to shape.",
    );
  }

  if (options.saasReferrals) {
    selectedLayerLines.push(
      "- Referrals: keep referral capture and invite growth tied to the landing page and admin review tools.",
    );
    codexLines.push(
      `- Referrals: keep referral capture and invite growth tied to the landing page and admin review tools in ${referralPaths}.`,
    );
    opencodeLines.push(
      `- Referrals: keep referral capture and invite growth tied to the landing page and admin review tools in ${referralPaths}.`,
    );
  }

  if (options.saasOperatorApis || options.operatorLane) {
    selectedLayerLines.push(
      "- Operator APIs: use `pnpm api:ops -- --help` and `pnpm mcp:app` for the shared CLI and MCP wrapper lane (an API key holding each tool's scope; `api_keys:manage` for key management).",
    );
    codexLines.push(
      "- Operator APIs: use `packages/operator-core`, `packages/api-cli`, and `packages/mcp-server` for the shared CLI and MCP wrapper lane.",
    );
    opencodeLines.push(
      "- Operator APIs: use `packages/operator-core`, `packages/api-cli`, and `packages/mcp-server` for the shared CLI and MCP wrapper lane.",
    );
  }

  if (options.platforms.mobile) {
    claudeLines.push(
      "- Claude-only: use `/bootstrap-expo-app` and `/test-mobile-with-maestro` for the Expo lane.",
    );
    codexLines.push(
      "- Mobile: use `apps/expo` and the mobile QA checklist to complete the Expo baseline.",
    );
    opencodeLines.push(
      "- Mobile: use `apps/expo` and the mobile QA checklist to complete the Expo baseline.",
    );
  }

  return { claudeLines, codexLines, opencodeLines, selectedLayerLines };
}
