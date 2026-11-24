/**
 * The `/_glass` proxy on workerd (the Request/Headers it clones are the real
 * ones): it forwards only the public capture surface, each with its one
 * method, strips the app's credentials, keeps the other visitor headers, and
 * never forwards anything else under the prefix — the Dataflare API, `/mcp`,
 * the dashboard.
 */
import { describe, expect, it } from "vitest";

import type { DataflareBinding } from "../dataflare/capture";
import { dataflareProxy } from "../dataflare/proxy";

const recordingBinding = (): DataflareBinding & {
  requests: Array<Request>;
} => {
  const requests: Array<Request> = [];
  return {
    requests,
    fetch: async (request) => {
      requests.push(request);
      return new Response("forwarded", { status: 200 });
    },
  };
};

const APP = "https://app.example";

describe("dataflareProxy", () => {
  it("forwards the allowed paths with their method", async () => {
    const binding = recordingBinding();
    const cases = [
      ["GET", "/_glass/s.js"],
      ["GET", "/_glass/replay.js"],
      ["POST", "/_glass/e"],
      ["POST", "/_glass/r"],
      ["POST", "/_glass/f"],
    ] as const;
    for (const [method, path] of cases) {
      const response = await dataflareProxy(
        new Request(`${APP}${path}?v=1`, {
          method,
          body: method === "POST" ? '{"project":"acme","events":[]}' : null,
        }),
        binding,
        "https://observe.example",
      );
      expect(response?.status, path).toBe(200);
    }
    expect(binding.requests.map((r) => `${r.method} ${r.url}`)).toEqual([
      "GET https://observe.example/s.js?v=1",
      "GET https://observe.example/replay.js?v=1",
      "POST https://observe.example/e?v=1",
      "POST https://observe.example/r?v=1",
      "POST https://observe.example/f?v=1",
    ]);
    await expect(binding.requests[2]?.text()).resolves.toBe(
      '{"project":"acme","events":[]}',
    );
  });

  it("strips Cookie and Authorization and keeps the visitor headers", async () => {
    const binding = recordingBinding();
    await dataflareProxy(
      new Request(`${APP}/_glass/e`, {
        method: "POST",
        headers: {
          cookie: "better-auth.session_token=secret",
          authorization: "Bearer gmk_secret",
          "user-agent": "Mozilla/5.0",
          "accept-language": "en",
          "content-type": "text/plain",
        },
        body: "{}",
      }),
      binding,
    );
    const forwarded = binding.requests[0];
    expect(forwarded?.headers.get("cookie")).toBeNull();
    expect(forwarded?.headers.get("authorization")).toBeNull();
    expect(forwarded?.headers.get("user-agent")).toBe("Mozilla/5.0");
    expect(forwarded?.headers.get("accept-language")).toBe("en");
  });

  it("refuses every other path under the prefix without forwarding", async () => {
    const binding = recordingBinding();
    for (const path of [
      "/_glass",
      "/_glass/",
      "/_glass/api/projects",
      "/_glass/mcp",
      "/_glass/dashboard",
      "/_glass/e/../api",
      "/_glass/s.js/extra",
    ]) {
      const response = await dataflareProxy(
        new Request(`${APP}${path}`),
        binding,
      );
      expect(response?.status, path).toBe(404);
    }
    expect(binding.requests).toEqual([]);
  });

  it("answers 405 for the wrong method", async () => {
    const binding = recordingBinding();
    const response = await dataflareProxy(
      new Request(`${APP}/_glass/e`),
      binding,
    );
    expect(response?.status).toBe(405);
    expect(response?.headers.get("allow")).toBe("POST");
    expect(binding.requests).toEqual([]);
  });

  it("leaves the app's own paths alone", async () => {
    const binding = recordingBinding();
    for (const path of [
      "/",
      "/api/health",
      "/mcp",
      "/_glassy",
      "/x/_glass/e",
    ]) {
      expect(
        await dataflareProxy(new Request(`${APP}${path}`), binding),
      ).toBeNull();
    }
    expect(binding.requests).toEqual([]);
  });
});
