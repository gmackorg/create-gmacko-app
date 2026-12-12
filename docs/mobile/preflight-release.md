# Mobile release with Preflight

`apps/expo` is built, signed, uploaded, updated over the air and sent push
notifications through **Preflight** (`https://preflight.forgegraf.com`). There
is no `eas.json`, no Expo account and no EAS credential store. Apps generated
before this change move over with [migrate-from-eas.md](./migrate-from-eas.md).

| Concern | Where it lives |
| --- | --- |
| Build settings per lane | `apps/expo/preflight/build-profiles.json` → `PUT /api/preflight/v1/apps/:id/build-profiles` |
| Signing (certificates, profiles, keystore, store API keys) | Preflight vault, checked by `preflight credentials doctor` |
| Store builds + upload | `preflight build store` (runner fleet) → TestFlight / Google Play |
| OTA updates | `updates.url` = Preflight manifest route, channel per variant, optional code signing |
| Push | native APNs/FCM token registered with a public `pfpr_` key; backend sends with a `pfps_` key |

You need the Preflight CLI (`go install github.com/gmackorg/preflight/cmd/preflight@latest`,
then `preflight login`) and the app's Preflight id in `PREFLIGHT_APP_ID`.

## Variants, lanes and channels

| `APP_VARIANT` | Bundle id | How it is built | Preflight lane | OTA channel | APNs env |
| --- | --- | --- | --- | --- | --- |
| `development` | `<base>.dev` | locally: `expo run:ios` / `expo run:android`, or `preflight prove-app --lane simulator` | none | `development` | sandbox |
| `preview` | `<base>.preview` | `pnpm build:preview` | `internal` | `preview` | production |
| `production` | `<base>` | `pnpm build:beta` / `pnpm build:prod` | `beta` / `store` | `production` | production |

`beta` and `store` ship the same store-signed production binary; `beta` goes to
TestFlight / the Play beta track, `store` to the production track.

## Build profiles

`apps/expo/preflight/build-profiles.json` is a JSON array with one body per lane,
each exactly what `PUT /api/preflight/v1/apps/:id/build-profiles` accepts:

```json
{
  "lane": "beta",
  "environment": { "APP_VARIANT": "production", "API_URL": "https://api.example.com", "…": "…" },
  "secretEnvironmentKeys": ["SENTRY_AUTH_TOKEN"],
  "androidGradleTask": "bundleRelease",
  "versionSource": "preflight",
  "appDirectory": "apps/expo"
}
```

- `environment` is **non-secret** build env, read by `app.config.ts`:

  | Key | Meaning |
  | --- | --- |
  | `APP_VARIANT` | `preview` (internal) or `production` (beta, store) |
  | `API_URL` | backend URL the build talks to (staging for internal) |
  | `SENTRY_DSN`, `SENTRY_ORG`, `SENTRY_PROJECT` | crash reporting; the DSN is public |
  | `EXPO_PUBLIC_DATAFLARE_PROJECT` | Dataflare analytics + flags project (public); empty → analytics off, the template default |
  | `PREFLIGHT_URL`, `PREFLIGHT_APP_ID` | Preflight host and app id (`extra` for push and crash reporting) |
  | `PREFLIGHT_PUSH_REGISTER_KEY` | public `pfpr_` push register key (ships in the binary) |
  | `PREFLIGHT_OTA_URL` | `<PREFLIGHT_URL>/api/preflight/v1/ota/<expo-slug>` |

- `secretEnvironmentKeys` names Preflight secrets (provider `generic`,
  purpose `build_environment`) that the runner injects as env vars. Preflight
  resolves each name to the app's secret, or the team's, when the profile is
  saved, and rejects names it cannot find. The template's apps usually need
  **`SENTRY_AUTH_TOKEN`** (source-map upload): store it once (the EAS import
  does this for migrated apps), then add the name to every lane that uploads
  source maps.

  ```bash
  curl -X POST "$PREFLIGHT_URL/api/preflight/v1/secret-refs" \
    -H "authorization: Bearer $PREFLIGHT_TOKEN" -H "content-type: application/json" \
    -d '{"workspaceId":"'$PREFLIGHT_WORKSPACE_ID'","appId":"'$PREFLIGHT_APP_ID'","provider":"generic","purpose":"build_environment","key":"SENTRY_AUTH_TOKEN","value":"<token>"}'
  ```

  The value never leaves the vault; profiles refer to it only by name.
- `versionSource: "preflight"` lets Preflight's build-number counter replace EAS
  remote versioning (`app_config` keeps the number from `app.config.ts`).
- `androidGradleTask` is `bundleRelease` (AAB) on every lane, because Play tracks need an AAB.
  Leave `iosScheme` unset unless the generated Xcode scheme differs from the app name.

Upload after every change: `pnpm --filter @gmacko/expo preflight:profiles`
(`preflight build-profiles set --app $PREFLIGHT_APP_ID --file preflight/build-profiles.json`).

## Signing

Signing material lives in the Preflight vault, never in the repo:

```bash
# iOS targets that need provisioning profiles (main app + extensions)
curl -X PUT "$PREFLIGHT_URL/api/preflight/v1/apps/$PREFLIGHT_APP_ID/signing-targets" \
  -H "authorization: Bearer $PREFLIGHT_TOKEN" -H "content-type: application/json" \
  -d '{"targets":[{"targetName":"<XcodeTarget>","bundleId":"com.example.app","capabilities":["PUSH_NOTIFICATIONS","SIGN_IN_WITH_APPLE","ASSOCIATED_DOMAINS"]}]}'

# Check, and repair what can be repaired (create certificates/profiles via ASC,
# report missing keystores or store API keys)
preflight credentials doctor --app $PREFLIGHT_APP_ID --fix
```

A store build that is missing anything fails with `signing_material_missing`
listing every absent certificate, profile, keystore or upload credential.

## Store builds

```bash
cd apps/expo
pnpm build:preview   # lane internal
pnpm build:beta      # lane beta  (TestFlight / Play beta)
pnpm build:prod      # lane store (production track)
```

Each script runs `pnpm check:observability <lane>` (fails on a placeholder API
host or a missing Sentry DSN in that lane's profile), then for
iOS and Android:

```bash
preflight build store --app $PREFLIGHT_APP_ID --platform ios --lane beta --wait
```

CI: `.forgejo/workflows/mobile-production.yml` (manual dispatch or a
`mobile-v*` tag) runs the same gate and calls
`POST /api/preflight/v1/apps/:id/store-builds` for the pushed commit. It needs
the repository secrets `PREFLIGHT_TOKEN` and `PREFLIGHT_APP_ID`; `submit: false`
builds with `destination: "none"` (signed, not uploaded).

## OTA updates

`app.config.ts`:

- `updates.url` = `PREFLIGHT_OTA_URL` (updates are disabled when it is unset);
- `updates.requestHeaders["expo-channel-name"]` = the variant's channel;
- `runtimeVersion.policy = "appVersion"` — an update reaches binaries with the
  same marketing version only;
- with `apps/expo/certs/ota-code-signing.pem` present, `codeSigningCertificate`
  and `codeSigningMetadata: { keyid: "main", alg: "rsa-v1_5-sha256" }`, so the
  binary rejects updates not signed by the app's Preflight key.

The binary also needs the `expo-updates` module (`pnpm expo install
expo-updates` in `apps/expo`).

Generate the signing key once (the private key stays in the vault):

```bash
curl -X POST "$PREFLIGHT_URL/api/preflight/v1/apps/$PREFLIGHT_APP_ID/ota/code-signing" \
  -H "authorization: Bearer $PREFLIGHT_TOKEN"
# save data.updates.certificatePem as apps/expo/certs/ota-code-signing.pem and commit it
```

`GET` on the same route returns the certificate again. Rotating (`?rotate=1`)
or adding code signing later needs a new store binary first: devices only
trust the certificate compiled into them.

Publish with `POST /api/preflight/v1/apps/:id/ota/publish`, promote between
channels with `POST /api/preflight/v1/ota/promote`, and roll back with
`POST /api/preflight/v1/apps/:id/ota/rollback`.

## Native push

One-time keys (the send key is shown once):

```bash
curl -X POST "$PREFLIGHT_URL/api/preflight/v1/apps/$PREFLIGHT_APP_ID/push/keys" \
  -H "authorization: Bearer $PREFLIGHT_TOKEN" -d '{"scope":"push:register","name":"mobile"}'
curl -X POST "$PREFLIGHT_URL/api/preflight/v1/apps/$PREFLIGHT_APP_ID/push/keys" \
  -H "authorization: Bearer $PREFLIGHT_TOKEN" -d '{"scope":"push:send","name":"backend"}'
```

- `pfpr_…` (register) → `PREFLIGHT_PUSH_REGISTER_KEY` in every lane's
  `environment`. It can only register or detach this app's tokens.
- `pfps_…` (send) → the backend's secrets as `PREFLIGHT_PUSH_SEND_KEY`
  (`forge secret set PREFLIGHT_PUSH_SEND_KEY … --stage <stage>`, then
  `pnpm secrets:push --stage <stage>`). Never in the mobile app.

Credentials Preflight delivers with: a team-scoped `apns_key` (.p8) and an
app-scoped `fcm_service_account`; `google-services.json` /
`GoogleService-Info.plist` must come from the same Firebase project.

Mobile (`@gmacko/notifications`, enabled by `integrations.notifications`):

```ts
import {
  addPushTokenRefreshListener,
  registerForPushNotifications,
  unregisterPushToken,
} from "@gmacko/notifications";

const token = await registerForPushNotifications({ userRef: user.id }); // after sign-in
addPushTokenRefreshListener(() => currentUser?.id ?? null);             // token rotation
await unregisterPushToken(token);                                        // on sign-out
```

It gets the native token (`getDevicePushTokenAsync`), and registers
`{ token, tokenType: apns|fcm, platform, bundleId|applicationId, apnsEnvironment, userRef }`
at `POST /api/preflight/v1/apps/:id/push/devices`. `apnsEnvironment` is
`sandbox` for development builds and `production` for preview/production.

Backend (Worker or Node):

```ts
import { createPreflightPushSender } from "@gmacko/notifications/server";

const push = createPreflightPushSender(env); // PREFLIGHT_APP_ID, PREFLIGHT_PUSH_SEND_KEY, PREFLIGHT_URL?
const result = await push?.send({
  to: { userRef: order.userId },
  notification: { title: "Order shipped", body: `#${order.number}`, data: { orderId: order.id } },
  android: { channelId: "default" },
});
// retry only results with retryable: true; deactivate: true tokens are already revoked
```

The client is vendored in `packages/notifications/src/preflight-push-client.ts`
from Preflight's `packages/push-client` (not published); re-copy it when the
Preflight push contract changes.
