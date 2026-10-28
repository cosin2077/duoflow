import { defineConfig } from "wxt";
import { WEB_ASSIST_VERSION } from "./src/version";

export default defineConfig({
  modules: ["@wxt-dev/module-react"],
  manifest: {
    name: "Web Assist",
    short_name: "Web Assist",
    description: "Browser-level AI agent for informed users.",
    version: WEB_ASSIST_VERSION,
    minimum_chrome_version: "138",
    permissions: [
      "alarms",
      "contextMenus",
      "cookies",
      "debugger",
      "downloads",
      "identity",
      "notifications",
      "offscreen",
      "scripting",
      "sidePanel",
      "storage",
      "tabGroups",
      "tabs",
      "unlimitedStorage",
      "userScripts",
      "webNavigation",
      "webRequest",
      "clipboardWrite",
    ],
    optional_permissions: ["bookmarks", "history", "nativeMessaging"],
    host_permissions: ["<all_urls>"],
    web_accessible_resources: [
      {
        resources: ["icons/web-assist-logo.png"],
        matches: ["<all_urls>"],
      },
    ],
    action: {
      default_title: "Web Assist",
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
      "_execute_action": {
        suggested_key: { default: "Alt+Shift+W", mac: "Command+Shift+Y" },
        description: "打开 Web Assist 侧栏",
      },
      "toggle-agent": {
        suggested_key: { default: "Alt+Shift+A", mac: "Command+Shift+S" },
        description: "打开或关闭页面 Web Assist",
      },
      "open-side-panel": {
        description: "打开 Web Assist Side Panel",
      },
    },
    side_panel: {
      default_path: "sidepanel.html",
    },
  },
});
