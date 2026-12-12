import { describe, expect, it } from "vitest";

import { integrations, isDataflareEnabled } from "../integrations";

describe("analytics integrations", () => {
  it("ships Dataflare as the only analytics provider", () => {
    expect(integrations.dataflare).toBe(true);
    expect(isDataflareEnabled()).toBe(true);
    expect(Object.keys(integrations)).not.toContain("posthog");
  });
});
