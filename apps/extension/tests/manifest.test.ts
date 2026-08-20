import { describe, expect, it } from "vitest";

import config from "../wxt.config";

describe("extension manifest", () => {
  it("declares the approved browser capabilities", () => {
    const manifest = config.manifest as Record<string, unknown>;

    expect(manifest.minimum_chrome_version).toBe("138");
    expect(manifest.permissions).toEqual(
      expect.arrayContaining([
        "debugger",
        "scripting",
        "storage",
        "unlimitedStorage",
        "userScripts",
      ]),
    );
    expect(manifest.optional_permissions).toEqual(
      expect.arrayContaining(["bookmarks", "downloads", "history", "nativeMessaging"]),
    );
    expect(manifest.host_permissions).toContain("<all_urls>");
  });
});
