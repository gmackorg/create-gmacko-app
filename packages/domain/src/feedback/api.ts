import { HttpApiEndpoint, HttpApiGroup, HttpApiSchema } from "effect/http-api";

import { RateLimit, RateLimitScopeAnnotation } from "../middleware";
import { RequireScope } from "../security";
import {
  FeedbackSubmitted,
  FeedbackUnavailable,
  SubmitFeedback,
} from "./models";

/**
 * Feedback about the app, filed as an issue in its Kanbanger project for
 * triage (Backlog, labelled `mcp-feedback`, `agent-feedback` and `agent:bob`). The MCP tool
 * `provide_feedback` is this endpoint. `RateLimit` is declared after the
 * credential middleware, so it runs outermost and an over-limit caller is
 * refused before any credential is read.
 */
export class FeedbackApi extends HttpApiGroup.make("feedback")
  .add(
    HttpApiEndpoint.post("submit", "/", {
      payload: SubmitFeedback,
      success: FeedbackSubmitted.pipe(HttpApiSchema.status(201)),
      error: FeedbackUnavailable,
    })
      .middleware(RequireScope("feedback:write"))
      .annotate(RateLimitScopeAnnotation, "feedback")
      .middleware(RateLimit),
  )
  .prefix("/feedback") {}
