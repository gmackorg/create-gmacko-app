/**
 * Browser-side providers. `AnalyticsIdentity` keeps Dataflare (started in
 * src/client.tsx through `initAnalytics`) on the signed-in user: it
 * identifies by the opaque user id on sign-in or a restored session, and
 * resets on sign-out. Feature flags need no provider: read them with
 * `useFeatureFlag` / `isFeatureEnabled` from `~/lib/analytics`.
 */

import { useQuery } from "@tanstack/react-query";
import { type ReactNode, useEffect } from "react";

import { syncUser } from "~/lib/analytics";
import { queries } from "~/lib/api";

function AnalyticsIdentity() {
  // Not the suspense hook: this also renders under the root error view,
  // where the session query may be the thing that failed.
  const { data } = useQuery(queries.auth.session());
  const userId = data === undefined ? undefined : (data.user?.id ?? null);
  useEffect(() => {
    if (userId !== undefined) syncUser(userId);
  }, [userId]);
  return null;
}

export function Providers({ children }: { children: ReactNode }) {
  return (
    <>
      <AnalyticsIdentity />
      {children}
    </>
  );
}
