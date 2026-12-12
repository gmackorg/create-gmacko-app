import { AppApi } from "@gmacko/domain";
import { Effect, Layer } from "effect";
import { HttpApiBuilder } from "effect/http-api";

import { requestContext, withUser } from "../boundary";
import { Feedback } from "./service";

export const FeedbackHandlers = HttpApiBuilder.group(
  AppApi,
  "feedback",
  (handlers) =>
    Effect.map(Feedback, (feedback) =>
      handlers.handle("submit", ({ payload }) =>
        withUser((user) =>
          Effect.gen(function* () {
            const context = yield* requestContext;
            // For an OAuth token this is the workspace pinned at consent.
            const workspace = yield* context.workspace(user.id);
            return yield* feedback.submit(payload, {
              userId: user.id,
              credential: user.credential,
              workspaceId: workspace?.workspaceId ?? null,
            });
          }),
        ),
      ),
    ),
).pipe(Layer.provide(Feedback.layer));
