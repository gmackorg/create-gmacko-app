import type { TransformDefinition } from "../transform.js";
import { buildSaasBootstrapContent } from "./saas-bootstrap-content.js";
import { legacyOptions, named } from "./shared.js";

export const PLAYBOOK_PATH = "docs/ai/BOOTSTRAP_PLAYBOOK.md";

/**
 * docs/ai/BOOTSTRAP_PLAYBOOK.md, rewritten for the selected SaaS layers and
 * platforms (scaffold.ts `customizeBootstrapPlaybook`). The file is owned by
 * saas-bootstrap, so removal is the engine's.
 */
export const bootstrapPlaybook: TransformDefinition = {
  name: "bootstrap-playbook",
  phase: "content",
  run(ctx) {
    if (!ctx.spec.aiPack || !ctx.spec.saas.bootstrap) return;
    if (!ctx.app.exists(PLAYBOOK_PATH)) return;
    ctx.app.writeText(
      PLAYBOOK_PATH,
      named(ctx, buildSaasBootstrapContent(legacyOptions(ctx.spec), false)),
    );
  },
};
