import {
  type AgentRun,
  AgentRunSchema,
  CanonicalMessageSchema,
  createId,
} from "@web-assist/contracts";
import { describe, expect, it } from "vitest";

import { derivePageAgentLauncherState, updateUnseenLauncherOutcomes } from "./page-agent-launcher";

function run(status: AgentRun["status"], activity?: AgentRun["activity"]): AgentRun {
  const now = Date.now();
  return AgentRunSchema.parse({
    id: createId("run"),
    sessionId: createId("session"),
    conversationId: createId("conversation"),
    mode: "guarded",
    status,
    target: {
      tabId: 1,
      windowId: 1,
      frameId: 0,
      documentId: "document",
      url: "https://example.test",
    },
    revision: 1,
    eventSequence: 1,
    createdAt: now,
    updatedAt: now,
    ...(activity === undefined ? {} : { activity }),
  });
}

describe("page agent launcher status", () => {
  it("shows pending input above running and recovery, and never reports asking as completion", () => {
    const r = run("completed");
    const user = CanonicalMessageSchema.parse({
      id: createId("message"),
      conversationId: r.conversationId,
      role: "user",
      content: "任务",
      createdAt: 1,
      updatedAt: 1,
    });
    const request = CanonicalMessageSchema.parse({
      id: createId("message"),
      conversationId: r.conversationId,
      role: "system",
      kind: "notice",
      noticeLevel: "info",
      content: "等待回复",
      createdAt: 2,
      updatedAt: 2,
      userInput: {
        id: createId("tool"),
        kind: "form",
        conversationId: r.conversationId,
        runId: r.id,
        taskCycleId: user.id,
        target: r.target,
        spec: { title: "选择", fields: [{ id: "name", type: "text", label: "姓名" }] },
        status: "pending",
        revision: 1,
      },
    });
    const sessions = [{ run: r, messages: [user, request] }];
    expect(
      derivePageAgentLauncherState([run("running")], "success", { sessions, pending: true }),
    ).toMatchObject({
      state: "paused",
      phase: "attention",
      label: "等待你回复",
      outcome: undefined,
      busy: false,
    });
    expect(derivePageAgentLauncherState([], "success", { sessions, approvals: 2 })).toMatchObject({
      label: "等待授权",
      approvals: 2,
    });
    expect(derivePageAgentLauncherState([], "success", { pending: true })).toMatchObject({
      state: "paused",
      label: "有任务被打断",
      outcome: undefined,
    });
    expect(
      updateUnseenLauncherOutcomes(
        new Map([[r.conversationId, "success"]]),
        [{ run: r, previousStatus: "running", awaitingInput: true }],
        new Set(),
      ),
    ).toEqual(new Map());
  });
  it("shows the highest-priority phase without exposing activity detail", () => {
    const state = derivePageAgentLauncherState([
      run("running", { phase: "streaming", detail: "generating", startedAt: 1 }),
      run("waiting_tool", { phase: "approval", detail: "private arguments", startedAt: 1 }),
    ]);

    expect(state).toMatchObject({ phase: "attention", label: "等待授权", outcome: undefined });
    expect(JSON.stringify(state)).not.toContain("private arguments");
  });

  it("uses upstream phase precedence and user-facing phase labels", () => {
    expect(
      derivePageAgentLauncherState([
        run("running", { phase: "tool", detail: "click_at", startedAt: 1 }),
        run("running", { phase: "stopping", detail: "cancel", startedAt: 1 }),
      ]),
    ).toMatchObject({ phase: "stopping", label: "停止中" });
    expect(
      derivePageAgentLauncherState([
        run("running", { phase: "streaming", detail: "生成回复", startedAt: 1 }),
        run("running", { phase: "compacting", detail: "上下文", startedAt: 1 }),
      ]),
    ).toMatchObject({ phase: "organizing", label: "压缩上下文" });
    expect(
      derivePageAgentLauncherState([
        run("waiting_model", { phase: "requesting", detail: "模型", startedAt: 1 }),
      ]),
    ).toMatchObject({ phase: "waiting", label: "等待响应" });
    expect(
      derivePageAgentLauncherState([
        run("running", { phase: "steering", detail: "private judge details", startedAt: 1 }),
      ]),
    ).toMatchObject({ phase: "steering", label: "自动续跑判断" });
  });

  it("keeps failures above success and does not treat an aborted run as completed", () => {
    expect(derivePageAgentLauncherState([], "success")).toMatchObject({
      phase: "idle",
      label: "已完成",
      outcome: "success",
    });
    expect(derivePageAgentLauncherState([], "error").label).toBe("执行失败");
    expect(derivePageAgentLauncherState([run("aborted")])).toMatchObject({
      phase: "idle",
      label: "",
      outcome: undefined,
    });
  });

  it("keeps unseen terminal results until viewed or superseded by a new run", () => {
    const completed = run("completed");
    const unseen = updateUnseenLauncherOutcomes(
      new Map(),
      [{ run: completed, previousStatus: "running" }],
      new Set(),
    );
    expect(unseen.get(completed.conversationId)).toBe("success");

    const viewed = updateUnseenLauncherOutcomes(unseen, [], new Set([completed.conversationId]));
    expect(viewed.has(completed.conversationId)).toBe(false);

    const retry = run("running");
    const superseded = updateUnseenLauncherOutcomes(
      unseen,
      [{ run: { ...retry, conversationId: completed.conversationId } }],
      new Set(),
    );
    expect(superseded.has(completed.conversationId)).toBe(false);
  });

  it("does not preserve user-aborted runs as unread successes", () => {
    const aborted = run("aborted");
    expect(
      updateUnseenLauncherOutcomes(
        new Map(),
        [{ run: aborted, previousStatus: "running" }],
        new Set(),
      ),
    ).toEqual(new Map());
  });

  it("retains failed outcomes until that conversation is viewed", () => {
    const failed = run("failed");
    const unseen = updateUnseenLauncherOutcomes(
      new Map(),
      [{ run: failed, previousStatus: "waiting_tool" }],
      new Set(),
    );
    expect(unseen.get(failed.conversationId)).toBe("error");
  });
});
