/**
 * A local stand-in for Nathan's OIDC issuer, the way emulate stands in for
 * GitHub and Google: discovery, JWKS, token and userinfo endpoints on an
 * ephemeral port, with ID tokens signed RS256 by a key generated per run.
 *
 * A test decides who signs in by registering an authorization code with
 * `issueCode` (the claims, plus the nonce and PKCE challenge it read off the
 * authorization URL better-auth produced); the token endpoint then checks
 * the client credentials, the redirect URI and the PKCE verifier exactly as
 * a real issuer would before answering.
 */
import {
  createHash,
  generateKeyPairSync,
  type KeyObject,
  sign,
} from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

export interface NathanClaims {
  readonly sub: string;
  readonly email: string;
  /** Sent verbatim, so a test can send a string or omit it. */
  readonly email_verified?: boolean | string | undefined;
  readonly name?: string;
  /** Overrides the ID token's `iss` (defaults to the stub's issuer). */
  readonly iss?: string;
  /** Answer the token request without an `id_token` (not a claim). */
  readonly omitIdToken?: boolean;
}

interface PendingCode {
  readonly claims: NathanClaims;
  readonly nonce: string | null;
  readonly codeChallenge: string | null;
  readonly redirectUri: string | null;
}

export interface TokenRequest {
  readonly form: URLSearchParams;
  readonly authorization: string | undefined;
}

export interface NathanStub {
  readonly issuer: string;
  readonly clientId: string;
  readonly clientSecret: string;
  readonly tokenRequests: Array<TokenRequest>;
  /** Signs an ID token directly, as a client holding one would post it. */
  readonly mintIdToken: (claims: NathanClaims, nonce?: string) => string;
  /** Registers a one-time code for the authorization URL better-auth built. */
  readonly issueCode: (
    authorizationUrl: string,
    claims: NathanClaims,
  ) => string;
  readonly close: () => Promise<void>;
}

const base64url = (value: Buffer | string): string =>
  Buffer.from(value).toString("base64url");

/** What the stub serves: JSON all the way down. */
type Json =
  | string
  | number
  | boolean
  | null
  | undefined
  | ReadonlyArray<Json>
  | { readonly [key: string]: Json };

interface IdTokenPayload extends Omit<NathanClaims, "iss" | "omitIdToken"> {
  readonly iss: string;
  readonly aud: string;
  readonly iat: number;
  readonly exp: number;
  readonly nonce: string | undefined;
}

const signJwt = (
  key: KeyObject,
  kid: string,
  payload: IdTokenPayload,
): string => {
  const header = base64url(JSON.stringify({ alg: "RS256", typ: "JWT", kid }));
  const body = base64url(JSON.stringify(payload));
  const signature = sign("RSA-SHA256", Buffer.from(`${header}.${body}`), key);
  return `${header}.${body}.${base64url(signature)}`;
};

export const startNathanStub = async (options?: {
  readonly clientId?: string;
  readonly clientSecret?: string;
  /**
   * The `issuer` the discovery document advertises (and ID tokens carry by
   * default) instead of the stub's own URL: a Nathan that names some other
   * issuer than the one the app was configured with.
   */
  readonly advertisedIssuer?: string;
}): Promise<NathanStub> => {
  const clientId = options?.clientId ?? "nathan-test-client";
  const clientSecret = options?.clientSecret ?? "nathan-test-secret";
  const { privateKey, publicKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
  });
  const kid = "nathan-stub-key";
  const { n, e } = publicKey.export({ format: "jwk" });
  const jwk = { kty: "RSA", n, e, kid, alg: "RS256", use: "sig" };
  const codes = new Map<string, PendingCode>();
  const accessTokens = new Map<string, NathanClaims>();
  const tokenRequests: Array<TokenRequest> = [];
  let issuer = "";
  const advertised = () => options?.advertisedIssuer ?? issuer;
  const mintIdToken = (claims: NathanClaims, nonce?: string): string => {
    const now = Math.floor(Date.now() / 1000);
    const { iss, omitIdToken: _omit, ...rest } = claims;
    return signJwt(privateKey, kid, {
      ...rest,
      iss: iss ?? advertised(),
      aud: clientId,
      iat: now,
      exp: now + 300,
      // `undefined` is dropped by JSON.stringify.
      nonce,
    });
  };

  const server: Server = createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk: Buffer) => {
      raw += chunk.toString();
    });
    req.on("end", () => {
      const path = new URL(req.url ?? "/", "http://stub").pathname;
      const json = (status: number, value: Json) => {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify(value));
      };
      if (path === "/api/auth/.well-known/openid-configuration") {
        return json(200, {
          issuer: advertised(),
          authorization_endpoint: `${issuer}/oauth2/authorize`,
          token_endpoint: `${issuer}/oauth2/token`,
          userinfo_endpoint: `${issuer}/oauth2/userinfo`,
          jwks_uri: `${issuer}/jwks`,
          response_types_supported: ["code"],
          subject_types_supported: ["public"],
          id_token_signing_alg_values_supported: ["RS256"],
          code_challenge_methods_supported: ["S256"],
          scopes_supported: ["openid", "email", "profile"],
        });
      }
      if (path === "/api/auth/jwks") return json(200, { keys: [jwk] });
      if (path === "/api/auth/oauth2/token" && req.method === "POST") {
        const form = new URLSearchParams(raw);
        tokenRequests.push({ form, authorization: req.headers.authorization });
        const basic = req.headers.authorization?.startsWith("Basic ")
          ? Buffer.from(req.headers.authorization.slice(6), "base64")
              .toString()
              .split(":")
              .map(decodeURIComponent)
          : null;
        const [id, secret] = basic ?? [
          form.get("client_id"),
          form.get("client_secret"),
        ];
        if (id !== clientId || secret !== clientSecret) {
          return json(401, { error: "invalid_client" });
        }
        const code = form.get("code") ?? "";
        const pending = codes.get(code);
        codes.delete(code);
        if (!pending) return json(400, { error: "invalid_grant" });
        if (form.get("redirect_uri") !== pending.redirectUri) {
          return json(400, {
            error: "invalid_grant",
            error_description: "redirect_uri",
          });
        }
        const verifier = form.get("code_verifier");
        const challenge = verifier
          ? createHash("sha256").update(verifier).digest("base64url")
          : null;
        if (!pending.codeChallenge || challenge !== pending.codeChallenge) {
          return json(400, {
            error: "invalid_grant",
            error_description: "pkce",
          });
        }
        const accessToken = `at-${crypto.randomUUID()}`;
        accessTokens.set(accessToken, pending.claims);
        const idToken = pending.claims.omitIdToken
          ? undefined
          : mintIdToken(pending.claims, pending.nonce ?? undefined);
        return json(200, {
          access_token: accessToken,
          token_type: "Bearer",
          expires_in: 300,
          scope: "openid email profile",
          id_token: idToken,
        });
      }
      if (path === "/api/auth/oauth2/userinfo") {
        const bearer = req.headers.authorization?.replace(/^Bearer /, "");
        const claims = bearer ? accessTokens.get(bearer) : undefined;
        if (!claims) return json(401, { error: "invalid_token" });
        const { iss: _iss, omitIdToken: _omit, ...userinfo } = claims;
        return json(200, userinfo);
      }
      return json(404, { error: "not_found" });
    });
  });

  await new Promise<void>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve()),
  );
  // SAFETY: `listen` above resolved on a TCP host/port, so `address()` is an
  // `AddressInfo` (it is `null` only before listening, a string only for a pipe).
  const { port } = server.address() as AddressInfo;
  issuer = `http://127.0.0.1:${port}/api/auth`;

  return {
    issuer,
    clientId,
    clientSecret,
    tokenRequests,
    mintIdToken,
    issueCode: (authorizationUrl, claims) => {
      const url = new URL(authorizationUrl);
      const code = `code-${crypto.randomUUID()}`;
      codes.set(code, {
        claims,
        nonce: url.searchParams.get("nonce"),
        codeChallenge: url.searchParams.get("code_challenge"),
        redirectUri: url.searchParams.get("redirect_uri"),
      });
      return code;
    },
    close: () =>
      new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      ),
  };
};
