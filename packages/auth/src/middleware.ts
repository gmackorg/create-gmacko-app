/**
 * Live layers for the contract's credential and role middlewares
 * (`@gmacko/domain/security`). The mechanics they honour are recorded in
 * docs/API_AUTH.md "Implementation rules (Phase 3)":
 *
 * 1. `HttpApiBuilder` tries a middleware's security schemes in declaration
 *    order and falls through to the next when one fails; a missing cookie
 *    decodes to `Redacted("")`, not a failure. So every scheme here ignores
 *    the decoded credential and looks at the raw request.
 * 2. Bearer beats cookie: any `Authorization` header (not only
 *    `Bearer gmk_…`) makes the request a bearer request, so a bad key can
 *    never fall through to a valid cookie. In `RequireScope` the `session`
 *    scheme exists so OpenAPI shows the cookie and always refuses; the
 *    `apiKey` scheme, tried last, is the single path for both credentials
 *    (bearer present ⇒ key path, otherwise cookie path). One path means one
 *    `RequestContext`, one session read, and the failure the builder reports
 *    is the cookie's own (`Forbidden(origin)`, not a spurious 401).
 * 3. A bearer on a `Session`-only endpoint is `Forbidden(scope)`.
 * 4. The raw `Cookie` header goes to better-auth, which reads whichever name
 *    it set (`__Secure-` prefixed over https).
 * 5. `AdminOnly` / `WorkspaceRole` read the database through `RequestContext`,
 *    never the cookie cache. The cookie path itself trusts the cache only
 *    as far as `RequestContext.session` does: it is checked against the
 *    `user` row, so a deleted user is 401 on the next request, not after
 *    the cache's maxAge.
 * 6. The credential middleware is declared last in the contract and so runs
 *    outermost; it provides `CurrentUser` (and the `RequestContext`) to the
 *    role middlewares and the handler inside it.
 * 7. A `gmo_` bearer is an OAuth access token (`OAuthTokens`). It is
 *    accepted only on a request the `/mcp` endpoint dispatched, which
 *    carries `OAuthResource` in its per-request context (a caller cannot
 *    set it); the token must be for that resource, hold the endpoint's
 *    scope, and its user still belong to the workspace the grant is pinned
 *    to. That workspace replaces `resolveWorkspace` for the request: the
 *    `RequestContext` provided downstream answers it for `workspace(...)`.
 *
 * A database failure inside a middleware is a defect (500), never a 401/403:
 * an outage must not read as "not signed in".
 */
import { Database, type DatabaseError } from "@gmacko/db";
import {
  AdminOnly,
  CurrentUser,
  type CurrentUserShape,
  Forbidden,
  RequireScope,
  type Scope,
  Session,
  Unauthorized,
  type WorkspaceMemberRole,
  WorkspaceRole,
} from "@gmacko/domain";
import { type Context, Effect, Layer, Option } from "effect";
import { HttpServerRequest, type HttpServerResponse } from "effect/http";
import type { unhandled } from "effect/Types";

import { ApiKeys, type ApiKeysShape } from "./api-keys";
import {
  isOAuthAccessToken,
  OAuthResource,
  OAuthTokens,
  type OAuthTokensShape,
} from "./oauth-tokens";
import { RequestContext, type RequestContextShape } from "./request-context";
import { AuthSecurityConfig } from "./security-config";
import { Auth } from "./service";
import { toCurrentUser } from "./user";

export {
  AuthSecurityConfig,
  type AuthSecurityConfigShape,
} from "./security-config";

type Request = HttpServerRequest.HttpServerRequest;
type Wrapped = Effect.Effect<
  HttpServerResponse.HttpServerResponse,
  unhandled,
  CurrentUser
>;
type Inner = Effect.Effect<HttpServerResponse.HttpServerResponse, unhandled>;

// ---------------------------------------------------------------------------
// Request inspection
// ---------------------------------------------------------------------------

/** Methods a cookie may authenticate without an Origin check (they must not mutate). */
const SAFE_METHODS: ReadonlySet<string> = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * The bearer token when an `Authorization` header is present: `undefined`
 * for none, `""` for a header that is not `Bearer <token>`. Any header at all
 * means "this is not a cookie request", so a non-bearer scheme is refused by
 * the key path rather than silently ignored.
 */
export const bearerOf = (request: Request): string | undefined => {
  const value = request.headers.authorization;
  if (value === undefined) return undefined;
  const match = /^bearer\s+(\S.*)$/i.exec(value.trim());
  return match?.[1]?.trim() ?? "";
};

/**
 * Non-GET requests authenticated by cookie must come from an allowlisted
 * `Origin`, or be a same-origin fetch (`Sec-Fetch-Site: same-origin`, sent
 * by browsers that omit `Origin` on same-origin non-CORS requests). The
 * origin is normalised through `URL` and compared exactly (AGENTS.md:
 * exact-host checks); `Origin: null` fails to parse and is refused.
 */
export const originAllowed = (
  request: Request,
  allowed: ReadonlySet<string>,
): boolean => {
  if (SAFE_METHODS.has(request.method)) return true;
  const origin = request.headers.origin;
  if (origin !== undefined) {
    try {
      return allowed.has(new URL(origin).origin);
    } catch {
      return false;
    }
  }
  return request.headers["sec-fetch-site"] === "same-origin";
};

/**
 * The raw headers as a web `Headers`, the shape better-auth reads.
 * `HttpRouter.toWebHandler` keeps the web `Request` it was handed as `source`,
 * so its own `Headers` is passed straight through; every other source (a
 * platform adapter, a hand-built request in a test) is rebuilt from the
 * header record.
 */
export const toWebHeaders = (request: Request): Headers => {
  const { source } = request;
  if (source instanceof globalThis.Request) return source.headers;
  const headers = new Headers();
  for (const [name, value] of Object.entries(request.headers)) {
    // Every value in the record is a string, including the one under the
    // record's own `~effect/http/Headers` type-id key; skip that key by name.
    if (!name.startsWith("~")) headers.append(name, value);
  }
  return headers;
};

// ---------------------------------------------------------------------------
// Shared pieces
// ---------------------------------------------------------------------------

interface Deps {
  readonly forRequest: (request: Request) => Effect.Effect<RequestContextShape>;
  readonly allowedOrigins: ReadonlySet<string>;
}

/**
 * The services a middleware needs are captured when its layer is built, so
 * the middleware effects themselves need nothing beyond what the router
 * provides per request (that is what their declared type allows).
 */
const makeForRequest: Effect.Effect<
  Deps["forRequest"],
  never,
  Auth | Database
> = Effect.gen(function* () {
  const auth = yield* Auth;
  const database = yield* Database;
  return (request) =>
    RequestContext.forRequest(toWebHeaders(request)).pipe(
      Effect.provideService(Auth, auth),
      Effect.provideService(Database, database),
    );
});

const makeDeps: Effect.Effect<
  Deps,
  never,
  Auth | Database | AuthSecurityConfig
> = Effect.gen(function* () {
  const forRequest = yield* makeForRequest;
  const config = yield* AuthSecurityConfig;
  return { forRequest, allowedOrigins: new Set(config.allowedOrigins) };
});

/**
 * A database failure inside a middleware is a defect. It is not logged
 * here: the router's logger reports every defect once, with the request, so
 * a manual `logError` would print it twice. `what` names the read in the
 * defect for that report.
 *
 * SAFETY: the `catchTag` below handles exactly the `DatabaseError` member of
 * `E | DatabaseError` and dies with it, so the surviving error channel is
 * `Exclude<E, DatabaseError>` by construction. TypeScript cannot compute that
 * subtraction while `E` is an unresolved type parameter, so the result type is
 * restated here; no other error is touched.
 */
const orDie =
  (what: string) =>
  <A, E>(
    self: Effect.Effect<A, E | DatabaseError>,
  ): Effect.Effect<A, Exclude<E, DatabaseError>> =>
    self.pipe(
      Effect.catchTag("DatabaseError", (error) =>
        Effect.die(
          new Error(`${what}: database read failed`, { cause: error }),
        ),
      ),
    ) as Effect.Effect<A, Exclude<E, DatabaseError>>;

const provide = (
  wrapped: Wrapped,
  user: CurrentUserShape,
  context: RequestContextShape,
): Inner =>
  wrapped.pipe(
    Effect.provideService(CurrentUser, user),
    Effect.provideService(RequestContext, context),
  );

/** Cookie session → `CurrentUser(credential: "session")`, with the Origin rule on non-GET. */
const cookiePath = (
  deps: Deps,
  wrapped: Wrapped,
  request: Request,
): Effect.Effect<
  HttpServerResponse.HttpServerResponse,
  unhandled | Unauthorized | Forbidden
> =>
  Effect.gen(function* () {
    const context = yield* deps.forRequest(request);
    const session = yield* context.session;
    if (session === null) return yield* new Unauthorized();
    if (!originAllowed(request, deps.allowedOrigins)) {
      return yield* new Forbidden({ reason: "origin" });
    }
    return yield* provide(
      wrapped,
      toCurrentUser(session.user, "session"),
      context,
    );
  });

/** `gmk_` bearer → `CurrentUser(credential: "key")` when the key holds `scope`. */
const keyPath = (
  deps: Deps,
  keys: ApiKeysShape,
  scope: Scope,
  wrapped: Wrapped,
  request: Request,
  bearer: string,
): Effect.Effect<
  HttpServerResponse.HttpServerResponse,
  unhandled | Unauthorized | Forbidden
> =>
  Effect.gen(function* () {
    const context = yield* deps.forRequest(request);
    const key = yield* keys.authenticate(bearer).pipe(orDie("api key lookup"));
    if (!key.permissions.includes(scope)) {
      return yield* new Forbidden({ reason: "scope" });
    }
    return yield* provide(wrapped, toCurrentUser(key.user, "key"), context);
  });

/**
 * `gmo_` bearer → `CurrentUser(credential: "oauth")`, on a request `/mcp`
 * dispatched (rule 7), when the token holds `scope`. Downstream, the
 * request's workspace is the one the grant is pinned to.
 */
const oauthPath = (
  deps: Deps,
  tokens: OAuthTokensShape,
  scope: Scope,
  wrapped: Wrapped,
  request: Request,
  bearer: string,
): Effect.Effect<
  HttpServerResponse.HttpServerResponse,
  unhandled | Unauthorized | Forbidden
> =>
  Effect.gen(function* () {
    const audience = yield* Effect.serviceOption(OAuthResource);
    if (Option.isNone(audience)) return yield* new Unauthorized();
    const context = yield* deps.forRequest(request);
    const token = yield* tokens
      .authenticate(bearer, audience.value.resource)
      .pipe(orDie("oauth token lookup"));
    if (!token.scopes.includes(scope)) {
      return yield* new Forbidden({ reason: "scope" });
    }
    const pinned: RequestContextShape = {
      ...context,
      workspace: () =>
        Effect.succeed({ workspaceId: token.workspaceId, role: token.role }),
    };
    return yield* provide(wrapped, toCurrentUser(token.user, "oauth"), pinned);
  });

// ---------------------------------------------------------------------------
// Credential middlewares
// ---------------------------------------------------------------------------

export const SessionLive: Layer.Layer<
  Session,
  never,
  Auth | Database | AuthSecurityConfig
> = Layer.effect(Session)(
  Effect.map(makeDeps, (deps) =>
    Session.of({
      session: (wrapped) =>
        Effect.gen(function* () {
          const request = yield* HttpServerRequest.HttpServerRequest;
          // Rule 3: the endpoint takes a session only; a bearer of any kind
          // is the wrong credential, not a missing one.
          if (bearerOf(request) !== undefined) {
            return yield* new Forbidden({ reason: "scope" });
          }
          return yield* cookiePath(deps, wrapped, request);
        }),
    }),
  ),
);

/** The service shape shared by every `RequireScope(scope)` tag. */
type ShapeOf<K> = K extends Context.Key<unknown, infer S> ? S : never;
type RequireScopeShape = ShapeOf<
  ReturnType<typeof RequireScope<"profile:read">>
>;
type WorkspaceRoleShape = ShapeOf<ReturnType<typeof WorkspaceRole<"owner">>>;

const requireScopeLive = <Self>(
  tag: Context.Service<Self, RequireScopeShape>,
  scope: Scope,
): Layer.Layer<
  Self,
  never,
  Auth | Database | AuthSecurityConfig | ApiKeys | OAuthTokens
> =>
  Layer.effect(tag)(
    Effect.gen(function* () {
      const deps = yield* makeDeps;
      const keys = yield* ApiKeys;
      const tokens = yield* OAuthTokens;
      return tag.of({
        // Rule 2: `session` is declared so OpenAPI shows the cookie scheme and
        // always refuses; the builder falls through to `apiKey`, the single
        // path for both credentials. A cookie request therefore builds one
        // `RequestContext`, reads the session once, and the failure the
        // builder reports last is the cookie's own.
        session: () => Effect.fail(new Unauthorized()),
        apiKey: (wrapped) =>
          Effect.gen(function* () {
            const request = yield* HttpServerRequest.HttpServerRequest;
            const bearer = bearerOf(request);
            if (bearer === undefined) {
              return yield* cookiePath(deps, wrapped, request);
            }
            return isOAuthAccessToken(bearer)
              ? yield* oauthPath(deps, tokens, scope, wrapped, request, bearer)
              : yield* keyPath(deps, keys, scope, wrapped, request, bearer);
          }),
      });
    }),
  );

/** Built once per scope, like the tags themselves (see security.ts). */
const requireScopeLayers = {
  "posts:write": requireScopeLive(RequireScope("posts:write"), "posts:write"),
  "posts:delete": requireScopeLive(
    RequireScope("posts:delete"),
    "posts:delete",
  ),
  "workspace:read": requireScopeLive(
    RequireScope("workspace:read"),
    "workspace:read",
  ),
  "workspace:invite": requireScopeLive(
    RequireScope("workspace:invite"),
    "workspace:invite",
  ),
  "workspace:join": requireScopeLive(
    RequireScope("workspace:join"),
    "workspace:join",
  ),
  "billing:read": requireScopeLive(
    RequireScope("billing:read"),
    "billing:read",
  ),
  "preferences:read": requireScopeLive(
    RequireScope("preferences:read"),
    "preferences:read",
  ),
  "preferences:write": requireScopeLive(
    RequireScope("preferences:write"),
    "preferences:write",
  ),
  "profile:read": requireScopeLive(
    RequireScope("profile:read"),
    "profile:read",
  ),
  "api_keys:read": requireScopeLive(
    RequireScope("api_keys:read"),
    "api_keys:read",
  ),
  "api_keys:manage": requireScopeLive(
    RequireScope("api_keys:manage"),
    "api_keys:manage",
  ),
  "feedback:write": requireScopeLive(
    RequireScope("feedback:write"),
    "feedback:write",
  ),
  "platform:admin": requireScopeLive(
    RequireScope("platform:admin"),
    "platform:admin",
  ),
} as const;

/** The live layer for `RequireScope(scope)`. */
export const RequireScopeLive = <S extends Scope>(
  scope: S,
): (typeof requireScopeLayers)[S] => requireScopeLayers[scope];

// ---------------------------------------------------------------------------
// Role middlewares
// ---------------------------------------------------------------------------

export const AdminOnlyLive: Layer.Layer<AdminOnly, never, Auth | Database> =
  Layer.effect(AdminOnly)(
    Effect.map(makeForRequest, (forRequest) =>
      AdminOnly.of((wrapped) =>
        Effect.gen(function* () {
          const user = yield* CurrentUser;
          const request = yield* HttpServerRequest.HttpServerRequest;
          const context = yield* forRequest(request);
          // A key's user row was read from the database moments ago (the key
          // lookup joins it); a session's may be the cookie cache's, so
          // rule 5 reads it again.
          const role =
            user.credential === "key"
              ? user.role
              : yield* context.role(user.id).pipe(orDie("AdminOnly"));
          // A user deleted since the credential was read has a `null` role;
          // by contract that is `Forbidden(role)` like any non-admin, not a
          // 401: the credential itself was valid.
          if (role !== "admin") return yield* new Forbidden({ reason: "role" });
          // The handler sees the role the decision was made on, not the
          // cookie's; a `CurrentUser.role` of "admin" is always fresh here.
          return yield* Effect.provideService(wrapped, CurrentUser, {
            ...user,
            role,
          });
        }),
      ),
    ),
  );

const RANK: Readonly<Record<WorkspaceMemberRole, number>> = {
  owner: 3,
  admin: 2,
  member: 1,
};

/** The same ranks keyed by the raw column value; a `Map` inherits no keys. */
const RANK_BY_STORED_ROLE: ReadonlyMap<string, number> = new Map(
  Object.entries(RANK),
);

/**
 * The rank of a stored role, failing closed: `role` is `text` in the
 * database, so a value the contract does not know (a bad migration, a hand
 * edit) ranks 0, below every `minimum`. `RequestContext` already drops such
 * rows before they reach here; this is the second line. The lookup is a `Map`,
 * not the record: a key such as `"constructor"` resolves on every object.
 */
const rankOf = (role: string | null): number =>
  role === null ? 0 : (RANK_BY_STORED_ROLE.get(role) ?? 0);

/**
 * "The current workspace" is `RequestContext.workspace(userId)`: the initial
 * workspace named in application settings when there is one, otherwise the
 * caller's earliest membership. There is no workspace id in these routes'
 * paths; when one appears, resolve it here explicitly rather than from a
 * header.
 */
const workspaceRoleLive = <Self>(
  tag: Context.Service<Self, WorkspaceRoleShape>,
  minimum: WorkspaceMemberRole,
): Layer.Layer<Self, never, Auth | Database> =>
  Layer.effect(tag)(
    Effect.map(makeForRequest, (forRequest) =>
      tag.of((wrapped) =>
        Effect.gen(function* () {
          const user = yield* CurrentUser;
          const request = yield* HttpServerRequest.HttpServerRequest;
          const context = yield* forRequest(request);
          const scope = yield* context
            .workspace(user.id)
            .pipe(orDie(`WorkspaceRole(${minimum})`));
          if (scope === null || rankOf(scope.role) < RANK[minimum]) {
            return yield* new Forbidden({ reason: "role" });
          }
          return yield* wrapped;
        }),
      ),
    ),
  );

const workspaceRoleLayers = {
  owner: workspaceRoleLive(WorkspaceRole("owner"), "owner"),
  admin: workspaceRoleLive(WorkspaceRole("admin"), "admin"),
  member: workspaceRoleLive(WorkspaceRole("member"), "member"),
} as const;

/** The live layer for `WorkspaceRole(minimum)`. */
export const WorkspaceRoleLive = <R extends WorkspaceMemberRole>(
  minimum: R,
): (typeof workspaceRoleLayers)[R] => workspaceRoleLayers[minimum];

// ---------------------------------------------------------------------------
// Everything
// ---------------------------------------------------------------------------

/**
 * Every middleware the contract declares, plus the `ApiKeys` and
 * `OAuthTokens` services they (and the key-management handlers) use. Needs
 * `Auth`, `Database` and `AuthSecurityConfig` from the app.
 */
export const SecurityLive = Layer.mergeAll(
  SessionLive,
  ...Object.values(requireScopeLayers),
  AdminOnlyLive,
  WorkspaceRoleLive("owner"),
  WorkspaceRoleLive("admin"),
  WorkspaceRoleLive("member"),
).pipe(Layer.provideMerge(Layer.mergeAll(ApiKeys.layer, OAuthTokens.layer)));
