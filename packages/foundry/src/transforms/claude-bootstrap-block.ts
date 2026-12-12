import type { TransformDefinition } from "../transform.js";

export const CLAUDE_PATH = "CLAUDE.md";
const HEADING = "## Post-Setup SaaS Bootstrap";

/** The section appended to CLAUDE.md (scaffold.ts `customizeClaudeInstructions`). */
export const CLAUDE_BOOTSTRAP_SECTION = `${HEADING}

After \`pnpm bootstrap:local\`:

1. Run \`/office-hours\` to pressure-test the problem, customer, and wedge.
2. If your user-level gstack install includes \`/autoplan\`, run it next to turn the product direction into an execution track.
3. Run \`/design-consultation\` once the problem and audience are clear so \`DESIGN.md\` becomes the visual source of truth.
4. Then use the local skills in \`.claude/skills/bootstrap-saas\`, \`.claude/skills/launch-landing-page\`, \`.claude/skills/setup-stripe-billing\`, \`.claude/skills/bootstrap-expo-app\`, and \`.claude/skills/test-mobile-with-maestro\`.
`;

export function appendClaudeBootstrap(content: string): string {
  if (content.includes(HEADING)) return content;
  return `${content.trimEnd()}\n\n${CLAUDE_BOOTSTRAP_SECTION}`;
}

export function removeClaudeBootstrap(content: string): string {
  const at = content.indexOf(`\n\n${CLAUDE_BOOTSTRAP_SECTION}`);
  if (at === -1) return content;
  return `${content.slice(0, at)}\n`;
}

/**
 * CLAUDE.md belongs to the AI pack; this appends (or, on remove, takes back)
 * the bootstrap section. An append, not a region: the template's CLAUDE.md
 * does not carry the section.
 */
export const claudeBootstrapBlock: TransformDefinition = {
  name: "claude-bootstrap-block",
  phase: "content",
  run(ctx) {
    if (!ctx.app.exists(CLAUDE_PATH)) return;
    const content = ctx.app.readText(CLAUDE_PATH);
    const wanted = ctx.spec.aiPack && ctx.spec.saas.bootstrap;
    const next = wanted
      ? appendClaudeBootstrap(content)
      : removeClaudeBootstrap(content);
    if (next !== content) ctx.app.writeText(CLAUDE_PATH, next);
  },
};
