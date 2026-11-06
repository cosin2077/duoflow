import "fake-indexeddb/auto";

import { createId, type RuntimeTask, RuntimeTaskSchema } from "@web-assist/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";

import { WebAssistDatabase } from "../../platform/storage/database";
import { RuntimeTaskRepository } from "../../platform/storage/repositories";
import { RUNTIME_TASK_ALARM, RuntimeScheduler, type RuntimeTaskOutcome } from "./scheduler";

const databases: WebAssistDatabase[] = [];

function setup(nowInput = 10_000) {
  let now = nowInput;
  const database = new WebAssistDatabase(`web-assist-scheduler-${crypto.randomUUID()}`);
  databases.push(database);
  const repository = new RuntimeTaskRepository(database, () => now);
  const alarms = {
    create: vi.fn(async (_name: string, _info: { when: number }) => undefined),
    clear: vi.fn(async (_name: string) => true),
  };
  const execute = vi.fn<(task: RuntimeTask, signal: AbortSignal) => Promise<RuntimeTaskOutcome>>(
    async () => ({ status: "handled" }),
  );
  const onError = vi.fn();
  const scheduler = new RuntimeScheduler({
    repository,
    alarms,
    execute,
    owner: "worker-a",
    now: () => now,
    claimTtlMs: 1_000,
    onError,
  });
  return {
    database,
    repository,
    alarms,
    execute,
    onError,
    scheduler,
    setNow: (value: number) => (now = value),
  };
}

function task(overrides: Partial<RuntimeTask> = {}) {
  return RuntimeTaskSchema.parse({
    id: "task-1",
    pluginId: "system",
    schedule: { type: "once", runAt: 10_000 },
    action: { type: "event", event: "document.ready" },
    misfire: "coalesce",
    enabled: true,
    nextRunAt: 10_000,
    failureCount: 0,
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  });
}

afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(databases.splice(0).map((database) => database.delete()));
});

describe("RuntimeScheduler", () => {
  it("normalizes a delay task and arms the nearest persistent Chrome alarm", async () => {
    const { scheduler, alarms } = setup();

    const scheduled = await scheduler.schedule({
      id: "delay-task",
      pluginId: "system",
      schedule: { type: "delay", delayMs: 5_000 },
      action: { type: "event", event: "document.ready" },
    });

    expect(scheduled.nextRunAt).toBe(15_000);
    expect(alarms.create).toHaveBeenLastCalledWith(RUNTIME_TASK_ALARM, { when: 15_000 });
  });

  it("rejects a duplicate explicit task id without replacing the original task", async () => {
    const { scheduler, repository } = setup();
    const definition = {
      id: "stable-task",
      pluginId: "system",
      schedule: { type: "once" as const, runAt: 10_000 },
      action: { type: "event" as const, event: "document.ready" },
    };
    await scheduler.schedule(definition);

    await expect(
      scheduler.schedule({
        ...definition,
        action: { type: "event", event: "document.changed" },
      }),
    ).rejects.toThrow("Runtime Task 已存在: stable-task");
    await expect(repository.get(definition.id)).resolves.toMatchObject({
      action: { event: "document.ready" },
    });
  });

  it("disables and re-enables a persisted task while re-arming its alarm", async () => {
    const { scheduler, repository, alarms, setNow } = setup();
    await repository.put(
      task({ schedule: { type: "interval", intervalMs: 5_000 }, nextRunAt: null, enabled: false }),
    );

    await expect(scheduler.setEnabled("task-1", true)).resolves.toMatchObject({
      enabled: true,
      nextRunAt: 15_000,
    });
    expect(alarms.create).toHaveBeenLastCalledWith(RUNTIME_TASK_ALARM, { when: 15_000 });

    setNow(11_000);
    await expect(scheduler.setEnabled("task-1", false)).resolves.toMatchObject({
      enabled: false,
      nextRunAt: 15_000,
    });
    expect(alarms.clear).toHaveBeenLastCalledWith(RUNTIME_TASK_ALARM);
  });

  it("executes a due once task exactly once and disables it", async () => {
    const { repository, scheduler, execute } = setup();
    await repository.put(task());

    await Promise.all([
      scheduler.handleAlarm(RUNTIME_TASK_ALARM),
      scheduler.handleAlarm(RUNTIME_TASK_ALARM),
    ]);

    expect(execute).toHaveBeenCalledOnce();
    await expect(repository.get("task-1")).resolves.toMatchObject({
      enabled: false,
      nextRunAt: null,
      lastStatus: "completed",
    });
  });

  it("lets a restarted worker reclaim a due task only after the abandoned claim expires", async () => {
    const { repository, alarms, execute, setNow } = setup();
    await repository.put(task());
    const abandoned = await repository.claimDue("task-1", "worker-before-crash", 10_000, 1_000);
    expect(abandoned?.claim).toMatchObject({ owner: "worker-before-crash", expiresAt: 11_000 });

    const restarted = new RuntimeScheduler({
      repository,
      alarms,
      execute,
      owner: "worker-after-restart",
      now: () => 10_999,
      claimTtlMs: 1_000,
    });
    await restarted.start();
    await restarted.handleAlarm(RUNTIME_TASK_ALARM);
    expect(execute).not.toHaveBeenCalled();

    setNow(11_001);
    const recovered = new RuntimeScheduler({
      repository,
      alarms,
      execute,
      owner: "worker-after-claim-expiry",
      now: () => 11_001,
      claimTtlMs: 1_000,
    });
    await recovered.start();
    await recovered.handleAlarm(RUNTIME_TASK_ALARM);

    expect(execute).toHaveBeenCalledOnce();
    await expect(repository.get("task-1")).resolves.toMatchObject({
      enabled: false,
      claim: undefined,
      lastStatus: "completed",
    });
  });

  it("starts due tasks from different conversations without global serialization", async () => {
    const { repository, scheduler, execute } = setup();
    execute.mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
      return { status: "handled" };
    });
    await repository.put(task({ id: "task-a", conversationId: createId("conversation") }));
    await repository.put(task({ id: "task-b", conversationId: createId("conversation") }));

    const alarm = scheduler.handleAlarm(RUNTIME_TASK_ALARM);
    await vi.waitFor(() => expect(execute).toHaveBeenCalled());
    try {
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(execute).toHaveBeenCalledTimes(2);
    } finally {
      await alarm;
    }
  });

  it("aborts an in-flight task when it is cancelled", async () => {
    const { repository, scheduler, execute } = setup();
    let signal: AbortSignal | undefined;
    let release: () => void = () => undefined;
    execute.mockImplementation(
      (_current, currentSignal) =>
        new Promise((resolve) => {
          signal = currentSignal;
          release = () => resolve({ status: "handled" });
        }),
    );
    await repository.put(task());

    const alarm = scheduler.handleAlarm(RUNTIME_TASK_ALARM);
    await vi.waitFor(() => expect(signal).toBeDefined());
    try {
      await expect(scheduler.cancel("task-1")).resolves.toBe(true);
      expect(signal?.aborted).toBe(true);
    } finally {
      release();
      await alarm;
    }
  });

  it("skips a stale interval occurrence and advances to the first future boundary", async () => {
    const { repository, scheduler, execute } = setup(15_500);
    await repository.put(
      task({
        schedule: { type: "interval", intervalMs: 1_000 },
        misfire: "skip",
        nextRunAt: 10_000,
      }),
    );

    await scheduler.handleAlarm(RUNTIME_TASK_ALARM);

    expect(execute).not.toHaveBeenCalled();
    await expect(repository.get("task-1")).resolves.toMatchObject({
      enabled: true,
      nextRunAt: 16_000,
      lastStatus: "skipped",
    });
  });

  it("retries failures with exponential backoff without losing the task", async () => {
    const { repository, scheduler, execute } = setup();
    execute.mockResolvedValueOnce({ status: "failed", error: new Error("temporary") });
    await repository.put(task());

    await scheduler.handleAlarm(RUNTIME_TASK_ALARM);

    await expect(repository.get("task-1")).resolves.toMatchObject({
      enabled: true,
      nextRunAt: 11_000,
      failureCount: 1,
      lastStatus: "failed",
      lastError: "temporary",
    });
  });

  it("advances a failed interval task to its next interval instead of retrying the occurrence", async () => {
    const { repository, scheduler, execute } = setup();
    execute.mockResolvedValueOnce({ status: "failed", error: new Error("temporary") });
    await repository.put(
      task({ schedule: { type: "interval", intervalMs: 5_000 }, nextRunAt: 10_000 }),
    );

    await scheduler.handleAlarm(RUNTIME_TASK_ALARM);

    await expect(repository.get("task-1")).resolves.toMatchObject({
      enabled: true,
      nextRunAt: 15_000,
      failureCount: 1,
      lastStatus: "failed",
    });
  });

  it("aborts execution and refuses completion when claim renewal is lost", async () => {
    const { repository, scheduler, execute } = setup();
    await repository.put(task());
    vi.spyOn(repository, "renewClaim").mockResolvedValue(false);
    execute.mockImplementation(
      (_task, signal) =>
        new Promise((resolve) => {
          signal.addEventListener(
            "abort",
            () => resolve({ status: "deferred", mode: "claim-lost" }),
            { once: true },
          );
        }),
    );

    const alarm = scheduler.handleAlarm(RUNTIME_TASK_ALARM);
    await alarm;

    expect(execute.mock.calls[0]?.[1]?.aborted).toBe(true);
    await expect(repository.get("task-1")).resolves.toMatchObject({
      enabled: true,
      lastStatus: "running",
    });
  });

  it("waits for an in-flight renewal before committing the execution result", async () => {
    const { repository, scheduler, execute } = setup();
    await repository.put(task());
    let finishExecution: (outcome: RuntimeTaskOutcome) => void = () => undefined;
    let finishRenewal: (renewed: boolean) => void = () => undefined;
    let renewalStarted: () => void = () => undefined;
    const started = new Promise<void>((resolve) => {
      renewalStarted = resolve;
    });
    vi.spyOn(repository, "renewClaim").mockImplementation(
      () =>
        new Promise<boolean>((resolve) => {
          finishRenewal = resolve;
          renewalStarted();
        }),
    );
    execute.mockImplementation(
      () =>
        new Promise<RuntimeTaskOutcome>((resolve) => {
          finishExecution = resolve;
        }),
    );

    let settled = false;
    const alarm = scheduler.handleAlarm(RUNTIME_TASK_ALARM).finally(() => (settled = true));
    await started;
    finishExecution({ status: "handled" });
    await Promise.resolve();
    expect(settled).toBe(false);
    finishRenewal(false);
    await alarm;

    await expect(repository.get("task-1")).resolves.toMatchObject({ lastStatus: "running" });
  });

  it("reports execution errors through the scheduler error hook", async () => {
    const { repository, scheduler, execute, onError } = setup();
    const failure = new Error("runtime failed");
    execute.mockRejectedValueOnce(failure);
    await repository.put(task());

    await scheduler.handleAlarm(RUNTIME_TASK_ALARM);

    expect(onError).toHaveBeenCalledWith(
      failure,
      expect.objectContaining({ id: "task-1" }),
      "execute",
    );
  });

  it("defers run-if-idle work while busy without incrementing failures", async () => {
    const { repository, scheduler, execute } = setup();
    execute.mockResolvedValueOnce({ status: "deferred", retryAfterMs: 7_000 });
    await repository.put(task());

    await scheduler.handleAlarm(RUNTIME_TASK_ALARM);

    await expect(repository.get("task-1")).resolves.toMatchObject({
      nextRunAt: 17_000,
      failureCount: 0,
      lastStatus: "deferred",
    });
  });

  it("cancels a task and clears the shared alarm when no enabled work remains", async () => {
    const { repository, scheduler, alarms } = setup();
    await repository.put(task());

    await expect(scheduler.cancel("task-1")).resolves.toBe(true);

    expect(alarms.clear).toHaveBeenLastCalledWith(RUNTIME_TASK_ALARM);
    await expect(repository.get("task-1")).resolves.toBeUndefined();
  });
});
