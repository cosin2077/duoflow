import {
  openProduct,
  PRODUCT_DESCRIPTION,
  PRODUCT_NAME,
  PRODUCT_NAME_SHORT,
} from "@web-assist/brand";
import { defineConfig } from "wxt";
import { writeBuildInfo } from "./scripts/build-info.mjs";
import { WEB_ASSIST_VERSION } from "./src/version";

export default defineConfig({
  modules: ["@wxt-dev/module-react"],
  hooks: {
    // `wxt` (dev/serve) writes to `.output/chrome-mv3-dev` and rebuilds on every
    // change, so the hook must follow the resolved output directory instead of
    // the production default; otherwise dev fails with ENOENT on manifest.json.
    "build:done": async (wxt) => {
      await writeBuildInfo({ output: wxt.config.outDir });
    },
  },
  manifest: {
    default_locale: "en",
    name: PRODUCT_NAME,
    short_name: PRODUCT_NAME_SHORT,
    description: PRODUCT_DESCRIPTION,
    version: WEB_ASSIST_VERSION,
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
      "tabGroups",
      "tabs",
      "unlimitedStorage", // Dexie keeps agent traces/conversations past the 10MB local quota
      "userScripts",
      "webNavigation",
      "webRequest", // native HTTP observation (native-http-observer.ts)
      "clipboardWrite", // offscreen clipboard writes (features/clipboard/offscreen.ts)
    ],
    optional_permissions: ["bookmarks", "history", "nativeMessaging"],
    host_permissions: ["<all_urls>"],
    // The logo is only rendered by the in-page panel (ChatShell inside the
    // content-script shadow root), which runs on ordinary web pages. Keeping the
    // match list this narrow still allows any http(s) page to probe for the
    // extension, so it must stay the only exposed resource.
    web_accessible_resources: [
      {
        resources: ["icons/web-assist-logo.png"],
        matches: ["http://*/*", "https://*/*"],
      },
    ],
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
        description: openProduct(" 侧栏"),
      },
      "toggle-agent": {
        suggested_key: { default: "Alt+Shift+A", mac: "Command+Shift+S" },
        description: openProduct(" 侧栏（快捷）"),
      },
      "open-side-panel": {
        description: openProduct(" Side Panel"),
      },
    },
    side_panel: {
      default_path: "sidepanel.html",
    },
  },
});
