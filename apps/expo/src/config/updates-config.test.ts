import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { getUpdatesConfig } from "../../app.config";

const OTA_URL = "https://preflight.forgegraf.com/api/preflight/v1/ota/gmacko";

describe("getUpdatesConfig (Preflight OTA)", () => {
  const roots: string[] = [];
  const projectRoot = (withCertificate: boolean): string => {
    const root = mkdtempSync(path.join(tmpdir(), "ota-config-"));
    roots.push(root);
    if (withCertificate) {
      mkdirSync(path.join(root, "certs"));
      writeFileSync(path.join(root, "certs/ota-code-signing.pem"), "cert");
    }
    return root;
  };

  afterEach(() => {
    for (const root of roots.splice(0)) {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("points at the Preflight manifest URL with the variant's channel", () => {
    expect(getUpdatesConfig(projectRoot(false), "production", OTA_URL)).toEqual(
      {
        enabled: true,
        fallbackToCacheTimeout: 0,
        url: OTA_URL,
        requestHeaders: { "expo-channel-name": "production" },
      },
    );
    expect(
      getUpdatesConfig(projectRoot(false), "preview", OTA_URL)?.requestHeaders,
    ).toEqual({ "expo-channel-name": "preview" });
    expect(
      getUpdatesConfig(projectRoot(false), "development", OTA_URL)
        ?.requestHeaders,
    ).toEqual({ "expo-channel-name": "development" });
  });

  it("disables updates when PREFLIGHT_OTA_URL is unset", () => {
    const updates = getUpdatesConfig(projectRoot(false), "production", "");
    expect(updates?.enabled).toBe(false);
    expect(updates).not.toHaveProperty("url");
  });

  it("adds code signing only when the certificate file exists", () => {
    expect(
      getUpdatesConfig(projectRoot(false), "production", OTA_URL),
    ).not.toHaveProperty("codeSigningCertificate");
    expect(
      getUpdatesConfig(projectRoot(true), "production", OTA_URL),
    ).toMatchObject({
      codeSigningCertificate: "./certs/ota-code-signing.pem",
      codeSigningMetadata: { keyid: "main", alg: "rsa-v1_5-sha256" },
    });
  });
});
