/**
 * The same-origin `/_glass` proxy to Dataflare, adapted from the handler
 * `dataflare client-init` generates. Mounted ahead of the app router
 * (src/server/worker.ts) only when the Worker has a `DATAFLARE` service
 * binding; the browser SDK then uses `VITE_DATAFLARE_HOST="/_glass"`, so
 * capture is first-party and needs no extra CSP origin.
 *
 * Security properties, kept from the template:
 *
 * - Only the public capture surface is forwarded: `GET /_glass/s.js`,
 *   `GET /_glass/replay.js`, `POST /_glass/e`, `POST /_glass/r`,
 *   `POST /_glass/f`. Everything else under `/_glass` (the Dataflare API,
 *   `/mcp`, the dashboard) is a 404 here and never reaches the binding.
 * - The app's credentials never leave: `Cookie` and `Authorization` are
 *   stripped from the forwarded request. Other visitor headers (and the
 *   Cloudflare request metadata) are kept so geolocation and cookieless
 *   visitor ids still work.
 */
import type { DataflareBinding } from "./capture";

export const DATAFLARE_PROXY_PREFIX = "/_glass";

/** The forwarded paths (after the prefix) and the one method each accepts. */
const ROUTES: ReadonlyMap<string, "GET" | "POST"> = new Map([
  ["/s.js", "GET"],
  ["/replay.js", "GET"],
  ["/e", "POST"],
  ["/r", "POST"],
  ["/f", "POST"],
]);

const STRIPPED_HEADERS = ["cookie", "authorization"] as const;

/** Where a forwarded request is addressed when `DATAFLARE_HOST` is unset. */
const BINDING_ORIGIN = "https://dataflare.internal";

/**
 * Answers a `/_glass/*` request through the binding, or `null` for any other
 * path (the caller hands those to the app).
 */
export async function dataflareProxy(
  request: Request,
  binding: DataflareBinding,
  host: string | undefined = undefined,
): Promise<Response | null> {
  const url = new URL(request.url);
  if (
    url.pathname !== DATAFLARE_PROXY_PREFIX &&
    !url.pathname.startsWith(`${DATAFLARE_PROXY_PREFIX}/`)
  ) {
    return null;
  }
  const path = url.pathname.slice(DATAFLARE_PROXY_PREFIX.length);
  const method = ROUTES.get(path);
  if (!method) return new Response("Not found", { status: 404 });
  if (request.method !== method) {
    return new Response("Method not allowed", {
      status: 405,
      headers: { Allow: method },
    });
  }
  const origin = host?.trim().replace(/\/+$/, "") || BINDING_ORIGIN;
  const forwarded = new Request(`${origin}${path}${url.search}`, request);
  for (const header of STRIPPED_HEADERS) forwarded.headers.delete(header);
  return binding.fetch(forwarded);
}

/** `dataflareProxy` bound to one binding, for the Worker entry. */
export const bindDataflareProxy =
  (binding: DataflareBinding, host: string | undefined) =>
  (request: Request): Promise<Response | null> =>
    dataflareProxy(request, binding, host);
