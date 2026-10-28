import {
  AgentRunSchema,
  AgentSessionSnapshotSchema,
  CanonicalMessageSchema,
  ConversationSchema,
  createId,
} from "@web-assist/contracts";
import { describe, expect, it, vi } from "vitest";
import { snapshotTaskTitle } from "../../app/SidePanelApp";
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
  it("retains valid task titles when the snapshot list contains an invalid entry", async () => {
    const makeSnapshot = (message: string, goal?: string) => {
      const conversationId = createId("conversation");
      const run = AgentRunSchema.parse({
        id: createId("run"),
        sessionId: createId("session"),
        conversationId,
        mode: "guarded",
        status: "completed",
        revision: 1,
        eventSequence: 0,
        createdAt: 1,
        updatedAt: 1,
      });
      const user = CanonicalMessageSchema.parse({
        id: createId("message"),
        conversationId,
        role: "user",
        content: message,
        createdAt: 1,
        updatedAt: 1,
      });
      const conversation = ConversationSchema.parse({
        id: conversationId,
        title: "新对话",
        titleSource: "default",
        messageIds: [user.id],
        createdAt: 1,
        updatedAt: 1,
        revision: 1,
        ...(goal
          ? {
              agentStatus: {
                revision: 1,
                focus: "",
                todo: [],
                recent: [],
                counters: {},
                goal,
                updatedAt: 1,
              },
            }
          : {}),
      });
      return AgentSessionSnapshotSchema.parse({ run, conversation, messages: [user] });
    };
    const first = makeSnapshot("这段用户消息超过二十个字符，需要保留前二十个字符", "网页分析目标");
    const second = makeSnapshot("12345678901234567890后面的字不显示");
    const bad = { run: { id: "bad" } };
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.stubGlobal("chrome", {
      runtime: {
        sendMessage: async (request: { id: string }) => ({
          version: 1,
          id: request.id,
          ok: true,
          value: [first, bad, second],
        }),
      },
    });
    try {
      const snapshots = await createChromeAgentSource(7).list();
      expect(snapshots.map((item) => item.run.id)).toEqual([first.run.id, second.run.id]);
      expect(snapshots.map(snapshotTaskTitle)).toEqual(["网页分析目标", "12345678901234567890…"]);
      expect(warn).toHaveBeenCalledOnce();
      expect(JSON.stringify(warn.mock.calls)).not.toContain("bad");
    } finally {
      warn.mockRestore();
      vi.unstubAllGlobals();
    }
  });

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
