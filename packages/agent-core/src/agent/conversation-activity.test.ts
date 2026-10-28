import { AgentRunSchema, createId, RunIdSchema, SessionIdSchema } from "@web-assist/contracts";
import { describe, expect, it } from "vitest";

import {
  deriveConversationActivity,
  deriveRunConversationActivity,
  setConversationActivity,
} from "./conversation-activity";

describe("conversation activity", () => {
  it("projects one phase using stopping, explicit activity, compaction, streaming, and queue precedence", () => {
    expect(
      deriveConversationActivity(
        {
          streaming: true,
          activity: { phase: "tool", detail: "click_at", startedAt: 1_000 },
        },
        2_000,
      ),
    ).toEqual({
      phase: "tool",
      label: "执行工具",
      detail: "click_at",
      startedAt: 1_000,
      elapsedMs: 1_000,
      active: true,
    });
    expect(deriveConversationActivity({ compacting: true }, 2_000).phase).toBe("compacting");
    expect(deriveConversationActivity({ streaming: true }, 2_000).phase).toBe("streaming");
    expect(
      deriveConversationActivity(
        {
          activity: { phase: "approval", detail: "run_js", startedAt: 1_100 },
        },
        2_000,
      ),
    ).toMatchObject({
      phase: "approval",
      label: "等待授权",
      detail: "run_js",
      active: true,
    });
    expect(
      deriveConversationActivity(
        {
          stopping: true,
          streaming: true,
          activity: { phase: "tool", detail: "click_at", startedAt: 1_000 },
        },
        2_000,
      ),
    ).toMatchObject({ phase: "stopping", detail: "click_at", startedAt: 1_000 });
    expect(deriveConversationActivity({ queuedCount: 2 }, 2_000)).toMatchObject({
      phase: "queued",
      detail: "2 条待运行",
      active: true,
    });
    expect(deriveConversationActivity({}, 2_000)).toEqual({
      phase: "idle",
      label: "空闲",
      detail: "",
      startedAt: 0,
      elapsedMs: 0,
      active: false,
    });
  });

  it("keeps one start time for the whole run so the elapsed clock never jumps back", () => {
    const requesting = setConversationActivity(undefined, "requesting", "请求模型", 1_000);
    const waiting = setConversationActivity(requesting, "requesting", "等待首个响应", 1_500);
    const tool = setConversationActivity(waiting, "tool", "page_snapshot", 1_800);

    expect(waiting).toEqual({
      phase: "requesting",
      detail: "等待首个响应",
      startedAt: 1_000,
    });
    // Switching phases keeps the run's original start instead of restarting the timer.
    expect(tool).toEqual({ phase: "tool", detail: "page_snapshot", startedAt: 1_000 });
    expect(setConversationActivity(tool, "idle", "", 2_000)).toBeUndefined();
  });

  it("projects durable Chrome Run states and lets explicit activity retain richer detail", () => {
    const base = AgentRunSchema.parse({
      id: RunIdSchema.parse(createId("run")),
      sessionId: SessionIdSchema.parse(createId("session")),
      conversationId: createId("conversation"),
      mode: "guarded",
      status: "waiting_model",
      target: {
        tabId: 1,
        documentId: "document-1",
        url: "https://example.test/",
      },
      revision: 1,
      eventSequence: 1,
      createdAt: 1_000,
      updatedAt: 1_200,
    });

    expect(deriveRunConversationActivity(base, 0, 2_000)).toEqual({
      phase: "requesting",
      label: "请求模型",
      detail: "等待模型响应",
      startedAt: 1_200,
      elapsedMs: 800,
      active: true,
    });
    expect(
      deriveRunConversationActivity(
        AgentRunSchema.parse({
          ...base,
          status: "waiting_tool",
          activity: { phase: "tool", detail: "page_snapshot", startedAt: 1_300 },
        }),
        0,
        2_000,
      ),
    ).toMatchObject({ phase: "tool", detail: "page_snapshot", startedAt: 1_300 });
    expect(
      deriveRunConversationActivity(
        AgentRunSchema.parse({ ...base, status: "completed", activity: undefined }),
        0,
        2_000,
      ),
    ).toMatchObject({ phase: "completed", label: "已完成", active: false });
  });
});
