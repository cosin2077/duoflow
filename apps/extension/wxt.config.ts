import { copyFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { PRODUCT_NAME, PRODUCT_NAME_SHORT } from "@duoflow/brand";
import { defineConfig } from "wxt";
import { writeBuildInfo } from "./scripts/build-info.mjs";
import { DUOFLOW_VERSION } from "./src/version";

const IS_CWS_BUILD = process.env.DUOFLOW_CWS_BUILD === "1";

export default defineConfig({
  modules: ["@wxt-dev/module-react"],
  hooks: {
    // Predefined CJK encodings need both the source CMap and the Adobe UCS2 map.
    "build:publicAssets": async (wxt, files) => {
      const dir = join(wxt.config.root, "node_modules/pdfjs-dist/cmaps");
      for (const name of await readdir(dir)) {
        if (name === "LICENSE" || name.endsWith(".bcmap"))
          files.push({ absoluteSrc: join(dir, name), relativeDest: "pdf-cmaps/" + name });
      }
    },
    // `wxt` (dev/serve) writes to `.output/chrome-mv3-dev` and rebuilds on every
    // change, so the hook must follow the resolved output directory instead of
    // the production default; otherwise dev fails with ENOENT on manifest.json.
    "build:done": async (wxt) => {
      const output = wxt.config.outDir;
      await copyFile(new URL("../../LICENSE", import.meta.url), join(output, "LICENSE"));
      await copyFile(
        new URL("../../THIRD_PARTY_NOTICES.md", import.meta.url),
        join(output, "THIRD_PARTY_NOTICES.md"),
      );
      await writeBuildInfo({ output });
    },
  },
  manifest: {
    // Pinned 2048-bit RSA public key (SPKI DER base64) so unpacked installations
    // keep a stable extension ID (jckbjahfnkccjblakbdfcpbbdllbdoga) across directories
    // and upgrades, preserving chrome.storage and IndexedDB data.
    // Chrome Web Store rejects manifests with `key`, so omit it when DUOFLOW_CWS_BUILD=1.
    ...(IS_CWS_BUILD
      ? {}
      : {
          key: "MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAtRoJEaW72sftnKsD2h4e8ruu1j3zTADlU4iI/JSFdjHKWYwDPznOtaeksPnZ8cJE+Z2+0+kssFxl5oQ6iOePlJqWDdnrkb9DaXJho9boya1Pf5f7eYeyyyVVbndtPeRxBOL/CvmMNofH8dMa2qkocFerkS5JCY/b36ieKfPaSKDlW7F7K3gIoMndQ00L0Gll/fmMI1oXewtxlOXPdI5IarSF7W1PL+g82ocrR/TH5C1HyOXJx3UB+/BVw8uBJFQiXC7JWhEC8oSaBufybGXAl9+bw+iUrmXSKedy4SJiilLjtn9r3/7CXB0JhcneMzJ2gf5x0c6EFHdKexBobYaoUwIDAQAB",
        }),
    default_locale: "en",
    name: PRODUCT_NAME,
    short_name: PRODUCT_NAME_SHORT,
    description: "__MSG_extDescription__",
    version: DUOFLOW_VERSION,
    minimum_chrome_version: "138",
    // Every entry below is required at install time. Chrome refuses to grant
    // cookies/debugger/webRequest through permissions.request() from a service
    // worker without a user gesture, and the background worker registers its
    // webRequest listeners during startup, so moving them to
    // optional_permissions would break recording on the first page load.
    permissions: [
      "alarms",
      "contextMenus",
      "cookies", // cookie jar read/write for the page-context tools
      "debugger", // CDP transport for page control (src/features/page-control/cdp)
      "downloads",
      "identity",
      "notifications",
      "offscreen",
      "scripting",
      "sidePanel",
      "storage",
      "tabCapture", // dual-track video capture for Teach Agent recordings
      "tabGroups",
      "tabs",
      "unlimitedStorage", // Dexie keeps agent traces/conversations past the 10MB local quota
      "userScripts",
      "webNavigation",
      "webRequest", // native HTTP observation (native-http-observer.ts)
      "clipboardWrite", // offscreen clipboard writes (features/clipboard/offscreen.ts)
    ],
    optional_permissions: ["nativeMessaging"],
    host_permissions: ["<all_urls>"],
    // Written out explicitly (identical to the MV3 default) so the script
    // policy is auditable in review instead of implied by the platform.
    content_security_policy: {
      extension_pages: "script-src 'self'; object-src 'self'",
    },
    action: {
      default_title: PRODUCT_NAME,
      default_icon: {
        "16": "icons/icon-16.png",
        "32": "icons/icon-32.png",
      },
    },
    icons: {
      "16": "icons/icon-16.png",
      "32": "icons/icon-32.png",
      "48": "icons/icon-48.png",
      "128": "icons/icon-128.png",
    },
    commands: {
      _execute_action: {
        suggested_key: { default: "Alt+Shift+W", mac: "Command+Shift+Y" },
        description: "__MSG_cmdOpenSidePanel__",
      },
      "toggle-agent": {
        suggested_key: { default: "Alt+Shift+A", mac: "Command+Shift+S" },
        description: "__MSG_cmdToggleAgent__",
      },
      "open-side-panel": {
        description: "__MSG_cmdOpenSidePanelDirect__",
      },
    },
    side_panel: {
      default_path: "sidepanel.html",
    },
    storage: {
      managed_schema: "managed_schema.json",
    },
  },
});
