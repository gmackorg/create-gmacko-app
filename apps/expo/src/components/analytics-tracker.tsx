import { usePathname } from "expo-router";
import { useEffect } from "react";
import { AppState } from "react-native";

import { analytics } from "~/lib/analytics";
import { authClient } from "~/utils/auth";

/**
 * Reports screens, the signed-in user and backgrounding to observe.gmac.io.
 * Mounted once in the root layout; renders nothing.
 */
export function AnalyticsTracker() {
  const pathname = usePathname();
  const { data: session, isPending } = authClient.useSession();
  const userId = session?.user.id ?? null;

  useEffect(() => {
    analytics.screen(pathname);
  }, [pathname]);

  useEffect(() => {
    // Wait for the stored session to load so a restore is not read as a
    // sign-out.
    if (isPending) return;
    analytics.setUser(userId);
  }, [isPending, userId]);

  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) =>
      analytics.onAppStateChange(state),
    );
    return () => subscription.remove();
  }, []);

  return null;
}
