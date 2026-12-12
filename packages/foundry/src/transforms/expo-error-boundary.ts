import type { TransformDefinition } from "../transform.js";
import { MOBILE_APP_DIR } from "./shared.js";

export const EXPO_ERROR_BOUNDARY_PATH = `${MOBILE_APP_DIR}/src/components/error-boundary.tsx`;

/**
 * The error boundary without `@gmacko/monitoring/native`: the import and the
 * guarded Sentry and Preflight reports go (the `monitoring.native.import` and
 * `monitoring.native.report` marker regions; removing them again is a no-op)
 * and the report button only calls `onReport`. Ported from scaffold.ts
 * `pruneExpoErrorBoundary`; throws when the template no longer matches.
 */
export function stripExpoErrorBoundary(source: string): string {
  let content = source;
  content = content.replace(
    /import \{[^}]*\} from "@gmacko\/monitoring\/native";\n/,
    "",
  );
  content = content.replace(
    /\n *\/\/ Report to Sentry if enabled\n *if \(integrations\.sentry\) \{\n *captureExceptionNative\(error\);\n *\}\n/,
    "\n",
  );
  content = content.replace(
    /\n *\/\/ Dual-report to Preflight[^\n]*\n *if \(integrations\.preflight\) \{\n *capturePreflightException\(error, \{ isFatal: false \}\);\n *\}\n/,
    "\n",
  );
  content = content.replace(
    /const handleReport = \(\) => \{\n *if \(onReport\) \{\n *onReport\(\);\n *\} else if \(integrations\.sentry && error\) \{\n[^}]*\}\n *\};/,
    "const handleReport = () => {\n    onReport?.();\n  };",
  );
  if (
    content.includes("captureExceptionNative") ||
    content.includes("capturePreflightException")
  ) {
    throw new Error(
      `expo-error-boundary: ${EXPO_ERROR_BOUNDARY_PATH} no longer matches the template; update the transform`,
    );
  }
  return content;
}

/**
 * Converges the boundary on the spec: stripped while monitoring is pruned,
 * the template's (restored on add or upgrade) while it is kept.
 */
export const expoErrorBoundary: TransformDefinition = {
  name: "expo-error-boundary",
  phase: "content",
  run(ctx) {
    if (
      !ctx.holds("platform.mobile") ||
      !ctx.app.exists(EXPO_ERROR_BOUNDARY_PATH)
    ) {
      return;
    }
    if (ctx.holds("monitoring.native")) {
      if (ctx.mode === "add" || ctx.mode === "upgrade") {
        ctx.app.writeText(
          EXPO_ERROR_BOUNDARY_PATH,
          ctx.render(ctx.template.readText(EXPO_ERROR_BOUNDARY_PATH)),
        );
      }
      return;
    }
    const source = ctx.app.readText(EXPO_ERROR_BOUNDARY_PATH);
    const stripped = stripExpoErrorBoundary(source);
    if (stripped !== source) {
      ctx.app.writeText(EXPO_ERROR_BOUNDARY_PATH, stripped);
    }
  },
};
