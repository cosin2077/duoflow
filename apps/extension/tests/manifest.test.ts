import { readFileSync } from "node:fs";
import { join } from "node:path";

import { PRODUCT_NAME } from "@web-assist/brand";
import { describe, expect, it } from "vitest";

import config from "../wxt.config";

describe("extension manifest", () => {
  it("declares the approved browser capabilities", () => {
    const manifest = config.manifest as Record<string, unknown>;

    expect(manifest.minimum_chrome_version).toBe("138");
    expect(manifest.permissions).toEqual(
      expect.arrayContaining([
        "debugger",
        "downloads",
        "identity",
        "scripting",
        "storage",
        "unlimitedStorage",
        "userScripts",
      ]),
    );
    expect(manifest.optional_permissions).toEqual(
      expect.arrayContaining(["bookmarks", "history", "nativeMessaging"]),
    );
    expect(manifest.optional_permissions).not.toContain("downloads");
    expect(manifest.host_permissions).toContain("<all_urls>");
    expect(manifest.key).toEqual(expect.any(String));
    expect((manifest.key as string).length).toBeGreaterThan(200);
    expect(manifest.web_accessible_resources).toEqual([
      {
        resources: ["icons/duoflow-logo.png"],
        matches: ["http://*/*", "https://*/*"],
      },
    ]);
    expect(manifest.content_security_policy).toEqual({
      extension_pages: "script-src 'self'; object-src 'self'",
    });
    expect(manifest.action).toEqual({
      default_title: PRODUCT_NAME,
      default_icon: {
        "16": "icons/icon-16.png",
        "32": "icons/icon-32.png",
      },
    });
    expect(manifest.side_panel).toEqual({ default_path: "sidepanel.html" });
    expect(manifest.action).not.toHaveProperty("default_popup");
  });

  it("gives every user-facing command a suggested key and a localized Chinese description", () => {
    const manifest = config.manifest as Record<string, unknown>;
    const commands = manifest.commands as Record<
      string,
      { suggested_key?: { default?: string; mac?: string }; description?: string }
    >;
    const zhCatalog = JSON.parse(
      readFileSync(join(import.meta.dirname, "../public/_locales/zh_CN/messages.json"), "utf8"),
    ) as Record<string, { message?: string }>;

    for (const name of ["_execute_action", "toggle-agent"]) {
      const command = commands[name];
      expect(command, `command ${name} should exist`).toBeDefined();
      expect(command?.suggested_key?.default).toMatch(/^Alt\+Shift\+\w$/u);
      expect(command?.suggested_key?.mac).toMatch(/^Command\+Shift\+\w$/u);
      expect(command?.description).toBeTruthy();
      const msgKey = command?.description?.match(/^__MSG_(.+)__$/u)?.[1];
      const resolvedDescription = msgKey ? zhCatalog[msgKey]?.message : command?.description;
      expect(resolvedDescription).toMatch(/\p{Script=Han}/u);
    }
  });

  it("opens the options page in a full tab [WA-053]", () => {
    const html = readFileSync(
      join(import.meta.dirname, "../entrypoints/options/index.html"),
      "utf8",
    );
    const meta = html.match(/<meta\s+name="manifest\.open_in_tab"\s+content="true"\s*\/?>/u);
    expect(meta, "options entrypoint must declare manifest.open_in_tab=true").not.toBeNull();
  });
});
