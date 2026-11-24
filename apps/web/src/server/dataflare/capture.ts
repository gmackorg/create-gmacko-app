/**
 * `DataflareCapture`: sends the Worker's own analytics events (the
 * `ServerEvents` of the catalog in `@gmacko/analytics/events`) to Dataflare.
 * Adapted from the `capture` helper `dataflare client-init` generates.
 *
 * Where an event goes, decided once when the service is built:
 *
 * - `binding`: the Worker has a `DATAFLARE` service binding to the Dataflare
 *   Worker; the event is POSTed through it (`<host>/e`). Preferred: no
 *   public hop, and Cloudflare request metadata survives.
 * - `direct`: no binding, but `DATAFLARE_HOST` and `DATAFLARE_PROJECT` are
 *   set; the event is POSTed to `${DATAFLARE_HOST}/e`.
 * - `disabled`: no project, or neither a binding nor a host. Every capture
 *   is a no-op.
 *
 * Ids are deterministic (`signup:<userId>`, `stripe:<event.id>`), chosen by
 * the caller from the fact the event records, so a retried hook or a
 * redelivered webhook resends the same id and Dataflare keeps one.
 *
 * Capture is best effort and never fails: a send that cannot happen (the
 * binding vanished, the fetch rejected, a non-2xx) logs exactly one
 * `dataflare.capture_failed` warning with `{ event, reason, status }` — never
 * the props, the ids or anything about the person — and is not retried.
 * Callers schedule it through `Background` so it never delays a response.
 *
 * runtime.ts builds the layer from the bindings; nothing here touches
 * `cloudflare:workers`.
 */
import { Context, Effect, Layer } from "effect";

import type { ServerEvent } from "~/lib/analytics";

/** A service binding's `fetch`, or anything with the same shape. */
export interface DataflareBinding {
  readonly fetch: (request: Request) => Promise<Response>;
}

export interface DataflareCaptureConfig {
  /** `DATAFLARE_PROJECT`: the project id. Unset → disabled. */
  readonly project: string | undefined;
  /** `DATAFLARE_HOST`: the collector origin, e.g. https://observe.gmac.io. */
  readonly host: string | undefined;
  /** Reads the `DATAFLARE` service binding; `undefined` when it is absent. */
  readonly binding?: (() => DataflareBinding | undefined) | undefined;
  /** The direct path's fetch (injected by tests). */
  readonly fetch?: ((request: Request) => Promise<Response>) | undefined;
  readonly now?: (() => number) | undefined;
}

export type DataflareMode = "binding" | "direct" | "disabled";

export type CaptureFailureReason =
  | "binding_missing"
  | "fetch_failed"
  | "http_error";

export interface DataflareCaptureShape {
  readonly mode: DataflareMode;
  /** Sends one event. Never fails; a failure is one warning log. */
  readonly capture: (event: ServerEvent) => Effect.Effect<void>;
}

/** The URL a service-binding request is addressed to when no host is set. */
const BINDING_ORIGIN = "https://dataflare.internal";
const LIB = "worker/gmacko";

const trimmed = (value: string | undefined): string | undefined => {
  const out = value?.trim().replace(/\/+$/, "");
  return out ? out : undefined;
};

export const dataflareMode = (
  config: DataflareCaptureConfig,
): DataflareMode => {
  if (!trimmed(config.project)) return "disabled";
  if (config.binding?.()) return "binding";
  return trimmed(config.host) ? "direct" : "disabled";
};

/** The `/e` body for one event, as the Dataflare ingest API takes it. */
export const capturePayload = (
  project: string,
  event: ServerEvent,
  ts: number,
) => ({
  project,
  lib: LIB,
  // No sent_at: a resend must keep the original timestamp.
  events: [
    {
      id: event.id,
      event: event.event,
      ts,
      distinct_id: event.distinctId,
      user_id: event.userId ?? null,
      props: event.props,
    },
  ],
});

class CaptureFailed {
  readonly _tag = "CaptureFailed";
  constructor(
    readonly reason: CaptureFailureReason,
    readonly status: number | null = null,
  ) {}
}

export const makeDataflareCapture = (
  config: DataflareCaptureConfig,
): DataflareCaptureShape => {
  const mode = dataflareMode(config);
  const project = trimmed(config.project) ?? "";
  const host = trimmed(config.host);
  const now = config.now ?? (() => Date.now());
  const directFetch =
    config.fetch ?? ((request: Request) => globalThis.fetch(request));

  const send = (request: Request): Effect.Effect<Response, CaptureFailed> => {
    if (mode === "binding") {
      const binding = config.binding?.();
      if (!binding) return Effect.fail(new CaptureFailed("binding_missing"));
      return Effect.tryPromise({
        try: () => binding.fetch(request),
        catch: () => new CaptureFailed("fetch_failed"),
      });
    }
    return Effect.tryPromise({
      try: () => directFetch(request),
      catch: () => new CaptureFailed("fetch_failed"),
    });
  };

  const capture = (event: ServerEvent): Effect.Effect<void> => {
    if (mode === "disabled") return Effect.void;
    const origin = host ?? BINDING_ORIGIN;
    return Effect.suspend(() =>
      send(
        new Request(`${origin}/e`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(capturePayload(project, event, now())),
        }),
      ),
    ).pipe(
      Effect.flatMap((response) =>
        response.ok
          ? Effect.void
          : Effect.fail(new CaptureFailed("http_error", response.status)),
      ),
      Effect.catch((failure) =>
        Effect.logWarning("dataflare.capture_failed", {
          event: event.event,
          reason: failure.reason,
          status: failure.status,
        }),
      ),
    );
  };

  return { mode, capture };
};

export class DataflareCapture extends Context.Service<
  DataflareCapture,
  DataflareCaptureShape
>()("@gmacko/web/DataflareCapture") {
  static layer = (
    config: DataflareCaptureConfig,
  ): Layer.Layer<DataflareCapture> =>
    Layer.succeed(DataflareCapture)(makeDataflareCapture(config));
}
