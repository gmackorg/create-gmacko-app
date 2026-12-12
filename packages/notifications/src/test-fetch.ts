/** A recorded request made through {@link recordingFetch}. */
export interface RecordedRequest {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string;
}

/**
 * A `fetch` that answers every request with `status` and `responseBody` and
 * records what was sent. Test-only.
 */
export function recordingFetch(status: number, responseBody: string) {
  const requests: RecordedRequest[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    requests.push({
      url: String(input),
      method: init?.method ?? "GET",
      headers: Object.fromEntries(new Headers(init?.headers).entries()),
      body: String(init?.body ?? ""),
    });
    return new Response(responseBody, { status });
  };
  return { requests, fetch: fetchImpl };
}
