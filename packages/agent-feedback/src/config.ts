import type { FeedbackConfig } from "./file";
import { DEFAULT_KANBANGER_ENDPOINT } from "./kanbanger";

/** The environment bindings feedback reads. */
export interface FeedbackEnv {
  readonly KANBANGER_API_KEY?: string | undefined;
  readonly KANBANGER_PROJECT_ID?: string | undefined;
  readonly KANBANGER_GRAPHQL_ENDPOINT?: string | undefined;
}

export interface ReadFeedbackConfigOptions {
  /**
   * Allow an `http:` endpoint (local development against a stub). Off by
   * default: the API key must not travel in clear text.
   */
  readonly allowInsecureEndpoint?: boolean | undefined;
}

/**
 * The feedback config from the environment, or `undefined` when the key or
 * the project is unset (feedback is off; the server should still start and
 * answer the tool with "not configured"). Throws on a non-https endpoint
 * unless `allowInsecureEndpoint` is set.
 */
export const readFeedbackConfig = (
  env: FeedbackEnv,
  options: ReadFeedbackConfigOptions = {},
): FeedbackConfig | undefined => {
  const apiKey = env.KANBANGER_API_KEY?.trim();
  const projectId = env.KANBANGER_PROJECT_ID?.trim();
  const endpoint =
    env.KANBANGER_GRAPHQL_ENDPOINT?.trim() || DEFAULT_KANBANGER_ENDPOINT;
  if (!endpoint.startsWith("https://") && !options.allowInsecureEndpoint) {
    throw new Error("KANBANGER_GRAPHQL_ENDPOINT must be https");
  }
  if (!apiKey || !projectId) return undefined;
  return { apiKey, projectId, endpoint };
};
