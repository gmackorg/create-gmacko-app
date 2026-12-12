# @gmacko/api-client

## 0.3.0

### Minor Changes

- 3703fd2: Agents can now report problems to an app's maintainers. Each generated app has a `provide_feedback` tool on its remote `/mcp` endpoint, on the stdio `gmacko-mcp` server and in `gmacko-ops`, backed by `POST /api/feedback`. The tool needs the new `feedback:write` scope, which can be granted over OAuth and is pre-ticked on the consent page and the API-key form. Each call files an issue in the app's Kanbanger project. The issue lands in the team's Backlog with the labels `agent-feedback` and `agent:bob`, and Bob triages it from there. The issue records who sent it and from which workspace and deployment.
  
  Feedback is configured with `KANBANGER_API_KEY` and `KANBANGER_PROJECT_ID`, plus an optional `KANBANGER_GRAPHQL_ENDPOINT`. Without both of the first two, the endpoint answers 503 `not-configured`. The scaffolder takes `--kanbanger-project <uuid>` or asks for the project, records it as `kanbanger.project` in `app.spec.json`, and prints the `forge secret set` commands. `docs/FEEDBACK.md` describes the non-interactive setup path for agents.

## 0.2.0

### Minor Changes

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
- d2f977a: Breaking: API-key permissions are a `resource:action` scope catalog instead of `read` / `write` / `delete` / `admin`.
  
  - `packages/domain/src/scopes.ts` is the one vocabulary: `posts:write`, `posts:delete`, `workspace:read`, `workspace:invite`, `workspace:join`, `billing:read`, `preferences:read`, `preferences:write`, `profile:read`, `api_keys:read`, `api_keys:manage`, `platform:admin`. Each scope says whether an OAuth client may ever be granted it; `workspace:join`, `api_keys:manage` and `platform:admin` are key-only.
  - The contract middleware `SessionOrKey(scope)` is now `RequireScope(scope)`, and every bearer endpoint names exactly one catalog scope (`scopes.test.ts` fails on an endpoint without one or a scope no endpoint uses). A scope implies no other; a session holds them all. `docs/API_AUTH.md` lists the catalog.
  - Migration `api_key_scopes` rewrites stored keys so each keeps its effective access: `read` becomes every `:read` scope, `write` `posts:write` + `preferences:write` + `workspace:invite` + `workspace:join`, `delete` `posts:delete`, and `admin` (which implied everything) every scope. Values outside the catalog grant nothing.
  - The key form (web and Expo) picks scopes with the new `@gmacko/ui/scope-picker`, the read scopes preselected. `create_api_key --permissions` takes catalog scopes, and each operator tool's description names its scope.
  - better-auth is 1.7.14. Migration `auth_1_7_14_drop_issuer` drops the `account.issuer` column 1.7.0–1.7.2 added (index first, no table rebuild).
