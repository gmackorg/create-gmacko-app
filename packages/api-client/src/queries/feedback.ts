import { SubmitFeedback } from "@gmacko/domain";
import { mutationOptions } from "@tanstack/react-query";

import type { ApiClient } from "../client";
import { invalidates } from "./invalidation";
import { queryKeys } from "./keys";

/** Feedback has no reads: it is filed in the app's tracker, not stored here. */
export const feedbackQueries = (_api: ApiClient) => ({});

export const feedbackMutations = (api: ApiClient) => ({
  submit: () =>
    mutationOptions({
      mutationKey: [...queryKeys.feedback.all, "submit"],
      mutationFn: (input: ConstructorParameters<typeof SubmitFeedback>[0]) =>
        api.run((c) =>
          c.feedback.submit({ payload: new SubmitFeedback(input) }),
        ),
      meta: invalidates("feedback.submit"),
    }),
});
