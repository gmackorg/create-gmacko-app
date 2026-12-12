import { Schema } from "effect";

import { boundedString, stringBetween } from "../primitives";

/** What the feedback is about; becomes a line in the filed issue. */
export const FeedbackKind = Schema.Literals([
  "bug",
  "friction",
  "feature-request",
  "docs",
  "other",
]);
export type FeedbackKind = typeof FeedbackKind.Type;

/** How much it gets in the caller's way; sets the issue's priority. */
export const FeedbackSeverity = Schema.Literals(["low", "medium", "high"]);
export type FeedbackSeverity = typeof FeedbackSeverity.Type;

/**
 * One piece of feedback, usually from an agent working through the app's
 * MCP server (`provide_feedback`). `title` and `body` become the issue's
 * title and description; the rest is context for whoever triages it.
 */
export class SubmitFeedback extends Schema.Class<SubmitFeedback>(
  "SubmitFeedback",
)({
  kind: FeedbackKind,
  title: stringBetween(1, 200),
  /** What happened, what was expected, and how to reproduce it. Markdown. */
  body: stringBetween(1, 10_000),
  severity: Schema.optional(FeedbackSeverity),
  /** The tool, endpoint or screen the feedback is about, e.g. `create_post`. */
  subject: Schema.optional(boundedString(128)),
  /** Who is reporting, e.g. `claude-code` or `codex`; free text. */
  reporter: Schema.optional(boundedString(128)),
}) {}

/** The issue the feedback was filed as. */
export class FeedbackSubmitted extends Schema.Class<FeedbackSubmitted>(
  "FeedbackSubmitted",
)({
  /** The tracker's identifier, e.g. `CREA-24`. */
  identifier: Schema.String,
  url: Schema.String,
}) {}

/**
 * Why feedback could not be filed:
 * - `not-configured`: this deployment has no Kanbanger project
 *   (`KANBANGER_API_KEY` / `KANBANGER_PROJECT_ID` unset);
 * - `upstream`: Kanbanger refused or did not answer. The detail goes to
 *   the log, never to the caller.
 */
export const FeedbackUnavailableReason = Schema.Literals([
  "not-configured",
  "upstream",
]);
export type FeedbackUnavailableReason = typeof FeedbackUnavailableReason.Type;

export class FeedbackUnavailable extends Schema.TaggedError<FeedbackUnavailable>()(
  "FeedbackUnavailable",
  { reason: FeedbackUnavailableReason },
  { httpApiStatus: 503 },
) {
  override get message(): string {
    return this.reason === "not-configured"
      ? "Feedback is not configured for this app"
      : "The feedback tracker is unavailable; try again later";
  }
}
