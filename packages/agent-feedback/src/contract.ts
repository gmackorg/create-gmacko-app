/**
 * The `provide_feedback` contract: what an agent sends, as plain types, a
 * JSON Schema for MCP tool lists, and a validator. It has no dependencies,
 * so any MCP server can use it whatever it is built with. The template's
 * Effect contract (`@gmacko/domain/feedback`) matches it field for field.
 */

export const FEEDBACK_KINDS = [
  "bug",
  "friction",
  "feature-request",
  "docs",
  "other",
] as const;
export type FeedbackKind = (typeof FEEDBACK_KINDS)[number];

export const FEEDBACK_SEVERITIES = ["low", "medium", "high"] as const;
export type FeedbackSeverity = (typeof FEEDBACK_SEVERITIES)[number];

/** Limits, in characters. */
export const FEEDBACK_LIMITS = {
  title: 200,
  body: 10_000,
  subject: 128,
  reporter: 128,
} as const;

/** One piece of feedback, usually from an agent calling `provide_feedback`. */
export interface FeedbackInput {
  readonly kind: FeedbackKind;
  /** Becomes the issue title. */
  readonly title: string;
  /** What happened, what was expected, how to reproduce it. Markdown. */
  readonly body: string;
  readonly severity?: FeedbackSeverity | undefined;
  /** The tool, endpoint or screen it is about, e.g. `create_post`. */
  readonly subject?: string | undefined;
  /** Who is reporting, e.g. `claude-code`; free text. */
  readonly reporter?: string | undefined;
}

/** The issue the feedback was filed as. */
export interface FeedbackIssue {
  /** The tracker's identifier, e.g. `CREA-24`. */
  readonly identifier: string;
  readonly url: string;
}

/** JSON Schema (draft 2020-12) of `FeedbackInput`, for an MCP tool list. */
export const feedbackInputSchema = {
  type: "object",
  properties: {
    kind: {
      type: "string",
      enum: [...FEEDBACK_KINDS],
      description: "What the feedback is about.",
    },
    title: {
      type: "string",
      minLength: 1,
      maxLength: FEEDBACK_LIMITS.title,
      description: "One-line summary; becomes the issue title.",
    },
    body: {
      type: "string",
      minLength: 1,
      maxLength: FEEDBACK_LIMITS.body,
      description:
        "What happened, what you expected, and how to reproduce it. Markdown.",
    },
    severity: {
      type: "string",
      enum: [...FEEDBACK_SEVERITIES],
      description: "How much it gets in your way.",
    },
    subject: {
      type: "string",
      maxLength: FEEDBACK_LIMITS.subject,
      description: "The tool, endpoint or screen it is about.",
    },
    reporter: {
      type: "string",
      maxLength: FEEDBACK_LIMITS.reporter,
      description: "Who is reporting, e.g. claude-code or codex.",
    },
  },
  required: ["kind", "title", "body"],
  additionalProperties: false,
} as const;

export type ParseFeedbackResult =
  | { readonly ok: true; readonly value: FeedbackInput }
  | { readonly ok: false; readonly issues: ReadonlyArray<string> };

const isOneOf = <T extends string>(
  values: ReadonlyArray<T>,
  // oxlint-disable-next-line anti-slop/no-unknown-parameters -- part of parseFeedback, the boundary that turns raw tool arguments into FeedbackInput.
  value: unknown,
): value is T =>
  // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary parser: proving the raw argument is a string is the check.
  typeof value === "string" &&
  // SAFETY: `value` is a string here; `includes` only compares it.
  values.includes(value as T);

/**
 * Validate arguments against the contract: the boundary between a tool
 * call's raw `arguments` and `FeedbackInput`. Strings are trimmed; unknown
 * keys are rejected, as the JSON Schema says.
 */
// oxlint-disable-next-line anti-slop/no-unknown-parameters -- this is the parser at the I/O boundary; it must accept whatever the MCP client sent.
export const parseFeedback = (value: unknown): ParseFeedbackResult => {
  const issues: Array<string> = [];
  // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary parser: establishing that the arguments are an object is the check.
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return { ok: false, issues: ["expected an object"] };
  }
  // SAFETY: a non-null, non-array object; every field is checked below.
  // oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type -- raw tool arguments before validation.
  const record = value as Readonly<Record<string, unknown>>;
  const allowed = new Set(Object.keys(feedbackInputSchema.properties));
  for (const key of Object.keys(record)) {
    if (!allowed.has(key)) issues.push(`unknown field "${key}"`);
  }

  let kind: FeedbackKind | undefined;
  if (isOneOf(FEEDBACK_KINDS, record.kind)) {
    kind = record.kind;
  } else {
    issues.push(`kind must be one of ${FEEDBACK_KINDS.join(", ")}`);
  }
  const text = (
    name: keyof typeof FEEDBACK_LIMITS,
    required: boolean,
  ): string | undefined => {
    const raw = record[name];
    if (raw === undefined || raw === null) {
      if (required) issues.push(`${name} is required`);
      return undefined;
    }
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary parser: the field must be a string.
    if (typeof raw !== "string") {
      issues.push(`${name} must be a string`);
      return undefined;
    }
    const trimmed = raw.trim();
    if (required && trimmed.length === 0) issues.push(`${name} is empty`);
    if (trimmed.length > FEEDBACK_LIMITS[name]) {
      issues.push(`${name} is longer than ${FEEDBACK_LIMITS[name]} characters`);
    }
    return trimmed.length === 0 ? undefined : trimmed;
  };
  const title = text("title", true);
  const body = text("body", true);
  const subject = text("subject", false);
  const reporter = text("reporter", false);
  let severity: FeedbackSeverity | undefined;
  if (record.severity !== undefined && record.severity !== null) {
    if (isOneOf(FEEDBACK_SEVERITIES, record.severity)) {
      severity = record.severity;
    } else {
      issues.push(`severity must be one of ${FEEDBACK_SEVERITIES.join(", ")}`);
    }
  }

  if (
    issues.length > 0 ||
    kind === undefined ||
    title === undefined ||
    body === undefined
  ) {
    return { ok: false, issues };
  }
  return {
    ok: true,
    value: { kind, title, body, severity, subject, reporter },
  };
};
