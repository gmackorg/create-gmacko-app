import {
  createPreflightPushClient,
  type PreflightPushClient,
  type PreflightPushClientOptions,
} from "./preflight-push-client";

/**
 * Server-side push through Preflight (replaces exp.host / expo-server-sdk).
 * Import from `@gmacko/notifications/server` in a backend (Worker or Node);
 * it never imports Expo or React Native.
 *
 *   const push = createPreflightPushSender(env);
 *   if (push) await push.send({ to: { userRef: user.id }, notification: { title, body } });
 *
 * Recipients are this app's registered devices only (by userRef, deviceIds or
 * registered tokens). Retry results with `retryable: true`; `deactivate: true`
 * tokens were already revoked by Preflight.
 */

export interface PreflightPushServerEnv {
  /** Defaults to https://preflight.forgegraf.com */
  PREFLIGHT_URL?: string;
  PREFLIGHT_APP_ID?: string;
  /** The secret `pfps_` push:send key. Never ship it to a client. */
  PREFLIGHT_PUSH_SEND_KEY?: string;
}

export const DEFAULT_PREFLIGHT_URL = "https://preflight.forgegraf.com";

/** A send-capable client, or null when the backend has no send key. */
export function createPreflightPushSender(
  env: PreflightPushServerEnv,
  fetchImpl?: typeof fetch,
): PreflightPushClient | null {
  const appId = env.PREFLIGHT_APP_ID?.trim();
  const key = env.PREFLIGHT_PUSH_SEND_KEY?.trim();
  if (!appId || !key) return null;
  const options: PreflightPushClientOptions = {
    baseUrl: env.PREFLIGHT_URL?.trim() || DEFAULT_PREFLIGHT_URL,
    appId,
    key,
  };
  if (fetchImpl) options.fetch = fetchImpl;
  return createPreflightPushClient(options);
}

export {
  createPreflightPushClient,
  type PreflightPushClient,
  PreflightPushError,
  type PushSendRequest,
  type PushSendResponse,
  type PushSendResult,
} from "./preflight-push-client";
