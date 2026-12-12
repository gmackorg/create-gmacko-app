/**
 * The `provide_feedback` MCP tool, for any MCP server: its definition for a
 * `tools/list` answer, and a `tools/call` handler that validates the
 * arguments and hands them to the host's `submit`. Who may call it is the
 * host's decision (the template requires the `feedback:write` scope).
 */
import {
  type FeedbackInput,
  type FeedbackIssue,
  feedbackInputSchema,
  parseFeedback,
} from "./contract";

export const FEEDBACK_TOOL_NAME = "provide_feedback";

export const feedbackTool = {
  name: FEEDBACK_TOOL_NAME,
  description:
    "Report a problem with this app or its tools to the app's maintainers: " +
    "a bug, friction, a missing or confusing tool, a docs gap, or a feature " +
    "request. Files an issue in the app's Kanbanger project for triage. Use " +
    "it when something gets in your way, then carry on with your task.",
  inputSchema: feedbackInputSchema,
} as const;

/** What `submit` may report instead of an issue. */
export class FeedbackUnavailableError extends Error {
  override readonly name = "FeedbackUnavailableError";
  constructor(readonly reason: "not-configured" | "upstream") {
    super(
      reason === "not-configured"
        ? "Feedback is not configured for this app"
        : "The feedback tracker is unavailable; try again later",
    );
  }
}

/** An MCP `CallToolResult` with text content. */
export interface FeedbackToolResult {
  // oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type -- MCP SDKs type CallToolResult as an open object; the index signature keeps this assignable to it.
  [key: string]: unknown;
  readonly content: ReadonlyArray<{
    readonly type: "text";
    readonly text: string;
  }>;
  readonly isError?: boolean;
}

const success = (value: string): FeedbackToolResult => ({
  content: [{ type: "text", text: value }],
});

const failure = (value: string): FeedbackToolResult => ({
  content: [{ type: "text", text: value }],
  isError: true,
});

/**
 * Handle a `tools/call` for `provide_feedback`. Invalid arguments and
 * unavailable feedback come back as tool errors (`isError`), not thrown,
 * so the agent sees why. Other errors go to `onError` for the host to log
 * and are reported generically; their detail never reaches the caller.
 */
export const handleFeedbackToolCall = async (
  // oxlint-disable-next-line anti-slop/no-unknown-parameters -- raw MCP `arguments`; parseFeedback is the boundary parser.
  args: unknown,
  submit: (input: FeedbackInput) => Promise<FeedbackIssue>,
  options: {
    // oxlint-disable-next-line anti-slop/no-unknown-parameters -- whatever `submit` threw; the host only logs it.
    readonly onError?: (error: unknown) => void;
  } = {},
): Promise<FeedbackToolResult> => {
  const parsed = parseFeedback(args ?? {});
  if (!parsed.ok) {
    return failure(
      `Invalid arguments for ${FEEDBACK_TOOL_NAME}: ${parsed.issues.join("; ")}`,
    );
  }
  try {
    const issue = await submit(parsed.value);
    return success(
      `Thanks: feedback filed as ${issue.identifier} (${issue.url})`,
    );
  } catch (error) {
    if (error instanceof FeedbackUnavailableError) {
      return failure(error.message);
    }
    options.onError?.(error);
    return failure("The feedback tracker is unavailable; try again later");
  }
};
