import type { RemoteTask } from "@duoflow/contracts";
import { describe, expect, it, vi } from "vitest";

import { RemoteTaskExecutor } from "./executor";

function task(action: RemoteTask["action"]): RemoteTask {
  return {
    v: 1,
    taskId: "remote-task-1",
    idempotencyKey: "task-key",
    action,
    target: {
      clientId: "extension-1",
      tabId: "7",
      host: "example.com",
      conversation: { mode: "id", id: "conversation-1" },
    },
    input: {
      text: action === "tab.open_run" ? "调研" : "继续",
      url: action === "tab.open_run" ? "https://example.com" : "",
    },
    resolvedClientId: "extension-1",
    resolvedTabId: "7",
    resolvedConvId: "conversation-1",
    status: "dispatched",
    blockedReason: "",
    claim: null,
    execution: {
      clientId: "extension-1",
      tabId: "7",
      convId: "conversation-1",
      acceptedAt: 1,
      lastEventAt: 1,
      lastSequence: 0,
      lastEventHash: "",
    },
    result: "",
    error: "",
    createdAt: 1,
    updatedAt: 1,
    expiresAt: 10_000,
    finishedAt: null,
    claimToken: "claim-1",
    executionToken: "exec-1",
  };
}

function dependencies() {
  return {
    run: vi.fn(async () => undefined),
    steer: vi.fn(async () => undefined),
    openRun: vi.fn<() => Promise<{ status: "completed" | "failed" | "closed" | "cancelled" }>>(
      async () => ({ status: "completed" }),
    ),
    claimExecution: vi.fn(async () => true),
    completeExecution: vi.fn(async () => undefined),
    failExecution: vi.fn(async () => undefined),
    cancelExecution: vi.fn(async () => undefined),
  };
}

describe("RemoteTaskExecutor", () => {
  it("runs a claimed task exactly once across duplicate deliveries", async () => {
    const deps = dependencies();
    deps.claimExecution.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    const executor = new RemoteTaskExecutor(deps);
    const input = task("agent.run");

    await executor.execute(input);
    await executor.execute(input);

    expect(deps.run).toHaveBeenCalledTimes(1);
    expect(deps.run).toHaveBeenCalledWith(input, expect.any(AbortSignal));
  });

  it("routes agent.steer through the resolved task context", async () => {
    const deps = dependencies();
    const executor = new RemoteTaskExecutor(deps);
    const input = task("agent.steer");

    await executor.execute(input);

    expect(deps.steer).toHaveBeenCalledWith(input, expect.any(AbortSignal));
    expect(deps.completeExecution).toHaveBeenCalledWith(input.taskId);
  });

  it("delegates tab.open_run to durable native tab dispatch", async () => {
    const deps = dependencies();
    const executor = new RemoteTaskExecutor(deps);
    const input = task("tab.open_run");

    await executor.execute(input);

    expect(deps.openRun).toHaveBeenCalledWith(
      input.taskId,
      { url: "https://example.com", instruction: "调研", closeOnDone: true },
      expect.any(AbortSignal),
    );
  });

  it("runs an already handed-off tab.open_run without opening another Tab", async () => {
    const deps = dependencies();
    const executor = new RemoteTaskExecutor(deps);
    const input = { ...task("tab.open_run"), openTabPrepared: true };

    await executor.execute(input);

    expect(deps.run).toHaveBeenCalledWith(input, expect.any(AbortSignal));
    expect(deps.openRun).not.toHaveBeenCalled();
    expect(deps.completeExecution).toHaveBeenCalledWith(input.taskId);
  });

  it.each(["failed", "closed"] as const)("reports a %s child as remote failure", async (status) => {
    const deps = dependencies();
    deps.openRun.mockResolvedValue({ status });
    const executor = new RemoteTaskExecutor(deps);

    await executor.execute(task("tab.open_run"));

    expect(deps.failExecution).toHaveBeenCalledWith(
      "remote-task-1",
      expect.stringContaining(status),
    );
  });

  it("reports an aborted execution as remote cancellation", async () => {
    const deps = dependencies();
    const controller = new AbortController();
    controller.abort();
    const executor = new RemoteTaskExecutor(deps);

    await executor.execute(task("agent.run"), controller.signal);

    expect(deps.cancelExecution).toHaveBeenCalledWith("remote-task-1");
  });

  it("propagates a local durable terminal write failure", async () => {
    const deps = dependencies();
    deps.completeExecution.mockRejectedValue(new Error("IndexedDB transaction failed"));
    const executor = new RemoteTaskExecutor(deps);

    await expect(executor.execute(task("agent.run"))).rejects.toThrow(
      "IndexedDB transaction failed",
    );
  });

  it("surfaces plain-object domainError messages instead of a generic failure string", async () => {
    const deps = dependencies();
    deps.run.mockRejectedValue({
      code: "INVALID_CONFIGURATION",
      message: "The conversation already has an active run",
    });
    const executor = new RemoteTaskExecutor(deps);

    await executor.execute(task("agent.run"));

    expect(deps.failExecution).toHaveBeenCalledWith(
      "remote-task-1",
      "The conversation already has an active run",
    );
  });
});
