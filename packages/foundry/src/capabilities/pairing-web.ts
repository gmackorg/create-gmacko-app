import type { CapabilityDefinition } from "../capability.js";
import { WEB_AND_MOBILE } from "./selectors.js";

/**
 * The web half of device pairing: the settings "Pair Mobile Device" panel
 * and its QR renderer. Without a mobile app it dead-ends, so it needs both
 * platforms. The /device approval page and the device-authorization plugin
 * stay with the web app (a CLI can still use the user-code flow).
 */
export const pairingWeb: CapabilityDefinition = {
  id: "pairing.web",
  version: 1,
  description:
    "The web app's Pair Mobile Device settings panel and its QR code renderer.",
  when: WEB_AND_MOBILE,
  requires: [{ target: "platform.web" }, { target: "platform.mobile" }],
  files: ["apps/web/src/components/settings/pair-device.tsx"],
  regions: [
    {
      kind: "marker",
      file: "apps/web/src/routes/settings.tsx",
      id: "pairing.web.import",
    },
    {
      kind: "marker",
      file: "apps/web/src/routes/settings.tsx",
      id: "pairing.web.section",
    },
    {
      kind: "json",
      file: "apps/web/package.json",
      pointer: "/dependencies/react-qr-code",
    },
  ],
};
