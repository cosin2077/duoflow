import { AgentRunSchema, createId } from "@web-assist/contracts";
import { describe, expect, it, vi } from "vitest";

import { createSidePanelBrowserActions } from "./side-panel-actions";

describe("side-panel-actions", () => {
  it("opens the page Agent on the active tab without toggling it", async () => {
    const sendMessage = vi.fn(async () => undefined);
    const actions = createSidePanelBrowserActions({
      tabs: {
        query: vi.fn(async () => [{ id: 7 }]),
        sendMessage,
        update: vi.fn(async () => undefined),
      },
      windows: { update: vi.fn(async () => undefined) },
    });

    await actions.openPageAgent();

    expect(sendMessage).toHaveBeenCalledWith(7, { type: "web-assist.shell.open" });
  });

  it("focuses the window and tab bound to a run", async () => {
    const updateTab = vi.fn(async () => undefined);
    const updateWindow = vi.fn(async () => undefined);
    const actions = createSidePanelBrowserActions({
      tabs: {
        query: vi.fn(async () => []),
        sendMessage: vi.fn(async () => undefined),
        update: updateTab,
      },
      windows: { update: updateWindow },
    });
    const run = AgentRunSchema.parse({
      id: createId("run"),
      sessionId: createId("session"),
      conversationId: createId("conversation"),
      mode: "autonomous",
      status: "paused",
      target: { tabId: 9, windowId: 4, frameId: 0 },
      revision: 1,
      eventSequence: 0,
      createdAt: 1,
      updatedAt: 1,
    });

    await actions.focusRunTarget(run);

    expect(updateWindow).toHaveBeenCalledWith(4, { focused: true });
    expect(updateTab).toHaveBeenCalledWith(9, { active: true });
  });
});
