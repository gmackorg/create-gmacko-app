/**
 * Minimal Preflight push client, vendored.
 *
 * Source: preflight-app `packages/push-client/src/index.ts`
 * (`@preflight/push-client`, PREFLT-66), which is not published to a registry.
 * Wire shapes mirror Preflight's
 * `apps/nextjs/src/app/api/preflight/v1/_lib/push-contract.ts`; when Preflight
 * changes them, re-copy this file. No dependencies: it needs only `fetch`, so it
 * runs in React Native, Node 18+ and Cloudflare Workers alike.
 *
 * Keys:
 *  - `pfpr_…` (push:register) is public and ships in the mobile app. It can
 *    only register or detach this app's device tokens.
 *  - `pfps_…` (push:send) is a backend secret. It can also send.
 *
 * Routes (all under `/api/preflight/v1/apps/:appId/push`, Bearer key):
 *  - POST   /devices  register or refresh a native APNs/FCM token
 *  - DELETE /devices  detach a token (sign-out)
 *  - POST   /send     send to registered devices (pfps_ only)
 */

export type PushTokenType = "apns" | "fcm" | "expo";
export type PushPlatform = "ios" | "android";

export type PushDataValue =
  | string
  | number
  | boolean
  | null
  | PushDataValue[]
  | { [key: string]: PushDataValue };

export type PushSendRequest = {
  to: {
    userRef?: string;
    userRefs?: string[];
    deviceIds?: string[];
    /** Registered tokens of this app only. */
    tokens?: string[];
  };
  notification: {
    title?: string;
    body?: string;
    data?: Record<string, PushDataValue>;
    badge?: number;
    sound?: string;
    category?: string;
    threadId?: string;
  };
  ios?: {
    pushType?: "alert" | "background" | "voip" | "liveactivity";
    priority?: 10 | 5 | 1;
    collapseId?: string;
    mutableContent?: boolean;
  };
  android?: {
    priority?: "high" | "normal";
    channelId?: string;
    collapseKey?: string;
  };
  ttlSeconds?: number;
  /** Report the matched devices without contacting APNs/FCM. */
  dryRun?: boolean;
};

export type PushSendResult = {
  deviceId?: string;
  tokenType: PushTokenType;
  tokenSuffix: string;
  ok: boolean;
  /** Preflight already revoked this token (dead at the provider). */
  deactivate: boolean;
  /** Only these are worth retrying. */
  retryable: boolean;
  status?: number;
  reason?: string;
  providerMessageId?: string;
};

export type PushSendResponse = {
  matched: number;
  sent?: number;
  failed?: number;
  deactivated?: number;
  dryRun?: boolean;
  results: PushSendResult[];
};

export type RegisterDeviceRequest = {
  token: string;
  tokenType: PushTokenType;
  platform: PushPlatform;
  /** iOS bundle id (required for apns unless the Preflight app has one). */
  bundleId?: string;
  /** Android applicationId. */
  applicationId?: string;
  /** Must match the binary's aps-environment entitlement. */
  apnsEnvironment?: "sandbox" | "production";
  /** Your backend's user id, or null before sign-in. */
  userRef?: string | null;
  deviceName?: string;
};

export type RegisteredDevice = {
  id: string;
  tokenType: PushTokenType;
  platform: PushPlatform;
  userRef: string | null;
  active: boolean;
};

export class PreflightPushError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
  ) {
    super(message);
    this.name = "PreflightPushError";
  }
}

export type PreflightPushClientOptions = {
  /** e.g. https://preflight.forgegraf.com */
  baseUrl: string;
  /** The Preflight app id (pfapp_…). */
  appId: string;
  /** `pfps_…` (send + register) or `pfpr_…` (register only). */
  key: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
};

type Envelope<T> = {
  data?: T;
  error?: { code?: string; message?: string };
};

export function createPreflightPushClient(options: PreflightPushClientOptions) {
  const fetchImpl = options.fetch ?? fetch;
  const base = `${options.baseUrl.replace(/\/$/, "")}/api/preflight/v1/apps/${encodeURIComponent(options.appId)}/push`;

  async function call<T>(
    method: "POST" | "DELETE",
    path: string,
    body: PushSendRequest | RegisterDeviceRequest | { token: string },
  ): Promise<T> {
    const res = await fetchImpl(`${base}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${options.key}`,
        "content-type": "application/json",
        accept: "application/json",
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(options.timeoutMs ?? 15_000),
    });
    const text = await res.text();
    let parsed: Envelope<T> | null = null;
    try {
      // The Preflight push routes answer with this envelope; a body without
      // `data` (including a non-object) is treated as an error below.
      parsed = text ? JSON.parse(text) : null;
    } catch {
      parsed = null;
    }
    if (!res.ok || !parsed || parsed.data === undefined) {
      throw new PreflightPushError(
        parsed?.error?.message ?? (text.slice(0, 200) || `HTTP ${res.status}`),
        res.status,
        parsed?.error?.code,
      );
    }
    return parsed.data;
  }

  return {
    /** Server-side only: needs a `pfps_` key. */
    send(request: PushSendRequest): Promise<PushSendResponse> {
      return call<PushSendResponse>("POST", "/send", request);
    },
    /** Register or refresh this device's token. Idempotent per token. */
    async registerDevice(
      request: RegisterDeviceRequest,
    ): Promise<RegisteredDevice> {
      const data = await call<{ device: RegisteredDevice }>(
        "POST",
        "/devices",
        request,
      );
      return data.device;
    },
    /** Detach a token (e.g. on sign-out). Returns how many rows were revoked. */
    async unregisterDevice(token: string): Promise<number> {
      const data = await call<{ revoked: number }>("DELETE", "/devices", {
        token,
      });
      return data.revoked;
    },
  };
}

export type PreflightPushClient = ReturnType<typeof createPreflightPushClient>;
