# create-gmacko-app

## 0.4.2

### Patch Changes

- 6fa6a52: Generated web apps now return HTTP 405 for the optional standalone MCP GET stream. This stops SDK clients from reconnecting to an empty event stream while keeping authenticated tool calls available.

## 0.4.1

### Patch Changes

- b6f73a2: New package `@gmacko/agent-feedback`: the `provide_feedback` MCP tool for any MCP server, not only apps built from this template. It holds the tool definition and argument validation, files the issue in the app's Kanbanger project, and has the launch-time setup helpers `resolveTeam`, `ensureProject` and `ensureLabels`. It has no dependencies and uses `fetch`. Generated apps now file feedback through it, and every feedback issue also gets the `mcp-feedback` label.

## 0.4.0

### Minor Changes

- 3703fd2: Agents can now report problems to an app's maintainers. Each generated app has a `provide_feedback` tool on its remote `/mcp` endpoint, on the stdio `gmacko-mcp` server and in `gmacko-ops`, backed by `POST /api/feedback`. The tool needs the new `feedback:write` scope, which can be granted over OAuth and is pre-ticked on the consent page and the API-key form. Each call files an issue in the app's Kanbanger project. The issue lands in the team's Backlog with the labels `agent-feedback` and `agent:bob`, and Bob triages it from there. The issue records who sent it and from which workspace and deployment.
  
  Feedback is configured with `KANBANGER_API_KEY` and `KANBANGER_PROJECT_ID`, plus an optional `KANBANGER_GRAPHQL_ENDPOINT`. Without both of the first two, the endpoint answers 503 `not-configured`. The scaffolder takes `--kanbanger-project <uuid>` or asks for the project, records it as `kanbanger.project` in `app.spec.json`, and prints the `forge secret set` commands. `docs/FEEDBACK.md` describes the non-interactive setup path for agents.

## 0.3.1

### Patch Changes

- f319120: Generated apps pin `cross-spawn` to `^7.1.0` through a pnpm override, which patches the critical GHSA-ghv9-86vm-4v8m advisory that reached them through `@modelcontextprotocol/sdk`.

## 0.3.0

### Minor Changes

- 9f0f8f9: `create-gmacko-app` now scaffolds through the foundry engine: the capability registry decides what an app keeps, and every generated app gets an `app.lock.json` recording each selected capability, the hashes of the files and regions it owns, and the template it came from. Scaffold output is otherwise unchanged.
  
  The CLI now clones the template at the git tag `template-v<CLI version>` instead of the default branch, so an app scaffolded by a given CLI version is the template as it was when that version was published (`CREATE_GMACKO_APP_TEMPLATE_REF` still picks another branch or tag). The release that publishes a CLI version pushes that tag. One-time skew: CLI versions published before this change still clone `main` at HEAD, and no `template-v` tag exists for them.
- 3c50b25: Lifecycle commands for apps created with this CLI, available as `create-gmacko-app <command>` and through the new `gmacko` bin:
  
  - `add <capability|feature>` turns an integration or layer on in an existing app. It plans the change, asks for confirmation (or takes `--yes`), refuses a dirty git tree unless `--force` is passed, and updates `app.spec.json` and `app.lock.json`.
  - `doctor` is a read-only check of every capability against `app.lock.json`. It exits 1 on drift or a missing capability, and reports integrations a create without `--prune` left in place as `retained`.
  - `upgrade` moves capabilities to this CLI's template. A capability with local edits is skipped, and the command shows a diff for it.
  - `adopt` infers a spec for an app scaffolded before `app.spec.json` existed and writes an unverified lock.
  - `create --plan [--json]` prints what a create would do and writes nothing.
  
  `add`, `upgrade` and `create --plan` accept `--plan --json` for a canonical, machine-readable plan.
  
  A create without `--prune` now records the integrations it leaves in place in the lock as `retained`, so a later `add` claims their files instead of colliding with them.
- e768ec8: "Connected apps" in Settings, plus docs and scaffolding for the remote MCP endpoint.
  
  - Settings lists the apps connected through OAuth: the client, its pinned workspace, its scopes and when it connected. **Disconnect** deletes the consent and revokes every access and refresh token issued under it, in one batch. This is backed by the session-only `oauth.listConnections` and `oauth.revokeConnection` endpoints (`queries.oauth.listConnections`, `mutations.oauth.revokeConnection`) and the new `@gmacko/ui/connected-app-row`.
  - `docs/MCP.md` covers connecting a client, what a token can do, when it stops working, local testing with the MCP Inspector, and operational notes (rate limits, no CORS). `docs/API_AUTH.md` documents OAuth tokens as an MCP-only credential.
  - The scaffolder keeps `packages/operator-core` whenever the web app is generated, because `/mcp` serves its tools. `--operator-lane` now controls only the operator CLI and the stdio MCP server.
- 463a862: The app is an OAuth 2.1 authorization server for its (coming) remote MCP endpoint, with `@better-auth/oauth-provider`.
  
  - MCP clients register themselves (dynamic client registration; loopback and custom-scheme redirects are inferred as native clients, so Claude Code and Cursor can), then run authorization code + PKCE with `resource=<app>/mcp`. Discovery is at `/.well-known/oauth-authorization-server` (and `/api/auth` path-inserted).
  - After sign-in (`/oauth/sign-in`, any sign-in method) the user picks one workspace (`/oauth/workspace`, backed by the session-only `oauth.workspaces` / `oauth.selectWorkspace` endpoints) and then the scopes (`/oauth/consent`; only OAuth-grantable catalog scopes are offered, the reads pre-ticked). The grant and every token from it are pinned to that workspace.
  - Tokens are opaque (`gmo_` access, `gmr_` refresh) and stored as sha256 hex like API keys. Registration and the browser endpoints count against the `auth` rate limit. The token, revoke and introspect endpoints are keyed by OAuth client and address, so a hosted MCP client's users don't share one bucket.
  - New tables (one migration, `CREATE TABLE` only): the plugin's `oauth_*` tables and `oauth_workspace_selection`.
  - `@gmacko/ui` adds `ScopePicker`, `OAuthWorkspacePicker` and `OAuthConsentCard`. `@gmacko/api-client` adds `queries.oauth.workspaces` and `mutations.oauth.selectWorkspace`.
- f48ca90: The web app serves a remote MCP endpoint at `/mcp` (Streamable HTTP, stateless, JSON responses), protected by its own OAuth provider.
  
  - An unauthenticated request gets a 401 with `WWW-Authenticate: Bearer resource_metadata=".../.well-known/oauth-protected-resource/mcp"`, which is how MCP clients discover the OAuth flow. RFC 9728 metadata is served at that path and at the bare `/.well-known/oauth-protected-resource`.
  - `tools/list` returns only the operator tools the grant's scopes can call. A tool call goes through the app's own HTTP API in-process with the bearer forwarded, so the API middleware checks the scope again and pins the request to the grant's workspace, which replaces the default workspace for that request. A tool outside the grant is an `isError` result naming the missing scope.
  - `RequireScope` accepts `gmo_` OAuth access tokens (`CurrentUser.credential` is `"oauth"`), but only on requests `/mcp` dispatches: the token is not a credential for the REST API on its own. A token stops working when it expires or is revoked, when its client is disabled, when the session that approved it expires, or when the user leaves the pinned workspace.
  - The stdio `gmacko-mcp` server and its `GMACKO_API_KEY` auth are unchanged.
- d2f977a: Breaking: API-key permissions are a `resource:action` scope catalog instead of `read` / `write` / `delete` / `admin`.
  
  - `packages/domain/src/scopes.ts` is the one vocabulary: `posts:write`, `posts:delete`, `workspace:read`, `workspace:invite`, `workspace:join`, `billing:read`, `preferences:read`, `preferences:write`, `profile:read`, `api_keys:read`, `api_keys:manage`, `platform:admin`. Each scope says whether an OAuth client may ever be granted it; `workspace:join`, `api_keys:manage` and `platform:admin` are key-only.
  - The contract middleware `SessionOrKey(scope)` is now `RequireScope(scope)`, and every bearer endpoint names exactly one catalog scope (`scopes.test.ts` fails on an endpoint without one or a scope no endpoint uses). A scope implies no other; a session holds them all. `docs/API_AUTH.md` lists the catalog.
  - Migration `api_key_scopes` rewrites stored keys so each keeps its effective access: `read` becomes every `:read` scope, `write` `posts:write` + `preferences:write` + `workspace:invite` + `workspace:join`, `delete` `posts:delete`, and `admin` (which implied everything) every scope. Values outside the catalog grant nothing.
  - The key form (web and Expo) picks scopes with the new `@gmacko/ui/scope-picker`, the read scopes preselected. `create_api_key --permissions` takes catalog scopes, and each operator tool's description names its scope.
  - better-auth is 1.7.14. Migration `auth_1_7_14_drop_issuer` drops the `account.issuer` column 1.7.0–1.7.2 added (index first, no table rebuild).

### Patch Changes

- 612aa43: The CLI now bundles `@gmacko/foundry`, the desired-state core (AppSpec v1, capability registry validation, `resolve`, `reconcile`) that later releases use to add, upgrade and remove integrations in an existing app. Nothing about scaffolding changes yet except that generated apps no longer carry the scaffolder's own tooling: `packages/create-gmacko-app`, `packages/foundry`, the CLI E2E workflow, the `e2e:cli:full` / `release:cli:dry-run` / `check:release` root scripts and the CLI steps of `release.yml` are removed from the generated workspace. A hidden `--foundry-info` flag prints the CLI, spec and lock versions as JSON.

## 0.2.0

### Minor Changes

- c639e73: Breaking: the web lane is now TanStack Start + Effect on Cloudflare Workers with D1.

  - `--web` scaffolds `apps/web`: one Cloudflare Worker running TanStack Start (React 19, Vite 8) and an Effect 4 `HttpApi` (`packages/domain` is the contract, `packages/api` the services) on Cloudflare D1 through Drizzle's Effect driver (`packages/db`). Local development is `pnpm dev` (`@gmacko/emulate` + the Worker under `portless`) against a local D1; there is no `DATABASE_URL`.
  - Removed: the Next.js app (`apps/nextjs`), tRPC (`packages/legacy-api`), Postgres and drizzle-pg (`packages/legacy-db`), `packages/legacy-auth`, docker-compose/Dockerfile, the `vinext` lane, the `--tanstack-start` / `--vinext` flags, and the Next devtools MCP entry. `PlatformConfig` is `{ web, mobile }`.
  - Renamed: `--trpc-operators` is `--operator-lane`; the generated root script `trpc:ops` is `api:ops`. The operator CLI and MCP server are wrappers over the app's HTTP API (`@gmacko/api-client`) and need an API key holding the `admin` scope; API keys are now scoped (`read`, `write`, `delete`, `admin`).
  - `.forgegraph.yaml` declares the D1 database and the migrate-then-deploy stages (`scripts/deploy-stage.mjs`); the generated next steps cover `pnpm db:generate && pnpm db:migrate:local`, `wrangler d1 create` per stage and `pnpm forge:doctor && pnpm deploy:staging`.
  - Realtime (Redis + BullMQ) is Node-only: it stays off by default and the scaffolder warns when it is enabled, since the web app runs on Workers.

### Patch Changes

- 0029121: Post-cutover hardening of the TanStack + Effect + D1 web lane.

  - **Row models are `Model.Class`.** Every `@gmacko/db` table has one declaration in `packages/domain/src/models`, deriving the database (`select`/`insert`/`update`) and JSON (`json`/`jsonCreate`/`jsonUpdate`) variants from one field list. The contract classes are `Schema.Class`es over the `json` fields, so the OpenAPI document is unchanged while an API key hash, a key's owner id and the Stripe customer/subscription ids are `Model.Sensitive` and structurally cannot reach the wire. A parity suite in `@gmacko/db` fails if a Drizzle column and a model field drift apart in either direction.
  - **Real rate limiting.** Cloudflare Rate Limiting bindings (`ratelimits` in `wrangler.jsonc`) for the `auth`, `contact`, `api-keys` and `operator-api` scopes, and a global counter in a new `rate_limit_window` D1 table for `signup` — sign-up and magic-link send create an account or send mail, where a per-colo count is not enough. better-auth's own `/api/auth/*` routes are gated too; they never reach the contract's middleware. Both counters fail open. A Cron Trigger runs the new `Jobs` service, which prunes closed windows.
  - **Previews keep one shared D1**, with a `reset` job in `.github/workflows/preview.yml` (weekly and on demand) that migrates, empties and re-seeds it. The per-PR database the plan called for would need a Worker per PR, and a fresh Worker has no secrets. `pnpm -F @gmacko/db seed:remote` and `reset:remote` are the manual equivalents; `seed/reset.sql` is generated from the schema, children before parents.
  - **Storage is Cloudflare R2.** `@gmacko/storage` writes to an R2 bucket through the Worker's binding. The bucket is a parameter rather than a module global, so the fault lane passes a CloudFault-proxied binding and injects real R2 failures into the same code path production runs. Uploads are authorized, content-type checked, and size-capped against the bytes actually received rather than a `Content-Length` the client chose; `putLarge` switches to multipart past the single-request ceiling. `packages/storage/README.md` sets out what a managed uploader used to do that is now the app's job, starting with virus scanning, which R2 does not provide.
  - **Postgres → D1 migration recipe** for apps moving off the old template: `scripts/pg-to-d1.mjs` converts a `pg_dump --column-inserts` file (or a live database) using the real D1 schema from the newest drizzle snapshot — uuid to text, timestamps to epoch milliseconds, booleans to 0/1, json to text, identifiers matched by snake_case, tables emitted parents-first. `docs/legacy/postgres-to-d1.md` is the procedure, including what it will not do.
  - **Tooling.** `@effect/language-service` in the base tsconfig's `plugins` (editor-only Effect diagnostics), and `.oxlintrc.json` now mirrors the one app standard oxlint can express (`no-cloudflare-env-outside-runtime`), with the reason each of the other eight cannot.
