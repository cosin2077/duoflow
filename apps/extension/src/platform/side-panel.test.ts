import { describe, expect, it, vi } from "vitest";

import { configureSidePanel, openExtensionSurface } from "./side-panel";

describe("Side Panel integration", () => {
  it("registers toolbar clicks as the native Side Panel toggle", async () => {
    const setPanelBehavior = vi.fn(async () => undefined);

    await configureSidePanel({ setPanelBehavior });

    expect(setPanelBehavior).toHaveBeenCalledWith({ openPanelOnActionClick: true });
  });

  it("opens the current tab panel and falls back to Options when Chrome rejects it", async () => {
    const open = vi.fn(async () => {
      throw new Error("panel unavailable");
    });
    const openOptionsPage = vi.fn(async () => undefined);

    await openExtensionSurface({ open }, { openOptionsPage }, 17);

    expect(open).toHaveBeenCalledWith({ tabId: 17 });
    expect(openOptionsPage).toHaveBeenCalledOnce();
  });
});
