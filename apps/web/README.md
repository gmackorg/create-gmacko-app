# @gmacko/web

TanStack Start app served as a Cloudflare Worker (`src/server/worker.ts`),
with the Effect HTTP API mounted under `/api/*` (`@gmacko/api`, built in
`src/server/runtime.ts`) and better-auth under `/api/auth/*`.

## Scripts

- `pnpm dev` - Vite dev server with the ssr environment running in workerd
  (`predev` links `.env`, see below); `pnpm dev:portless` is the same under
  portless at `https://gmacko.localhost` (what the root `pnpm dev` runs) and
  links `.env` itself before starting Vite. `pnpm dev:check` runs that
  preparation alone and fails if no `apps/web/.env` came out of it.
- `pnpm build` / `pnpm preview` - production build and local preview.
- `pnpm deploy:<preview|staging|production>` - `CLOUDFLARE_ENV=<env> vite
  build && wrangler deploy`; `:dry-run` variants compile without uploading.
  Run through the root `pnpm deploy:<stage>` so the stage's D1 migrations
  go first (docs/DEPLOYMENT.md).
- `pnpm e2e` - the Playwright suite (see "Browser tests").
- `pnpm cf-typegen` - regenerate `worker-configuration.d.ts` from `wrangler.jsonc`.

## How pages get their data

Every read and write goes through the contract client: `src/lib/api.ts`
builds `queries` and `mutations` from `@gmacko/api-client/queries` over a
client that is in-process on the server (the SSR loader calls the API
handler directly, forwarding only the page request's `cookie` and
`cf-connecting-ip`, and sharing one `RequestContext` per render) and `fetch`
in the browser. Route loaders `prefetchQuery`/`ensureQueryData` what the page
needs; components `useSuspenseQuery` the same options; mutations invalidate
through the meta the query layer attaches (`makeQueryClient`). Query keys are
never spelled in this app.

Forms validate client-side with the domain's Standard Schema views
(`CreatePostForm`, `WaitlistSubmitForm`, `MagicLinkRequestForm`,
`UpdatePreferencesForm`, `CreateApiKeyForm`, `CreateInviteForm`), so a 400 from
the server's decoder is rare. Typed errors become words in
`src/lib/errors.ts` (`Unauthorized` → "Sign in to continue.", `Forbidden{scope}`
→ "This API key lacks permission...", `Conflict{reason}` → the reason's
sentence, `RateLimited` → the retry-after).

Query data crosses SSR through TanStack's serializer, which refuses class
instances; `dehydrate.serializeData` flattens the contract's `Schema.Class`
results to plain objects first (`src/lib/plain.ts`).

### Server functions

`createServerFn` is used for actions that must set a cookie or redirect, and
nothing else (plan principle 09). The only file is `src/server/actions.ts`:
`signOut`. Data never goes through a server function; `grep createServerFn
src` should list that file alone.

## Environment: `apps/web/.env` is a link to the repo-root `.env`

Wrangler and the Cloudflare Vite plugin load `.env` / `.env.local` from the
directory of `wrangler.jsonc` and nowhere else; `process.env` is not copied
into the Worker unless `CLOUDFLARE_INCLUDE_PROCESS_ENV=true` (the bridge the
`dev` script used to set). Measured on this repo:

- `dotenv -e ../../.env -- vite dev` without the bridge: the Worker sees
  `DB` and `STAGE` only.
- `apps/web/.env -> ../../.env` (symlink) and plain `vite dev`: wrangler logs
  `Using secrets defined in .env` and every root variable is a binding.

So `predev` (`scripts/link-env.mjs`) creates that symlink (a copy where
symlinks are unavailable), and under portless `scripts/dev-portless.mjs`
runs the same `linkEnv` (pnpm runs no `pre` hook for `dev:portless`) and
writes `PORTLESS_URL` to `apps/web/.env.local` (loaded after `.env`) so the
Worker knows its public origin; `pnpm dev:check` asserts the link is in
place. emulate keeps writing the repo-root `.env`; nothing
under `src/` reads `process.env`. `src/env.ts` holds only the browser-visible
`VITE_*` values (validated with `@t3-oss/env-core`); the server reads its
bindings once in `src/server/config.ts`. (A `.dev.vars` file must never be
created: its presence disables `.env` loading.)

Note for `vite preview`: the plugin bakes the `.env` it saw at build time into
`dist/server/.dev.vars`; a preview does not re-read `.env`.

## Auth, telemetry and Sentry configuration

`src/server/config.ts` (`AppConfig.fromBindings`, `webFromBindings`) is the
only reader of these bindings. In `staging` and `production` it requires
`AUTH_SECRET`, one complete OAuth provider (GitHub, Google or Apple
id+secret, or all three Nathan settings)
and, when the Stripe feature is on, `STRIPE_SECRET_KEY` +
`STRIPE_WEBHOOK_SECRET`; a missing one stops the Worker at load with the
full list and the `pnpm secrets:push --stage <stage>` fix. Development and
PR previews boot without them.

| Binding | Purpose |
| --- | --- |
| `APP_URL` / `PORTLESS_URL` | Public origin (cookies, OAuth callbacks, trusted origins). Defaults to `http://localhost:3001`. |
| `AUTH_SECRET` | better-auth secret. |
| `AUTH_GITHUB_ID` / `AUTH_GITHUB_SECRET`, `AUTH_GOOGLE_ID` / `AUTH_GOOGLE_SECRET`, `AUTH_APPLE_*` | OAuth clients (GitHub/Google are generic OAuth providers, Apple is built in). |
| `AUTH_GITHUB_URL`, `AUTH_GITHUB_API_URL`, `AUTH_GOOGLE_URL`, `AUTH_GOOGLE_TOKEN_URL`, `AUTH_APPLE_URL` | Point the providers at `npx @gmacko/emulate` locally. |
| `NATHAN_ISSUER`, `NATHAN_CLIENT_ID`, `NATHAN_CLIENT_SECRET` | Optional Nathan upstream OIDC sign-in ([below](#signing-in-with-nathan-optional)). All three or none: a partial set, or a non-https issuer, stops the Worker at load. |
| `BYPASS_MAGIC_LINK=true` | Print magic links to the server log instead of emailing them. **Development only**: `AppConfig.fromBindings` throws at load when it is set on any other `STAGE`. |
| `OTEL_EXPORTER_OTLP_ENDPOINT` (+ `OTEL_EXPORTER_OTLP_HEADERS`) | OTLP/HTTP export of traces, logs and metrics (`@gmacko/telemetry`'s `Observability.layer`, wired in `src/server/runtime.ts`); flushed on `waitUntil` after every request. Unset → off; JSON console logging stays on either way. |
| `SENTRY_DSN` | Enables the Worker Sentry wrapper (`@gmacko/monitoring/web/server`'s `withSentry`, composed in `src/server/worker.ts` via `make-worker.ts`). Unset → no-op. |
| `STRIPE_SECRET_KEY` | Stripe API key; required in staging/production when the Stripe feature is on. |
| `STRIPE_WEBHOOK_SECRET` | Signing secret for `POST /api/webhooks/stripe`; unset → the route answers 503. |
| `KANBANGER_API_KEY`, `KANBANGER_PROJECT_ID`, optional `KANBANGER_GRAPHQL_ENDPOINT` | Where `POST /api/feedback` (the `provide_feedback` MCP tool) files issues: the app's Kanbanger project, Backlog, labels `agent-feedback` + `agent:bob`. Both or neither; unset → 503 `not-configured`. The endpoint defaults to `https://tasks.gmac.io/graphql` and must be https outside development. See [`docs/FEEDBACK.md`](../../docs/FEEDBACK.md). |
| `VITE_DATAFLARE_HOST`, `VITE_DATAFLARE_PROJECT`, `VITE_DATAFLARE`, `VITE_DATAFLARE_PERSISTENCE` | Dataflare analytics and feature flags (`~/lib/analytics`, started in `src/client.tsx`): the bundled `dataflare-web` SDK, no replay, autocapture on. Host or project unset, or `VITE_DATAFLARE=off` (kill switch) → the SDK never starts. The host is the collector origin or `/_glass` (with the binding below). `VITE_DATAFLARE_PERSISTENCE` is `cookieless` by default; flags (`useFeatureFlag`, `isFeatureEnabled`) need a device id, so apps that use them set `localStorage` or call `setAnalyticsConsent(true)` after consent. |
| `DATAFLARE_HOST`, `DATAFLARE_PROJECT`, optional `DATAFLARE` service binding | Server events (`user_signed_up` from the better-auth hook, `subscription_activated` from the Stripe webhook) through `DataflareCapture` (`src/server/dataflare/capture.ts`), sent on `Background`. The binding is not in wrangler.jsonc by default (see `.env.example` for the top-level + per-env snippet); with it, `/_glass/*` is proxied (`src/server/dataflare/proxy.ts`). No project → nothing is sent. |
| `VITE_SENTRY_DSN` | Browser Sentry (`@gmacko/monitoring/web`'s `initSentryWeb` in `src/client.tsx`; the Workers SDK never enters the browser bundle, `src/__tests__/client-bundle.test.ts` checks); off when unset. |

Build-time only: `SENTRY_AUTH_TOKEN` (+ `SENTRY_ORG`, `SENTRY_PROJECT`) turns
on the Sentry Vite plugin, which uploads hidden source maps for the
`__APP_VERSION__` release and deletes them from `dist/`.

## Signing in with Nathan (optional)

[Nathan](https://nathan-stg.gmac.io) is the gmacko identity provider. With it
configured, "nathan" becomes one more generic OAuth provider next to GitHub
and Google. This app keeps its own better-auth instance: sessions, `expo()`,
`bearer()`, device pairing, `oAuthProxy` and the MCP OAuth server work as
before. Nathan only answers "who is this?".

1. **Register a client in Nathan** (Identity Studio → Apps) for each stage,
   confidential, with PKCE, scopes `openid email profile`, and exactly these
   redirect URIs:

   | Where | Redirect URI to register |
   | --- | --- |
   | Each deployed stage | `<APP_URL>/api/auth/callback/nathan`, e.g. `https://app.example.com/api/auth/callback/nathan` |
   | Local, portless | `https://gmacko.localhost/api/auth/callback/nathan` |
   | Local, plain | `http://localhost:3001/api/auth/callback/nathan` |

   The path is `/api/auth/callback/nathan`. Since better-auth 1.7, generic
   providers use the social-provider callback, not `/oauth2/callback/<id>`.
   PR previews need no URI of their own: `oAuthProxy` sends Nathan the
   stage's `APP_URL` callback and relays the session back to the preview.
   The **Expo app** needs no URI either. It opens the same web sign-in in
   the browser, and the server's `expo()` plugin returns to the app through
   its deep link (`expo://`, which is a trusted origin) after the callback.
   Never register a custom-scheme URI in Nathan.
2. **Set the three values** for the stage in ForgeGraph and push them with
   `pnpm secrets:push --stage <stage>`; locally, put them in the repo-root
   `.env`:

   ```sh
   NATHAN_ISSUER=https://nathan-stg.gmac.io/api/auth   # production: https://id.gmac.io/api/auth
   NATHAN_CLIENT_ID=<client id from Nathan>
   NATHAN_CLIENT_SECRET=<client secret from Nathan>
   ```

   The issuer is the value Nathan advertises, without the
   `/.well-known/openid-configuration` suffix. Endpoints and signing keys
   come from discovery, and ID tokens are verified against the discovery
   JWKS with a nonce.
3. **Sign in**: `signInWithNathan(authClient, { callbackURL: "/" })` from
   `@gmacko/auth/client`, or `authClient.signIn.social({ provider: "nathan" })`.
   There is no `signIn.oauth2`. The same call works from the Expo
   `authClient`. To try it in the iOS Simulator, run `pnpm dev`, start the
   Expo app against it, and add a "Sign in with Nathan" button that calls
   `signInWithNathan(authClient, { callbackURL: "/" })`. The browser sheet
   goes to Nathan and returns to the app signed in.

**Account linking.** A Nathan account is keyed on `<issuer>#<sub>`, never on
its email:

- The first Nathan sign-in creates a user, or links to an existing local
  user with the same email. Linking happens only when Nathan asserts
  `email_verified: true` (the boolean) and the local email is verified too.
- Later sign-ins resolve by issuer and `sub`. If the email changes at
  Nathan, the user keeps the same account, and the local email is not
  rewritten.
- A different Nathan subject that claims an email already linked to another
  subject from the same issuer is refused (`error=nathan_account_conflict`).
- To refuse email linking entirely, pass `nathan: { ...,
  linkExistingUsers: false }` to `makeAuth`. Colliding emails then fail with
  `error=nathan_linking_disabled`.

These rules live in `packages/auth/src/nathan.ts`. better-auth's own rule
would link a trusted provider on an unverified email, so the module tightens
it. `packages/auth/src/__tests__/nathan.test.ts` runs every case against a
local Nathan stub.

## Security headers

`src/server/headers.ts` is a TanStack Start request middleware (registered in
`src/start.ts`) that sets `X-Frame-Options: DENY`, `Referrer-Policy:
strict-origin-when-cross-origin`, `X-Content-Type-Options: nosniff`, a
`Permissions-Policy`, HSTS on every stage but development, and on HTML a
Content-Security-Policy with a per-request nonce. The nonce reaches the router
as request context (`getGlobalStartContext().nonce` → `ssr.nonce` in
`src/router.tsx`); Start stamps it on every inline script it streams and
publishes it as `<meta property="csp-nonce">` for the client, and the theme
detector script in `ThemeProvider` takes the same nonce. `script-src` is
`'self' 'nonce-…'`; `style-src` allows inline styles (React `style=`, sonner).

## Stripe webhook

`POST /api/webhooks/stripe` (`src/routes/api.webhooks.stripe.ts` →
`src/server/stripe-webhook.ts`) verifies the delivery with
`@gmacko/payments`' `constructWebhookEvent` (`constructEventAsync` over
SubtleCrypto, fetch HTTP client) and acknowledges it; a bad signature is a
400, a missing secret a 503. Billing side effects arrive with the billing
layer.

## Browser tests

`pnpm e2e` (root: `pnpm e2e:web`) runs Playwright against `vite dev` on port
3111 (`E2E_PORT`) with the Worker's bindings passed through the process
environment (`e2e/helpers/env.ts`; `CLOUDFLARE_INCLUDE_PROCESS_ENV=true` is
set for that server only) and its own local D1 under `.wrangler/e2e`
(`E2E_STATE_DIR` → the Vite plugin's `persistState`, `--persist-to` for the
helpers). `e2e/global-setup.ts` migrates and seeds that database and starts an
emulated GitHub (`@gmacko/emulate`, port 4310) for the OAuth journey;
`e2e/helpers/db.ts` resets rows per spec and reads magic-link tokens back from
the `verification` table, so sign-in runs through the real magic-link flow
with `BYPASS_MAGIC_LINK=true`.

In development only, an `x-test-delay: <ms>` request header holds an API
response (capped at 10s) so a spec can leave a page while a mutation is in
flight.

## Running against emulate without portless

Without portless this app runs on plain `http://localhost:3001` (`pnpm -F
@gmacko/web dev`). The emulated OAuth providers accept that origin: `emulate.config.yaml` lists
`http://localhost:3001/api/auth/callback/{github,google}` next to the
`https://gmacko.localhost` redirect URIs.

1. `npx @gmacko/emulate` (no `--portless`). With the default base port 4000
   the services come up on `http://localhost:4001` (GitHub) and
   `http://localhost:4002` (Google); `emulate` prints the actual ports at
   start-up, and `--port` / `EMULATE_PORT` shifts them.
2. In the repo-root `.env` (linked into `apps/web/.env` by `predev`):

   ```sh
   STAGE=development
   APP_URL=http://localhost:3001
   # leave PORTLESS_URL unset
   AUTH_SECRET=<any 32+ chars>
   AUTH_GITHUB_ID=dev-github-client
   AUTH_GITHUB_SECRET=dev-github-secret
   AUTH_GITHUB_URL=http://localhost:4001
   AUTH_GITHUB_API_URL=http://localhost:4001
   AUTH_GOOGLE_ID=dev-google-client
   AUTH_GOOGLE_SECRET=dev-google-secret
   AUTH_GOOGLE_URL=http://localhost:4002
   AUTH_GOOGLE_TOKEN_URL=http://localhost:4002/oauth2/token
   BYPASS_MAGIC_LINK=true
   ```

   The client ids/secrets are the seeds in `emulate.config.yaml`. The GitHub
   emulator serves both `github.com` and `api.github.com` paths from one
   origin, hence the same value for `AUTH_GITHUB_URL` and
   `AUTH_GITHUB_API_URL`; `AUTH_GOOGLE_TOKEN_URL` replaces
   `https://oauth2.googleapis.com/token` (the emulator serves it at
   `/oauth2/token`), and the authorization endpoint
   `/o/oauth2/v2/auth` hangs off `AUTH_GOOGLE_URL`.
3. `pnpm -F @gmacko/db migrate:local && pnpm -F @gmacko/db seed:local`, then
   `pnpm -F @gmacko/web dev` and sign in at `http://localhost:3001`. The first
   signed-in user completes the bootstrap screen and becomes the admin.
