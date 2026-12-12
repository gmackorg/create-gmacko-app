/**
 * A minimal client for Kanbanger's Linear-compatible GraphQL API
 * (`/graphql`). Linear wire format: the credential goes in `Authorization`
 * as is (an API key, or `Bearer <token>` for an OAuth access token),
 * variables travel as JSON, and a GraphQL `errors` array is a failure even
 * on a 200.
 *
 * The credential is a secret: it is sent only to `endpoint` and never
 * appears in an error message.
 */

export const DEFAULT_KANBANGER_ENDPOINT = "https://tasks.gmac.io/graphql";

/** `fetch`, narrowed to what this module calls. */
export type KanbangerFetch = (
  input: string,
  init: RequestInit,
) => Promise<Response>;

export interface KanbangerClientOptions {
  /** A Kanbanger API key (`lc_…` / `lin_api_…`) or `Bearer <oauth token>`. */
  readonly authorization: string;
  readonly endpoint?: string | undefined;
  /** Defaults to `globalThis.fetch`; tests pass a stub. */
  readonly fetch?: KanbangerFetch | undefined;
  /** Per request; defaults to 10 seconds. */
  readonly timeoutMs?: number | undefined;
}

/** Why a call failed. Safe to log: it never carries the credential. */
export class KanbangerError extends Error {
  override readonly name = "KanbangerError";
  constructor(
    readonly operation: string,
    readonly detail: string,
  ) {
    super(`Kanbanger ${operation} failed: ${detail}`);
  }
}

/** A GraphQL variable value: JSON. */
export type GraphQLValue =
  | string
  | number
  | boolean
  | null
  | ReadonlyArray<GraphQLValue>
  | { readonly [key: string]: GraphQLValue };

export type GraphQLVariables = { readonly [key: string]: GraphQLValue };

export interface KanbangerClient {
  readonly endpoint: string;
  request<T>(
    operation: string,
    query: string,
    variables?: GraphQLVariables,
  ): Promise<T>;
}

export const createKanbangerClient = (
  options: KanbangerClientOptions,
): KanbangerClient => {
  const endpoint = options.endpoint ?? DEFAULT_KANBANGER_ENDPOINT;
  const timeoutMs = options.timeoutMs ?? 10_000;
  const doFetch: KanbangerFetch =
    options.fetch ?? ((input, init) => globalThis.fetch(input, init));
  return {
    endpoint,
    async request<T>(
      operation: string,
      query: string,
      variables: GraphQLVariables = {},
    ): Promise<T> {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      let response: Response;
      try {
        response = await doFetch(endpoint, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: options.authorization,
          },
          body: JSON.stringify({ query, variables }),
          signal: controller.signal,
        });
      } catch (cause) {
        throw new KanbangerError(
          operation,
          controller.signal.aborted
            ? "timed out"
            : cause instanceof Error
              ? cause.message
              : "request failed",
        );
      } finally {
        clearTimeout(timer);
      }
      if (!response.ok) {
        throw new KanbangerError(operation, `HTTP ${response.status}`);
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(await response.text());
      } catch {
        throw new KanbangerError(operation, "unreadable response body");
      }
      // SAFETY: only read through optional fields; `errors` is checked with
      // Array.isArray and `data` for null before use.
      const body = parsed as {
        data?: unknown;
        errors?: ReadonlyArray<{ message?: unknown }>;
      };
      if (Array.isArray(body.errors) && body.errors.length > 0) {
        throw new KanbangerError(
          operation,
          body.errors
            .map((error) => String(error.message ?? "unknown error"))
            .join("; "),
        );
      }
      if (body.data === undefined || body.data === null) {
        throw new KanbangerError(operation, "response has no data");
      }
      // SAFETY: the caller's type describes the query it sent; GraphQL
      // returns exactly the selected fields, and errors were handled above.
      return body.data as T;
    },
  };
};
