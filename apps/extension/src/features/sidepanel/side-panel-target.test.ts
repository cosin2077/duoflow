import { describe, expect, it, vi } from "vitest";
import { setRpcTargetTab, withRpcTarget } from "../../platform/messaging/client";
import { applySidePanelTarget } from "../agent/routes";
import { createChromeAgentSource } from "../agent/source";

const extensionId = "abcdefghijklmnopabcdefghijklmnop";
const panel = {
  id: extensionId,
  url: `chrome-extension://${extensionId}/sidepanel.html`,
  documentId: "doc",
};
const request = (params: unknown) => ({
  version: 1,
  id: "request_1",
  method: "agent.start",
  params,
});

describe("side panel tab targeting", () => {
  it("keeps requests bound to the selected task after browsing focus changes", async () => {
    const sendMessage = vi.fn(async (request: { id: string }) => ({
      version: 1,
      id: request.id,
      ok: true,
      value: undefined,
    }));
    vi.stubGlobal("chrome", { runtime: { sendMessage } });
    try {
      const task = createChromeAgentSource(7);
      setRpcTargetTab(11);
      await task.current();
      expect(sendMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          method: "agent.current",
          params: { targetTabId: 7 },
        }),
      );
    } finally {
      setRpcTargetTab(undefined);
      vi.unstubAllGlobals();
    }
  });

  it("binds a trusted tab-less panel request to the followed tab and strips the field", () => {
    const routed = applySidePanelTarget(
      request({ prompt: "hi", targetTabId: 7 }),
      panel,
      extensionId,
    );
    expect(routed.input).toMatchObject({ params: { prompt: "hi" } });
    expect((routed.input as { params: object }).params).not.toHaveProperty("targetTabId");
    expect(routed.sender).toMatchObject({ id: extensionId, tab: { id: 7 }, frameId: 0 });
    expect(routed.sender.url).toBeUndefined();
    expect(routed.sender.documentId).toBeUndefined();
  });

  it("binds a trusted side panel opened as a tab to the followed tab", () => {
    const tabbedPanel = { ...panel, tab: { id: 3 } };
    const routed = applySidePanelTarget(
      request({ prompt: "hi", targetTabId: 7 }),
      tabbedPanel,
      extensionId,
    );
    expect(routed.input).toMatchObject({ params: { prompt: "hi" } });
    expect((routed.input as { params: object }).params).not.toHaveProperty("targetTabId");
    expect(routed.sender).toMatchObject({ tab: { id: 7 }, frameId: 0 });
  });

  it("ignores targetTabId from content scripts and foreign senders", () => {
    const fromTab = { ...panel, url: "https://example.test/", tab: { id: 3 } };
    expect(applySidePanelTarget(request({ targetTabId: 7 }), fromTab, extensionId).sender).toBe(
      fromTab,
    );
    const otherExtensionPage = {
      ...panel,
      url: `chrome-extension://${extensionId}/options.html`,
      tab: { id: 3 },
    };
    expect(
      applySidePanelTarget(request({ targetTabId: 7 }), otherExtensionPage, extensionId).sender,
    ).toBe(otherExtensionPage);
    const foreign = { id: "other", url: "https://evil.test/" };
    expect(applySidePanelTarget(request({ targetTabId: 7 }), foreign, extensionId).sender).toBe(
      foreign,
    );
  });

  it("injects the followed tab only into agent RPCs with object params", () => {
    expect(withRpcTarget(request({ prompt: "x" }) as never, 5).params).toEqual({
      prompt: "x",
      targetTabId: 5,
    });
    expect(withRpcTarget({ ...request({}), method: "draft.get" } as never, 5).params).toEqual({});
    expect(
      withRpcTarget({ ...request({}), method: "agent.approval.view" } as never, 5).params,
    ).toEqual({});
    expect(withRpcTarget(request({}) as never, undefined).params).toEqual({});
  });
});
