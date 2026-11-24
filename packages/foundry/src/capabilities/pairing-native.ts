import type { CapabilityDefinition } from "../capability.js";
import { WEB_AND_MOBILE } from "./selectors.js";

/**
 * The mobile half of device pairing: the QR sign-in screen, its helpers, the
 * home-screen entry point and the camera plugin + dependency. Without a web
 * app nothing can generate or approve codes, so it needs both platforms.
 */
export const pairingNative: CapabilityDefinition = {
  id: "pairing.native",
  version: 1,
  description:
    "The Expo app's QR code sign-in screen, entry point and camera permission.",
  when: WEB_AND_MOBILE,
  requires: [{ target: "platform.web" }, { target: "platform.mobile" }],
  files: [
    "apps/expo/src/app/pair.tsx",
    "apps/expo/src/utils/pairing.test.ts",
    "apps/expo/src/utils/pairing.ts",
  ],
  regions: [
    {
      kind: "marker",
      file: "apps/expo/src/app/index.tsx",
      id: "pairing.native.entry",
    },
    {
      kind: "marker",
      file: "apps/expo/app.config.ts",
      id: "pairing.native.camera",
    },
    {
      kind: "json",
      file: "apps/expo/package.json",
      pointer: "/dependencies/expo-camera",
    },
  ],
};
