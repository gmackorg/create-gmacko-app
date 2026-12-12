# Expo Development

Use development builds as the default mobile workflow for this app.

## Recommended Setup

1. Install Expo Orbit for simulator and device management.
2. Build a development client with `pnpm --filter @gmacko/expo build:device:ios` or `pnpm --filter @gmacko/expo build:device:android`.
3. Start the app with `pnpm --filter @gmacko/expo dev:client`.

Expo Go is useful for quick checks, but the long-term default for product work should be a development build.

## Release Readiness

- Set `EXPO_PUBLIC_APP_DOMAIN` before you configure associated domains and deep-link verification.
- Replace the scaffold bundle identifier values in `app.config.ts` before store submission.
- Configure Sign in with Apple credentials before shipping iOS builds with social login.
- Verify the in-app account deletion flow on a real device before App Store submission.
- Keep staging and production API URLs explicit so the dev client, beta builds, and store builds do not drift.
- Run `pnpm --filter @gmacko/expo check:app-store` and clear every placeholder before a release candidate.
- Work through the [mobile QA checklist](./docs/mobile-qa.md) before shipping a release candidate.
- Store builds, signing, OTA updates and push run through Preflight: see [docs/mobile/preflight-release.md](../../docs/mobile/preflight-release.md). Fill in `preflight/build-profiles.json`, then `pnpm build:beta` (TestFlight / Play beta) or `pnpm build:prod`.

## Analytics (observe.gmac.io)

The app reports screens and a few funnel events to observe.gmac.io, the shared Dataflare analytics, through `src/lib/analytics.ts`. It stays off until you set `EXPO_PUBLIC_DATAFLARE_PROJECT` to the same observe project id as the web app. `EXPO_PUBLIC_DATAFLARE=off` turns it off again.

- Screens come from `usePathname()` in `src/components/analytics-tracker.tsx`, which also identifies the signed-in user by opaque id, resets on sign-out and flushes when the app leaves the foreground.
- Events are the `AppEvent` union in `src/lib/analytics-core.ts`: snake_case `object_verb`, the same names as the web app, small enum or count props only. Never send emails, names or free text.
- `src/lib/dataflare-native.ts` is copied unchanged from glass-analytics `packages/native` (DATFLR-14) and excluded from oxlint and Biome. Re-sync it from there; don't edit it here.
