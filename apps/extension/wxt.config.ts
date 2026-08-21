import { defineConfig } from "wxt";

export default defineConfig({
  modules: ["@wxt-dev/module-react"],
  manifest: {
    name: "Web Assist",
    short_name: "Web Assist",
    description: "Browser-level AI agent for informed users.",
    version: "0.1.0",
    minimum_chrome_version: "138",
    permissions: [
      "alarms",
      "contextMenus",
      "debugger",
      "identity",
      "notifications",
      "scripting",
      "sidePanel",
      "storage",
      "tabGroups",
      "tabs",
      "unlimitedStorage",
      "userScripts",
      "webNavigation",
    ],
    optional_permissions: ["bookmarks", "downloads", "history", "nativeMessaging"],
    host_permissions: ["<all_urls>"],
    action: {
      default_title: "Web Assist",
    },
    side_panel: {
      default_path: "sidepanel.html",
    },
  },
});
