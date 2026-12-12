import { QueryClientProvider } from "@tanstack/react-query";
import { Stack } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { useColorScheme } from "react-native";

import { AnalyticsTracker } from "~/components/analytics-tracker";
import { ErrorBoundary } from "~/components/error-boundary";
import { queryClient } from "~/utils/api";
import { Providers } from "../providers";

import "../styles.css";

// This is the main layout of the app
// It wraps your pages with the providers they need
export default function RootLayout() {
  const colorScheme = useColorScheme();
  return (
    <ErrorBoundary>
      <QueryClientProvider client={queryClient}>
        <Providers>
          <AnalyticsTracker />
          <Stack
            screenOptions={{
              headerStyle: {
                backgroundColor: "#c03484",
              },
              contentStyle: {
                backgroundColor: colorScheme == "dark" ? "#09090B" : "#FFFFFF",
              },
            }}
          />
          <StatusBar />
        </Providers>
      </QueryClientProvider>
    </ErrorBoundary>
  );
}
