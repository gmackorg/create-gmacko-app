import { describe, expect, it, vi } from "vitest";

import {
  type AnalyticsClient,
  createAppAnalytics,
  resolveDataflareSettings,
  secureStoreAdapter,
} from "./analytics-core";
import { createDataflare } from "./dataflare-native";

const mockClient = () => {
  const client = {
    screen: vi.fn(),
    track: vi.fn(),
    identify: vi.fn(),
    reset: vi.fn(),
    flush: vi.fn(() => Promise.resolve()),
  } satisfies AnalyticsClient;
  return client;
};

describe("resolveDataflareSettings", () => {
  it("stays disabled without a project id", () => {
    expect(resolveDataflareSettings({})).toEqual({
      project: "",
      host: undefined,
      enabled: false,
    });
    expect(resolveDataflareSettings({ project: "  " }).enabled).toBe(false);
  });

  it("is on by default once a project is set, off with the kill switch", () => {
    expect(resolveDataflareSettings({ project: "acme" })).toEqual({
      project: "acme",
      host: undefined,
      enabled: true,
    });
    expect(
      resolveDataflareSettings({
        project: "acme",
        host: " https://df.acme.dev ",
      }).host,
    ).toBe("https://df.acme.dev");
    expect(
      resolveDataflareSettings({ project: "acme", killSwitch: "off" }).enabled,
    ).toBe(false);
  });

  it("gives a client that sends nothing when unset", async () => {
    const fetch = vi.fn(() => Promise.resolve({ ok: true, status: 200 }));
    const settings = resolveDataflareSettings({});
    const client = createDataflare({
      ...settings,
      platform: { os: "ios" },
      fetch,
      flushIntervalMs: 0,
    });
    client.screen("/");
    client.track("post_created");
    await client.flush();
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe("createAppAnalytics", () => {
  it("records each new screen once", () => {
    const client = mockClient();
    const analytics = createAppAnalytics(client);
    analytics.screen("/");
    analytics.screen("/");
    analytics.screen("/post/42");
    expect(client.screen.mock.calls).toEqual([["/"], ["/post/42"]]);
  });

  it("identifies on session start or restore and resets on sign-out", () => {
    const client = mockClient();
    const analytics = createAppAnalytics(client);
    analytics.setUser(null);
    expect(client.reset).not.toHaveBeenCalled();

    analytics.setUser("usr_1");
    analytics.setUser("usr_1");
    expect(client.identify.mock.calls).toEqual([["usr_1"]]);

    analytics.setUser(null);
    expect(client.reset).toHaveBeenCalledTimes(1);

    analytics.setUser("usr_2");
    analytics.setUser("usr_3");
    expect(client.identify.mock.calls.at(-1)).toEqual(["usr_3"]);
    expect(client.reset).toHaveBeenCalledTimes(2);
  });

  it("passes typed events through", () => {
    const client = mockClient();
    createAppAnalytics(client).track("sign_in_started", { method: "github" });
    expect(client.track).toHaveBeenCalledWith("sign_in_started", {
      method: "github",
    });
  });

  it("routes the shared catalog through the facade to the Dataflare client", () => {
    const client = mockClient();
    const analytics = createAppAnalytics(client);
    analytics.track("invite_sent", { role: "member" });
    analytics.setUser("usr_1");
    analytics.setUser(null);
    expect(client.track).toHaveBeenCalledWith("invite_sent", {
      role: "member",
    });
    expect(client.identify).toHaveBeenCalledWith("usr_1");
    expect(client.reset).toHaveBeenCalledTimes(1);
    // @ts-expect-error an email is never an event property
    analytics.track("invite_sent", { role: "member", email: "a@b.co" });
  });

  it("sends events, identify and reset through a given sink instead", () => {
    const client = mockClient();
    const sink = { track: vi.fn(), identify: vi.fn(), reset: vi.fn() };
    const analytics = createAppAnalytics(client, sink);
    analytics.track("invite_sent", { role: "member" });
    analytics.setUser("usr_1");
    analytics.screen("/home");
    expect(sink.track).toHaveBeenCalledWith("invite_sent", { role: "member" });
    expect(sink.identify).toHaveBeenCalledWith("usr_1", undefined);
    expect(client.track).not.toHaveBeenCalled();
    // Screens stay on the client.
    expect(client.screen).toHaveBeenCalledWith("/home");
  });

  it("sends nothing through the facade when the env is unset", async () => {
    const fetch = vi.fn(() => Promise.resolve({ ok: true, status: 200 }));
    const client = createDataflare({
      ...resolveDataflareSettings({}),
      platform: { os: "ios" },
      fetch,
      flushIntervalMs: 0,
    });
    const analytics = createAppAnalytics(client);
    analytics.screen("/");
    analytics.track("workspace_created", { source: "settings" });
    analytics.setUser("usr_1");
    analytics.setUser(null);
    analytics.onAppStateChange("background");
    await client.flush();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("flushes when the app leaves the foreground", () => {
    const client = mockClient();
    const analytics = createAppAnalytics(client);
    analytics.onAppStateChange("active");
    expect(client.flush).not.toHaveBeenCalled();
    analytics.onAppStateChange("background");
    analytics.onAppStateChange("inactive");
    expect(client.flush).toHaveBeenCalledTimes(2);
  });
});

describe("secureStoreAdapter", () => {
  it("maps the client's keys onto keys SecureStore accepts", async () => {
    const values = new Map<string, string>();
    const storage = secureStoreAdapter({
      getItemAsync: async (key) => values.get(key) ?? null,
      setItemAsync: async (key, value) => {
        values.set(key, value);
      },
      deleteItemAsync: async (key) => {
        values.delete(key);
      },
    });
    await storage.setItem("dataflare:acme:distinct_id", "abc");
    expect([...values.keys()]).toEqual(["dataflare_acme_distinct_id"]);
    expect(await storage.getItem("dataflare:acme:distinct_id")).toBe("abc");
    await storage.removeItem("dataflare:acme:distinct_id");
    expect(values.size).toBe(0);
  });
});
