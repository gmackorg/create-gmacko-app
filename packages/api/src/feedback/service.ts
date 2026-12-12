/**
 * `Feedback`: files `SubmitFeedback` as an issue in the app's Kanbanger
 * project (`AppConfig.feedback`) through `@gmacko/agent-feedback`: the
 * team's Backlog, the `mcp-feedback` / `agent-feedback` / `agent:bob`
 * labels Bob triages from, and the workspace's Bug / Feature / Improvement
 * label for the kind when it has one.
 *
 * The issue says who sent it (user id, credential kind, workspace) and from
 * which deployment, and marks the body as untrusted: it is text an agent
 * wrote, read later by another agent.
 */
import {
  createFeedbackFiler,
  type FeedbackContext,
  type FeedbackFiler,
  KanbangerError,
} from "@gmacko/agent-feedback";
import type { Credential, WorkspaceId } from "@gmacko/domain";
import {
  FeedbackSubmitted,
  FeedbackUnavailable,
  type SubmitFeedback,
} from "@gmacko/domain/feedback";
import { Context, Effect, Layer } from "effect";

import { AppConfig, type AppConfigShape } from "../config";
import { KanbangerTransport } from "./kanbanger";

/** Who submitted the feedback, as the issue records it. */
export interface FeedbackSender {
  readonly userId: string;
  readonly credential: Credential;
  readonly workspaceId: WorkspaceId | null;
}

export interface FeedbackShape {
  readonly submit: (
    input: SubmitFeedback,
    sender: FeedbackSender,
  ) => Effect.Effect<FeedbackSubmitted, FeedbackUnavailable>;
}

export const feedbackContext = (
  sender: FeedbackSender,
  app: Pick<AppConfigShape, "appUrl" | "stage" | "version">,
): FeedbackContext => ({
  userId: sender.userId,
  credential: sender.credential,
  workspaceId: sender.workspaceId ?? undefined,
  app: `${app.appUrl} (${app.stage}, ${app.version})`,
});

export class Feedback extends Context.Service<Feedback, FeedbackShape>()(
  "@gmacko/api/Feedback",
) {
  static layer: Layer.Layer<Feedback, never, AppConfig> = Layer.effect(
    Feedback,
  )(
    Effect.gen(function* () {
      const app = yield* AppConfig;
      const fetch = yield* KanbangerTransport;
      // One filer per isolate: it caches the resolved team/state/labels and
      // drops them after a failed call.
      let filer: FeedbackFiler | undefined;

      return Feedback.of({
        submit: (input, sender) => {
          const config = app.feedback;
          if (config === undefined) {
            return Effect.fail(
              new FeedbackUnavailable({ reason: "not-configured" }),
            );
          }
          filer ??= createFeedbackFiler(config, {
            fetch,
            warn: (message, detail) => {
              Effect.runFork(Effect.logWarning(message, { detail }));
            },
          });
          const active = filer;
          return Effect.tryPromise({
            try: () =>
              active.file(
                {
                  kind: input.kind,
                  title: input.title,
                  body: input.body,
                  severity: input.severity,
                  subject: input.subject,
                  reporter: input.reporter,
                },
                feedbackContext(sender, app),
              ),
            catch: (cause) =>
              cause instanceof KanbangerError
                ? cause
                : new KanbangerError(
                    "file feedback",
                    cause instanceof Error ? cause.message : "failed",
                  ),
          }).pipe(
            Effect.map((issue) => new FeedbackSubmitted(issue)),
            Effect.catch((error: KanbangerError) =>
              Effect.logError("feedback could not be filed", {
                operation: error.operation,
                detail: error.detail,
              }).pipe(
                Effect.andThen(
                  Effect.fail(new FeedbackUnavailable({ reason: "upstream" })),
                ),
              ),
            ),
          );
        },
      });
    }),
  );
}
