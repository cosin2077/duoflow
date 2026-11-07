import { createId, type RemoteTask, type RunId } from "@web-assist/contracts";
import { describe, expect, it, vi } from "vitest";

import type { StoredRemoteTask } from "../../platform/storage/database";
import { recoverRemoteControlState, reportRecoveredRunTerminal } from "./recovery";

function task(taskId: string, action: RemoteTask["action"], conversationId: string): RemoteTask {
  return {
    v: 1,
    taskId,
    idempotencyKey: `key-${taskId}`,
    action,
    target: {
      clientId: "client",
      tabId: "7",
      host: "example.com",
      conversation: { mode: "id", id: conversationId },
    },
    input: { text: "继续", url: action === "tab.open_run" ? "https://example.com" : "" },
    resolvedClientId: "client",
    resolvedTabId: "7",
    resolvedConvId: conversationId,
    status: "running",
    blockedReason: "",
    claim: null,
    execution: {
      clientId: "client",
      tabId: "7",
      convId: conversationId,
      acceptedAt: 1,
      lastEventAt: 1,
      lastSequence: 1,
      lastEventHash: "hash",
    },
    result: "",
    error: "",
    createdAt: 1,
    updatedAt: 1,
    expiresAt: 60_000,
    finishedAt: null,
    claimToken: `claim-${taskId}`,
    executionToken: `exec-${taskId}`,
  };
}

function stored(task: RemoteTask, runId: RunId, executionStatus = "executing"): StoredRemoteTask {
  return {
    id: task.taskId,
    task,
    runId,
    createdTab: task.action === "tab.open_run",
    executionStatus: executionStatus as StoredRemoteTask["executionStatus"],
    receivedAt: 1,
    updatedAt: 1,
  };
}

describe("Remote Control recovery", () => {
  it("recovers every acceptance independently and reconciles completed runs", async () => {
    const completedConversation = createId("conversation");
    const activeConversation = createId("conversation");
    const completedRunId = createId("run");
    const activeRunId = createId("run");
    const records = [
      stored(task("completed", "agent.run", completedConversation), completedRunId),
      stored(task("active", "agent.run", activeConversation), activeRunId),
      stored(task("steer", "agent.steer", activeConversation), activeRunId),
    ];
    const refreshAcceptance = vi.fn(async () => undefined);
    const reportTerminal = vi.fn(async () => undefined);

    const failedTaskIds = await recoverRemoteControlState({
      listRecoverable: async () => records,
      prepareTarget: async (record) => record,
      recoverAcceptance: async (input) => {
        if (input.taskId === "active") throw new Error("temporary accept failure");
        return { ...input, executionToken: `renewed-${input.taskId}` };
      },
      refreshAcceptance,
      getRunForTask: async (record) => {
        if (!record.runId) throw new Error("fixture Run binding is missing");
        return {
          id: record.runId,
          status: record.runId === completedRunId ? "completed" : "running",
        };
      },
      resumeTask: async () => undefined,
      recoverActiveRun: async () => undefined,
      reportTerminal,
    });

    expect(refreshAcceptance).toHaveBeenCalledTimes(2);
    expect(reportTerminal).toHaveBeenCalledWith("completed", "completed", {});
    expect(reportTerminal).toHaveBeenCalledWith(
      "steer",
      "failed",
      expect.objectContaining({ error: expect.stringContaining("Worker") }),
    );
    expect(reportTerminal).not.toHaveBeenCalledWith("active", expect.anything(), expect.anything());
    expect(failedTaskIds).toEqual(["active"]);
  });

  it("bridges a recovered Run terminal only to the task bound to that exact Run", async () => {
    const conversationId = createId("conversation");
    const completedRunId = createId("run");
    const otherRunId = createId("run");
    const records = [
      stored(task("agent-task", "agent.run", conversationId), completedRunId),
      stored(task("other-task", "agent.run", conversationId), otherRunId),
      stored(task("tab-task", "tab.open_run", conversationId), completedRunId),
    ];
    const reportTerminal = vi.fn(async () => undefined);

    await reportRecoveredRunTerminal(
      { id: completedRunId, conversationId, status: "aborted" },
      { listRecoverable: async () => records, reportTerminal },
    );

    expect(reportTerminal).toHaveBeenCalledWith("agent-task", "cancelled", {});
    expect(reportTerminal).toHaveBeenCalledWith("tab-task", "cancelled", {});
    expect(reportTerminal).not.toHaveBeenCalledWith(
      "other-task",
      expect.anything(),
      expect.anything(),
    );
  });

  it.each(["agent.run", "tab.open_run"] as const)(
    "resumes a prepared %s Run after the Worker restarts",
    async (action) => {
      const conversationId = createId("conversation");
      const runId = createId("run");
      const record = stored(task(`resume-${action}`, action, conversationId), runId);
      const resumeTask = vi.fn(async () => undefined);
      const dependencies = {
        listRecoverable: async () => [record],
        prepareTarget: async (input: StoredRemoteTask) => input,
        recoverAcceptance: async (input: RemoteTask) => input,
        refreshAcceptance: async () => undefined,
        getRunForTask: async () => ({ id: runId, status: "created" as const }),
        reportTerminal: async () => undefined,
        resumeTask,
        recoverActiveRun: async () => undefined,
      };

      await recoverRemoteControlState(dependencies);

      expect(resumeTask).toHaveBeenCalledWith(record, record.task);
    },
  );

  it.each(["running", "waiting_model", "waiting_tool"] as const)(
    "delegates an active %s Remote Run to workflow recovery without restarting its draft",
    async (status) => {
      const conversationId = createId("conversation");
      const runId = createId("run");
      const record = stored(task(`active-${status}`, "agent.run", conversationId), runId);
      const resumeTask = vi.fn(async () => undefined);
      const recoverActiveRun = vi.fn(async () => undefined);

      await recoverRemoteControlState({
        listRecoverable: async () => [record],
        prepareTarget: async (input) => input,
        recoverAcceptance: async (input) => input,
        refreshAcceptance: async () => undefined,
        getRunForTask: async () => ({ id: runId, status }),
        resumeTask,
        recoverActiveRun,
        reportTerminal: async () => undefined,
      });

      expect(recoverActiveRun).toHaveBeenCalledWith(runId);
      expect(resumeTask).not.toHaveBeenCalled();
    },
  );

  it("finishes a partial durable preparation before re-accepting the claim", async () => {
    const conversationId = createId("conversation");
    const runId = createId("run");
    const partial = {
      ...stored(task("partial", "agent.run", conversationId), runId),
      runId: undefined,
      executionStatus: "claimed" as const,
    };
    partial.task = {
      ...partial.task,
      status: "claimed",
      resolvedTabId: "",
      resolvedConvId: "",
      execution: null,
      executionToken: undefined,
    };
    const prepared = {
      ...partial,
      runId,
      executionStatus: "prepared" as const,
      task: {
        ...partial.task,
        resolvedTabId: "7",
        resolvedConvId: conversationId,
      },
    };
    const lifecycle: string[] = [];

    await recoverRemoteControlState({
      listRecoverable: async () => [partial],
      prepareTarget: async () => {
        lifecycle.push("prepare");
        return prepared;
      },
      recoverAcceptance: async (input) => {
        lifecycle.push("accept");
        return { ...input, status: "dispatched", executionToken: "renewed" };
      },
      refreshAcceptance: async () => {
        lifecycle.push("persist-acceptance");
      },
      getRunForTask: async () => ({ id: runId, status: "created" }),
      resumeTask: async () => undefined,
      recoverActiveRun: async () => undefined,
      reportTerminal: async () => undefined,
    });

    expect(lifecycle).toEqual(["prepare", "accept", "persist-acceptance"]);
  });
});
