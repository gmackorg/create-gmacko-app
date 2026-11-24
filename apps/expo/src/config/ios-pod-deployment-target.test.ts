import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

import appConfig from "../../app.config";

const require = createRequire(import.meta.url);
// SAFETY: the plugin module exports addPodDeploymentTargetFloor(podfile: string): string.
const { addPodDeploymentTargetFloor } =
  require("../../plugins/with-ios-pod-deployment-target") as {
    addPodDeploymentTargetFloor: (podfile: string) => string;
  };

const PODFILE = [
  "platform :ios, podfile_properties['ios.deploymentTarget'] || '15.1'",
  "target 'Gmacko' do",
  "  post_install do |installer|",
  "    react_native_post_install(",
  "      installer,",
  "    )",
  "  end",
  "end",
].join("\n");

describe("iOS deployment floor (FORGE-442)", () => {
  // SAFETY: app.config.ts reads only config and projectRoot from its context.
  const config = appConfig({ config: {}, projectRoot: process.cwd() } as never);

  it("keeps Expo SDK 56's iOS 16.4 default and registers the pod floor plugin", () => {
    // Setting ios.deploymentTarget below 16.4 unlinks SDK 56+ expo-* pods
    // ("expo-updates was not linked: requires iOS 16.4"), so the template
    // leaves the SDK default (16.4, above expo-router's iOS 16 need).
    expect(config.ios?.deploymentTarget).toBeUndefined();
    expect(config.plugins).toContain(
      "./plugins/with-ios-pod-deployment-target",
    );
  });

  it("raises pod targets in post_install, before react_native_post_install", () => {
    const out = addPodDeploymentTargetFloor(PODFILE);
    const floor = out.indexOf("IPHONEOS_DEPLOYMENT_TARGET");
    expect(floor).toBeGreaterThan(out.indexOf("post_install do |installer|"));
    expect(floor).toBeLessThan(out.indexOf("react_native_post_install("));
    expect(out).toContain("installer.aggregate_targets");
  });

  it("is idempotent across repeated prebuilds", () => {
    const once = addPodDeploymentTargetFloor(PODFILE);
    expect(addPodDeploymentTargetFloor(once)).toBe(once);
  });

  it("names the missing anchor when the Expo Podfile changes", () => {
    expect(() =>
      addPodDeploymentTargetFloor("platform :ios, '16.0'\n"),
    ).toThrow(/react_native_post_install/);
  });
});
