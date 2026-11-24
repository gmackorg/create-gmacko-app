import type { CapabilityDefinition } from "../capability.js";

/**
 * The agent workflow pack (`--no-ai` drops it). `.claude` and `docs/ai` are
 * owned path by path because saas-bootstrap owns its skills and playbook
 * inside them.
 */
export const aiPack: CapabilityDefinition = {
  id: "ai-pack",
  version: 1,
  description:
    "Claude Code, OpenCode and Codex instructions, vendored skills, DESIGN.md and the docs/ai planning artifacts.",
  when: { path: "aiPack", equals: true },
  files: [
    ".claude/hooks",
    ".claude/settings.json",
    ".claude/skills/browse",
    ".claude/skills/create-gmacko-app-workflow",
    ".claude/skills/debug",
    ".claude/skills/design-consultation",
    ".claude/skills/design-review",
    ".claude/skills/document-release",
    ".claude/skills/gstack",
    ".claude/skills/gstack-upgrade",
    ".claude/skills/office-hours",
    ".claude/skills/plan-ceo-review",
    ".claude/skills/plan-design-review",
    ".claude/skills/plan-eng-review",
    ".claude/skills/qa",
    ".claude/skills/qa-only",
    ".claude/skills/retro",
    ".claude/skills/review",
    ".claude/skills/setup-browser-cookies",
    ".claude/skills/ship",
    ".opencode",
    "CLAUDE.md",
    "DESIGN.md",
    "docs/ai/DEVELOPER_EXPERIENCE.md",
    "docs/ai/IMPLEMENTATION_PLAN.md",
    "docs/ai/INITIAL_PROPOSAL.md",
    "docs/ai/SCAFFOLD_SPEC.md",
    "opencode.json",
  ],
};
