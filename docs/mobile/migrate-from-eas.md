# Migrating a generated app from EAS to Preflight

For apps generated from create-gmacko-app before CREA-10, which still have
`apps/expo/eas.json`, `extra.eas.projectId`, `getExpoPushTokenAsync` and
`eas build` scripts. Work top to bottom; every step is one copy-paste. What
the result looks like is described in [preflight-release.md](./preflight-release.md).

> **The switch needs a new store binary.** The OTA `updates.url`, the channel
> header, the code-signing certificate and the push token type are compiled
> into the native app. Nothing below changes binaries already installed.
>
> **During the transition** old binaries keep their Expo push tokens
> (`ExponentPushToken[…]`) and keep checking `u.expo.dev` for updates.
> Preflight still forwards Expo tokens through Expo's push service, so once
> they are in Preflight's registry (step B7) one Preflight send reaches old and
> new binaries alike. Keep the EAS project (but stop building with it) until
> the old binaries have aged out; then do step E.

## A. Set up your shell

```bash
cd <app-repo>                                   # the repo root
export PREFLIGHT_URL=https://preflight.forgegraf.com
export PREFLIGHT_TOKEN=gmk_...                  # workspace token
export PREFLIGHT_WORKSPACE_ID=...               # Preflight workspace id
export PREFLIGHT_APP_ID=pfapp_...               # the app's id (preflight apps list)
export TEMPLATE=~/dev/create-gmacko-app         # a checkout of the template at or after CREA-10
pf() { curl -fsS -H "authorization: Bearer $PREFLIGHT_TOKEN" -H "content-type: application/json" "$@"; }
```

Install the CLI if needed: `go install github.com/gmackorg/preflight/cmd/preflight@latest && preflight login`.
The Preflight app record must have the app's `easProjectId` for the imports
in B1 (it does for fleet apps registered from EAS).

## B. One-time Preflight operations

### B1. Import credentials and build env from EAS

Preflight reads EAS through Expo's API with an Expo token stored in the vault
(the last time an `EXPO_TOKEN` is needed):

```bash
pf -X POST "$PREFLIGHT_URL/api/preflight/v1/secret-refs" \
  -d '{"workspaceId":"'"$PREFLIGHT_WORKSPACE_ID"'","provider":"expo","purpose":"api_token","key":"EXPO_TOKEN","value":"<expo access token>"}'

pf -X POST "$PREFLIGHT_URL/api/preflight/v1/apps/$PREFLIGHT_APP_ID/credentials/import/eas" -d '{}'
```

This copies the iOS distribution certificate and provisioning profiles, the APNs
key, the App Store Connect API key, the Android upload keystore, the Play
service account, the FCM v1 service account and every EAS environment variable
(as `generic` / `build_environment` secrets). Read the per-credential report;
re-running it is safe.

### B2. Signing targets

List every iOS target that needs a provisioning profile, with its ASC
capabilities (the template app uses these three):

```bash
pf -X PUT "$PREFLIGHT_URL/api/preflight/v1/apps/$PREFLIGHT_APP_ID/signing-targets" \
  -d '{"targets":[{"targetName":"<XcodeTarget>","bundleId":"<production bundle id>","capabilities":["PUSH_NOTIFICATIONS","SIGN_IN_WITH_APPLE","ASSOCIATED_DOMAINS"]}]}'
```

### B3. Credentials doctor

```bash
preflight credentials doctor --app "$PREFLIGHT_APP_ID" --fix
```

Repeat until it reports nothing missing.

### B4. Build profiles from the app's eas.json

```bash
# preview -> internal, production -> beta and store; development is not imported
jq '{easJson: ., dryRun: true}' apps/expo/eas.json \
  | pf -X POST "$PREFLIGHT_URL/api/preflight/v1/apps/$PREFLIGHT_APP_ID/build-profiles/import-eas" -d @-
# read the warnings, then store them
jq '{easJson: .}' apps/expo/eas.json \
  | pf -X POST "$PREFLIGHT_URL/api/preflight/v1/apps/$PREFLIGHT_APP_ID/build-profiles/import-eas" -d @-

# write them into the repo, one PUT body per lane
mkdir -p apps/expo/preflight
pf "$PREFLIGHT_URL/api/preflight/v1/apps/$PREFLIGHT_APP_ID/build-profiles" \
  | jq '[.data.profiles[] | select(.stored) | del(.stored, .importedFromEasProfile) + {appDirectory: "apps/expo"}]' \
  > apps/expo/preflight/build-profiles.json
```

Then edit `apps/expo/preflight/build-profiles.json`:

1. eas.json values such as `"${EXPO_PUBLIC_SENTRY_DSN_PROD}"` were imported
   literally. Replace each with its real value: API URLs, Sentry DSN and the
   Dataflare project id are public and go in `environment` as plain strings.
   Drop any `POSTHOG_*` keys: PostHog was removed from the template.
2. Remove `SENTRY_AUTH_TOKEN` (and any other secret) from `environment` and
   list its name in `secretEnvironmentKeys` instead. The EAS import (B1)
   already stored it in the vault, and Preflight resolves the name when you
   save the profile. A name that is not in the vault is rejected with
   `build_environment_secret_missing`.

3. Add the keys the new `app.config.ts` reads (values from B5 and B6):
   `PREFLIGHT_URL`, `PREFLIGHT_APP_ID`, `PREFLIGHT_PUSH_REGISTER_KEY`,
   `PREFLIGHT_OTA_URL` (`$PREFLIGHT_URL/api/preflight/v1/ota/<expo slug>`).
4. Use `"androidGradleTask": "bundleRelease"` on every lane (Play needs an AAB).

Compare with `$TEMPLATE/apps/expo/preflight/build-profiles.json`, then upload:

```bash
(cd apps/expo && preflight build-profiles set --app "$PREFLIGHT_APP_ID" --file preflight/build-profiles.json)
```

### B5. OTA code-signing certificate

```bash
mkdir -p apps/expo/certs
pf -X POST "$PREFLIGHT_URL/api/preflight/v1/apps/$PREFLIGHT_APP_ID/ota/code-signing" \
  | jq -r '.data.updates.certificatePem' > apps/expo/certs/ota-code-signing.pem
```

If the app already has a key the POST fails with `ota_code_signing_key_exists`;
fetch it with the same command using `GET` (no `-X POST`). Commit the `.pem`
(it is public); the private key stays in the vault.

### B6. Push keys

```bash
pf -X POST "$PREFLIGHT_URL/api/preflight/v1/apps/$PREFLIGHT_APP_ID/push/keys" -d '{"scope":"push:register","name":"mobile"}' | jq -r '.data'
pf -X POST "$PREFLIGHT_URL/api/preflight/v1/apps/$PREFLIGHT_APP_ID/push/keys" -d '{"scope":"push:send","name":"backend"}' | jq -r '.data'
```

The send key is shown once. `pfpr_…` goes in every lane's
`PREFLIGHT_PUSH_REGISTER_KEY` (B4); `pfps_…` goes in B7. B1 imported the APNs
key and the FCM service account Preflight sends with; the app's
`google-services.json` / `GoogleService-Info.plist` must come from the same
Firebase project as that service account.

### B7. PREFLIGHT_* secrets

```bash
# backend that sends push (per stage), then push them to the Worker
forge secret set PREFLIGHT_APP_ID "$PREFLIGHT_APP_ID" --stage production
forge secret set PREFLIGHT_PUSH_SEND_KEY pfps_... --stage production
pnpm secrets:push --stage production            # repeat both for staging

# CI (Forgejo repository secrets) for .forgejo/workflows/mobile-production.yml
#   PREFLIGHT_TOKEN   = a Preflight workspace token
#   PREFLIGHT_APP_ID  = $PREFLIGHT_APP_ID
```

Backfill the Expo tokens your backend already stores so Preflight can reach old
binaries (tokenType `expo`; run once from the backend with the `pfps_` key):

```ts
import { createPreflightPushSender } from "@gmacko/notifications/server";

const push = createPreflightPushSender(env);
for (const row of await listStoredExpoPushTokens()) {   // your table
  await push?.registerDevice({
    token: row.token,                                    // ExponentPushToken[…]
    tokenType: "expo",
    platform: row.platform,                              // "ios" | "android"
    userRef: row.userId,
  });
}
```

## C. Repository changes, file by file

Take the files from the template (`$TEMPLATE`) where the app has not changed
them; otherwise apply the described edit by hand.

| # | File | Change |
| --- | --- | --- |
| C1 | `apps/expo/eas.json` | `git rm apps/expo/eas.json` (B4 replaced it) |
| C2 | `apps/expo/preflight/build-profiles.json` | written in B4 |
| C3 | `apps/expo/certs/ota-code-signing.pem` | written in B5 |
| C4 | `apps/expo/app.config.ts` | see below |
| C5 | `apps/expo/package.json` | replace the `build:*` scripts, add `build:beta` and `preflight:profiles` (copy from `$TEMPLATE/apps/expo/package.json`) |
| C6 | `apps/expo/scripts/check-observability.mjs` | `cp $TEMPLATE/apps/expo/scripts/check-observability.mjs apps/expo/scripts/` (reads the lane's profile env) |
| C7 | `apps/expo/src/config/updates-config.test.ts` | `cp` from the template (tests `getUpdatesConfig`) |
| C8 | `packages/notifications/` | `cp $TEMPLATE/packages/notifications/{package.json,vitest.config.ts} packages/notifications/ && cp $TEMPLATE/packages/notifications/src/*.ts packages/notifications/src/`, then `pnpm install` |
| C9 | push call sites | see below |
| C10 | backend push sends | replace `expo-server-sdk` / `fetch("https://exp.host/…")` with `createPreflightPushSender(env).send(…)`; remove `expo-server-sdk` from package.json |
| C11 | `.forgejo/workflows/mobile-production.yml` | `cp` from the template; delete any other workflow step that runs `eas build` / `eas submit` |
| C12 | `scripts/dev-mobile.sh` | `cp` from the template (dev clients via `expo run:*`) |
| C13 | `knip.json`, `CONTRIBUTING.md` | `ignoreBinaries`: replace `eas` with `preflight` |
| C14 | `.env.example` | replace `EXPO_OWNER` / `EAS_PROJECT_ID` with the `PREFLIGHT_*` block from the template |
| C15 | `README.md`, `AGENTS.md`, `docs/**` | replace EAS release instructions; `cp -R $TEMPLATE/docs/mobile docs/` |

**C4 — `apps/expo/app.config.ts`:**

1. Add `import { existsSync } from "node:fs";` and `import path from "node:path";`.
2. Copy the `PREFLIGHT_URL` / `PREFLIGHT_APP_ID` / `PREFLIGHT_PUSH_REGISTER_KEY`
   constants, `OTA_CODE_SIGNING_CERTIFICATE` and `getUpdatesConfig` from the
   template file.
3. Change the default export's signature to `({ config, projectRoot }: ConfigContext)`.
4. Replace the `updates: { fallbackToCacheTimeout: 0, url: "https://u.expo.dev/…" }`
   block with `updates: getUpdatesConfig(projectRoot),`. Keep
   `runtimeVersion: { policy: "appVersion" }`.
5. In `extra`, delete `eas: { projectId: … }` and add `PREFLIGHT_URL`,
   `PREFLIGHT_APP_ID`, `PREFLIGHT_PUSH_REGISTER_KEY`.
6. Delete `owner: process.env.EXPO_OWNER`.
7. Make sure `expo-updates` is installed in `apps/expo` (`pnpm expo install expo-updates`)
   if the app ships OTA updates.

Check: `APP_VARIANT=production PREFLIGHT_OTA_URL=https://x/api/preflight/v1/ota/slug pnpm --filter <scope>/expo exec expo config --type public --json | jq .updates`
shows the URL and `"expo-channel-name": "production"`.

**C9 — push call sites:** `registerForPushNotifications(config)` took
`{ projectId }`; it now takes `{ userRef }`. Call it after sign-in with the
user's id, add `addPushTokenRefreshListener(() => currentUserId)` once at
startup, and call `unregisterPushToken(token)` on sign-out. Stop sending the
returned token to your own backend: Preflight's registry is the device list,
and the backend sends by `userRef`.

## D. Ship and verify

```bash
pnpm install
pnpm --filter <scope>/expo typecheck && pnpm --filter <scope>/expo test
pnpm --filter @gmacko/notifications test   # or the renamed scope
pnpm lint && pnpm knip
grep -rnE 'eas build|eas submit|eas\.json|u\.expo\.dev|exp\.host|getExpoPushTokenAsync|EXPO_TOKEN|extra\.eas' \
  --exclude-dir={node_modules,.next,dist} --exclude=CHANGELOG.md .   # expect hits only in docs/mobile/*.md
(cd apps/expo && pnpm build:beta)          # new binaries to TestFlight / Play beta
```

On a TestFlight / beta install:

1. Sign in; `pf "$PREFLIGHT_URL/api/preflight/v1/apps/$PREFLIGHT_APP_ID/push/devices?userRef=<id>" | jq` shows an `apns` (iOS) or `fcm` (Android) row with `apnsEnvironment: "production"`.
2. `pf -X POST "$PREFLIGHT_URL/api/preflight/v1/apps/$PREFLIGHT_APP_ID/push/send" -d '{"to":{"userRef":"<id>"},"notification":{"title":"Preflight test"}}'` delivers to that phone and to any old binary of the same user (`expo` row).
3. Publish an OTA update to the `production` channel; the app picks it up on the next cold start.

Then `pnpm build:prod` for the store release.

## E. After the old binaries are gone

- Delete the `EXPO_TOKEN` vault entry (`DELETE /api/preflight/v1/secret-refs/<id>`) and the `EXPO_TOKEN` CI secret.
- Remove the EAS project's credentials and environment variables in Expo.
- Expo rows in Preflight stop receiving once Expo reports them dead; nothing else to clean up.
