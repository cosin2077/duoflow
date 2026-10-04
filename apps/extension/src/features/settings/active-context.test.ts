import { describe, expect, it, vi } from "vitest";

import { loadActiveSettingsContext } from "./active-context";

describe("loadActiveSettingsContext", () => {
  it("returns the active HTTP page host including a non-default port", async () => {
    const query = vi.fn(async () => [{ url: "https://docs.example.com:8443/guide?q=agent" }]);

    await expect(loadActiveSettingsContext({ query })).resolves.toEqual({
      siteKey: "docs.example.com:8443",
      siteOrigin: "https://docs.example.com:8443",
    });
    expect(query).toHaveBeenCalledWith({ active: true, lastFocusedWindow: true });
  });

  it("does not treat extension or restricted pages as a site scope", async () => {
    const query = vi.fn(async () => [{ url: "chrome-extension://extension-id/sidepanel.html" }]);

    await expect(loadActiveSettingsContext({ query })).resolves.toEqual({});
  });
});
