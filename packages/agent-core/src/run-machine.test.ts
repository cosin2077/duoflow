import {
  type AgentRun,
  AgentRunSchema,
  createId,
  RunEventSchema,
  type RunEventType,
} from "@duoflow/contracts";
import { describe, expect, it } from "vitest";

import { classifyRecovery } from "./recovery";
import { RunTransitionError, transitionRun } from "./run-machine";

function createRun(
  status: "created" | "running" | "waiting_model" | "waiting_tool" | "paused" = "created",
) {
  const target =
    status === "running" || status === "waiting_model" || status === "waiting_tool"
      ? {
          tabId: 1,
          frameId: 0,
          documentId: "document-1",
          url: "https://example.test/",
        }
      : undefined;

  return AgentRunSchema.parse({
    id: createId("run"),
    sessionId: createId("session"),
    conversationId: createId("conversation"),
    mode: "guarded",
    status,
    ...(target ? { target } : {}),
    revision: 1,
    eventSequence: 0,
    createdAt: 10,
    updatedAt: 10,
  });
}

function createEvent(
  run: AgentRun,
  type: RunEventType,
  sequence = 1,
  payload: Record<string, unknown> = {},
) {
  return RunEventSchema.parse({
    id: createId("event"),
    runId: run.id,
    sequence,
    type,
    payload,
    createdAt: 20,
  });
}

describe("transitionRun", () => {
  it("starts a created run and advances its durable counters", () => {
    const run = createRun();
    const event = createEvent(run, "started");
    const target = AgentRunSchema.parse({
      ...run,
      target: {
        tabId: 1,
        frameId: 0,
        documentId: "document-1",
        url: "https://example.test/",
      },
    });

    expect(transitionRun(target, event)).toMatchObject({
      status: "running",
      revision: 2,
      eventSequence: 1,
      updatedAt: 20,
    });
    expect(run.status).toBe("created");
  });

  it("rejects an event with a skipped sequence", () => {
    const run = createRun("running");

    expect(() => transitionRun(run, createEvent(run, "model_requested", 2))).toThrow(
      RunTransitionError,
    );
  });

  it("rejects an event belonging to another run", () => {
    const run = createRun("running");
    const foreignEvent = RunEventSchema.parse({
      ...createEvent(run, "model_requested"),
      runId: createId("run"),
    });

    expect(() => transitionRun(run, foreignEvent)).toThrow("Run event belongs to another run");
  });

  it("rejects an illegal transition", () => {
    const run = createRun("paused");

    expect(() => transitionRun(run, createEvent(run, "model_requested"))).toThrow(
      "Cannot apply model_requested while run is paused",
    );
  });

  it("records a compaction request without changing the active run status", () => {
    const waiting = createRun("waiting_tool");
    const throughMessageId = createId("message");
    const requested = transitionRun(
      waiting,
      createEvent(waiting, "compaction_requested", 1, { throughMessageId }),
    );

    expect(requested).toMatchObject({ status: "waiting_tool", revision: 2, eventSequence: 1 });
  });

  it("keeps a parallel tool batch in waiting_tool while more calls remain", () => {
    const firstToolCallId = createId("tool");
    const secondToolCallId = createId("tool");
    const thirdToolCallId = createId("tool");
    const waiting = AgentRunSchema.parse({
      ...createRun("waiting_tool"),
      activeToolCallId: firstToolCallId,
      activeToolCallIds: [firstToolCallId, secondToolCallId],
    });
    const planned = transitionRun(
      waiting,
      createEvent(waiting, "tool_planned", 1, { toolCallId: thirdToolCallId, name: "web_search" }),
    );
    const committed = transitionRun(
      planned,
      createEvent(planned, "tool_committed", 2, { toolCallId: firstToolCallId, ok: true }),
    );
    const finalCommit = transitionRun(
      AgentRunSchema.parse({ ...committed, activeToolCallIds: [secondToolCallId] }),
      createEvent(committed, "tool_committed", 3, { toolCallId: secondToolCallId, ok: true }),
    );

    expect(planned.status).toBe("waiting_tool");
    expect(committed.status).toBe("waiting_tool");
    expect(finalCommit.status).toBe("running");
  });

  it("tracks the parallel tool batch itself, without caller bookkeeping", () => {
    const firstToolCallId = createId("tool");
    const secondToolCallId = createId("tool");
    const running = createRun("running");
    const firstPlanned = transitionRun(
      running,
      createEvent(running, "tool_planned", 1, { toolCallId: firstToolCallId, name: "web_search" }),
    );
    const secondPlanned = transitionRun(
      firstPlanned,
      createEvent(firstPlanned, "tool_planned", 2, {
        toolCallId: secondToolCallId,
        name: "web_search",
      }),
    );
    const firstCommitted = transitionRun(
      secondPlanned,
      createEvent(secondPlanned, "tool_committed", 3, { toolCallId: firstToolCallId, ok: true }),
    );

    expect(firstPlanned.activeToolCallIds).toEqual([firstToolCallId]);
    expect(secondPlanned.activeToolCallIds).toEqual([firstToolCallId, secondToolCallId]);
    expect(firstCommitted.activeToolCallIds).toEqual([secondToolCallId]);
    expect(firstCommitted.activeToolCallId).toBe(secondToolCallId);
    expect(firstCommitted.status).toBe("waiting_tool");

    const lastCommitted = transitionRun(
      firstCommitted,
      createEvent(firstCommitted, "tool_committed", 4, { toolCallId: secondToolCallId, ok: true }),
    );
    expect(lastCommitted.activeToolCallIds).toBeUndefined();
    expect(lastCommitted.activeToolCallId).toBeUndefined();
    expect(lastCommitted.status).toBe("running");
  });

  it("allows tool_committed to recover from waiting_document when navigation times out or fails", () => {
    const navToolId = createId("tool");
    const running = createRun("running");
    const dispatched = transitionRun(
      running,
      createEvent(running, "tool_dispatched", 1, { toolCallId: navToolId, name: "navigate" }),
    );
    const waiting = transitionRun(
      dispatched,
      createEvent(dispatched, "document_waiting", 2, { tabId: 5, navigationEpoch: 1 }),
    );
    expect(waiting.status).toBe("waiting_document");

    const committed = transitionRun(
      waiting,
      createEvent(waiting, "tool_committed", 3, { toolCallId: navToolId, ok: false }),
    );
    expect(committed.status).toBe("running");
    expect(committed.activeToolCallId).toBeUndefined();
    expect(committed.activeToolCallIds).toBeUndefined();
  });

  it("returns to waiting_tool when a waiting_document tool commits while another parallel tool is active", () => {
    const navToolId = createId("tool");
    const otherToolId = createId("tool");
    const running = createRun("running");
    const firstPlanned = transitionRun(
      running,
      createEvent(running, "tool_planned", 1, { toolCallId: navToolId, name: "navigate" }),
    );
    const secondPlanned = transitionRun(
      firstPlanned,
      createEvent(firstPlanned, "tool_planned", 2, { toolCallId: otherToolId, name: "web_search" }),
    );
    const waiting = transitionRun(
      secondPlanned,
      createEvent(secondPlanned, "document_waiting", 3, { tabId: 5, navigationEpoch: 1 }),
    );

    const committed = transitionRun(
      waiting,
      createEvent(waiting, "tool_committed", 4, { toolCallId: navToolId, ok: false }),
    );
    expect(committed.status).toBe("waiting_tool");
    expect(committed.activeToolCallIds).toEqual([otherToolId]);
  });

  it("atomically restores target or unbinds when tool_committed recovers a waiting_document run missing documentId", () => {
    const navToolId = createId("tool");
    const waitingWithoutDoc = AgentRunSchema.parse({
      ...createRun("running"),
      status: "waiting_document",
      activeToolCallId: navToolId,
      activeToolCallIds: [navToolId],
      target: { tabId: 5, frameId: 0, url: "https://slow.example/hang", navigationEpoch: 2 },
    });

    const restoredTarget = {
      tabId: 5,
      frameId: 0,
      documentId: "prior-doc",
      url: "https://origin.example/start",
      navigationEpoch: 2,
    };
    const recovered = transitionRun(
      waitingWithoutDoc,
      createEvent(waitingWithoutDoc, "tool_committed", 1, {
        toolCallId: navToolId,
        ok: false,
        target: restoredTarget,
      }),
    );
    expect(recovered.status).toBe("running");
    expect(recovered.target).toEqual(restoredTarget);

    const unbound = transitionRun(
      waitingWithoutDoc,
      createEvent(waitingWithoutDoc, "tool_committed", 1, {
        toolCallId: navToolId,
        ok: false,
        target: null,
      }),
    );
    expect(unbound.status).toBe("running");
    expect(unbound.contextScope).toBe("unbound");
    expect(unbound.target).toBeUndefined();
  });

  it("does not allow a completed run to resume", () => {
    const running = createRun("running");
    const completed = transitionRun(running, createEvent(running, "completed"));

    expect(() => transitionRun(completed, createEvent(completed, "resumed", 2))).toThrow(
      RunTransitionError,
    );
  });

  it("allows a completed run to expose and clear compaction activity without reopening it", () => {
    const running = createRun("running");
    const completed = transitionRun(running, createEvent(running, "completed"));
    const compacting = transitionRun(
      completed,
      createEvent(completed, "activity_changed", 2, {
        phase: "compacting",
        detail: "自动压缩历史",
      }),
    );
    const idle = transitionRun(
      compacting,
      createEvent(compacting, "activity_changed", 3, { phase: "idle", detail: "" }),
    );

    expect(compacting).toMatchObject({
      status: "completed",
      activity: { phase: "compacting", detail: "自动压缩历史" },
    });
    expect(idle).toMatchObject({ status: "completed" });
    expect(idle).not.toHaveProperty("activity");
    expect(() => transitionRun(idle, createEvent(idle, "resumed", 4))).toThrow(RunTransitionError);
  });

  it("allows failed and aborted runs to expose and clear compaction activity without reopening them", () => {
    for (const terminal of ["failed", "aborted"] as const) {
      const running = createRun("running");
      const settled = transitionRun(running, createEvent(running, terminal));
      const compacting = transitionRun(
        settled,
        createEvent(settled, "activity_changed", 2, {
          phase: "compacting",
          detail: "正在压缩上下文…",
        }),
      );
      const idle = transitionRun(
        compacting,
        createEvent(compacting, "activity_changed", 3, { phase: "idle", detail: "" }),
      );

      expect(compacting).toMatchObject({
        status: terminal,
        activity: { phase: "compacting", detail: "正在压缩上下文…" },
      });
      expect(idle).toMatchObject({ status: terminal });
      expect(idle).not.toHaveProperty("activity");
      expect(() => transitionRun(idle, createEvent(idle, "resumed", 4))).toThrow(
        RunTransitionError,
      );
    }
  });

  it("records and clears a task error on a terminal run without reopening it", () => {
    const running = createRun("running");
    const failed = transitionRun(running, createEvent(running, "failed"));
    const recorded = transitionRun(
      failed,
      createEvent(failed, "task_error_recorded", 2, {
        taskError: {
          message: "会话最终状态未确认保存",
          at: 20,
          retry: { kind: "save" },
        },
      }),
    );
    const cleared = transitionRun(recorded, createEvent(recorded, "task_error_cleared", 3));

    expect(recorded).toMatchObject({
      status: "failed",
      taskError: {
        message: "会话最终状态未确认保存",
        retry: { kind: "save" },
      },
      revision: 3,
      eventSequence: 2,
    });
    expect(cleared).toMatchObject({ status: "failed", revision: 4, eventSequence: 3 });
    expect(cleared).not.toHaveProperty("taskError");
  });

  it("preserves the active status while rebinding a manually refreshed document", () => {
    const run = createRun("waiting_model");
    const event = RunEventSchema.parse({
      ...createEvent(run, "document_rebound"),
      payload: {
        target: {
          tabId: 1,
          frameId: 0,
          documentId: "document-after-refresh",
          url: "https://example.test/refreshed",
        },
      },
    });

    expect(transitionRun(run, event)).toMatchObject({
      status: "waiting_model",
      target: { documentId: "document-after-refresh" },
    });
  });

  it("persists activity detail without resetting the same phase start time", () => {
    const run = createRun("waiting_model");
    const requesting = transitionRun(
      run,
      createEvent(run, "activity_changed", 1, {
        phase: "requesting",
        detail: "请求模型",
      }),
    );
    const waiting = transitionRun(
      requesting,
      RunEventSchema.parse({
        ...createEvent(requesting, "activity_changed", 2, {
          phase: "requesting",
          detail: "等待首个响应",
        }),
        createdAt: 30,
      }),
    );

    expect(waiting).toMatchObject({
      status: "waiting_model",
      activity: {
        phase: "requesting",
        detail: "等待首个响应",
        startedAt: 20,
      },
    });
  });

  it("publishes a transcript update without changing the waiting model state", () => {
    const run = createRun("waiting_model");

    expect(
      transitionRun(
        run,
        createEvent(run, "transcript_updated", 1, { messageId: createId("message") }),
      ),
    ).toMatchObject({
      status: "waiting_model",
      revision: 2,
      eventSequence: 1,
    });
  });

  it("clears persisted activity when an idle activity event arrives", () => {
    const run = AgentRunSchema.parse({
      ...createRun("running"),
      activity: { phase: "streaming", detail: "模型正在生成回复", startedAt: 10 },
    });

    expect(
      transitionRun(run, createEvent(run, "activity_changed", 1, { phase: "idle", detail: "" })),
    ).not.toHaveProperty("activity");
  });

  it("unbinds and rebinds a run via document_rebound", () => {
    const bound = createRun("running");
    const unbound = transitionRun(
      bound,
      createEvent(bound, "document_rebound", 1, { target: null }),
    );
    expect(unbound.contextScope).toBe("unbound");
    expect(unbound.target).toBeUndefined();

    const reboundTarget = {
      tabId: 9,
      frameId: 0,
      documentId: "document-9",
      url: "https://rebound.test/",
    };
    const rebound = transitionRun(
      unbound,
      createEvent(unbound, "document_rebound", 2, { target: reboundTarget }),
    );
    expect(rebound.contextScope).toBeUndefined();
    expect(rebound.target).toEqual(reboundTarget);
  });
});

describe("classifyRecovery", () => {
  it("does not replay a committed tool call", () => {
    expect(classifyRecovery({ status: "committed", replay: "never" })).toBe("skip");
  });

  it("retries a dispatched safe read", () => {
    expect(classifyRecovery({ status: "dispatched", replay: "safe" })).toBe("retry");
  });

  it("reconciles a dispatched page write", () => {
    expect(classifyRecovery({ status: "acknowledged", replay: "reconcile" })).toBe("reconcile");
  });

  it("marks an unreconciled external write uncertain", () => {
    expect(classifyRecovery({ status: "dispatched", replay: "never" })).toBe("uncertain");
  });
});
