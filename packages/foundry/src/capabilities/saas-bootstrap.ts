import type { CapabilityDefinition } from "../capability.js";

/**
 * The Claude SaaS bootstrap pack. Lives inside the AI pack's directories, so
 * it is only kept with it. `bootstrap-playbook` and `claude-bootstrap-block`
 * write the feature-aware playbook and the CLAUDE.md section.
 */
export const saasBootstrap: CapabilityDefinition = {
  id: "saas-bootstrap",
  version: 1,
  description:
    "Post-setup SaaS bootstrap playbook, its Claude skills and the CLAUDE.md section.",
  when: {
    allOf: [
      { path: "saas.bootstrap", equals: true },
      { path: "aiPack", equals: true },
    ],
  },
  requires: [{ target: "ai-pack" }],
  files: [
    ".claude/skills/bootstrap-expo-app",
    ".claude/skills/bootstrap-saas",
    ".claude/skills/launch-landing-page",
    ".claude/skills/setup-stripe-billing",
    ".claude/skills/test-mobile-with-maestro",
    "docs/ai/BOOTSTRAP_PLAYBOOK.md",
  ],
  transforms: ["bootstrap-playbook", "claude-bootstrap-block"],
  transformInputs: ["CLAUDE.md", "docs/ai/BOOTSTRAP_PLAYBOOK.md"],
};
