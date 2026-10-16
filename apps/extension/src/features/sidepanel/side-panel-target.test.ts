import { describe, expect, it } from "vitest";
import { withRpcTarget } from "../../platform/messaging/client";
import { applySidePanelTarget } from "../agent/routes";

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

  it("ignores targetTabId from content scripts and foreign senders", () => {
    const fromTab = { ...panel, tab: { id: 3 } };
    expect(applySidePanelTarget(request({ targetTabId: 7 }), fromTab, extensionId).sender).toBe(
      fromTab,
    );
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
