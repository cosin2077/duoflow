import "fake-indexeddb/auto";

import {
  AgentRunSchema,
  ConversationSchema,
  createId,
  type RunId,
  RuntimeTaskSchema,
} from "@web-assist/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";

import { WebAssistDatabase } from "../../platform/storage/database";
import { ConversationAutomationRepository } from "../../platform/storage/repositories";
import { AgentTaskExecutor } from "./agent-task-executor";

const databases: WebAssistDatabase[] = [];

async function setup(status: "created" | "running" | "completed", queued = false) {
  const database = new WebAssistDatabase(`web-assist-agent-task-${crypto.randomUUID()}`);
  databases.push(database);
  const conversationId = createId("conversation");
  const runId = createId("run");
  const queuedInstructionId = createId("queue");
  await database.conversations.put(
    ConversationSchema.parse({
      id: conversationId,
      title: "Task",
      messageIds: status === "created" ? [] : [createId("message")],
      createdAt: 1,
      updatedAt: 1,
      revision: 1,
    }),
  );
  await database.runs.put(
    AgentRunSchema.parse({
      id: runId,
      sessionId: createId("session"),
      conversationId,
      mode: "guarded",
      status,
      target: { tabId: 3, frameId: 0, documentId: "doc-1", url: "https://example.com/" },
      revision: 1,
      eventSequence: 1,
      createdAt: 1,
      updatedAt: 1,
    }),
  );
  if (queued) {
    await database.queuedInstructions.put({
      id: createId("queue"),
      conversationId,
      content: "already queued",
      artifactIds: [],
      position: 0,
      createdAt: 1,
      updatedAt: 1,
    });
  }
  const effects: string[] = [];
  const workflow = {
    async enqueueRuntimeInstruction(
      _runId: RunId,
      content: string,
      runtimeTaskId: string,
      scheduledAt: number,
    ) {
      effects.push(`runtime-queue:${runtimeTaskId}:${scheduledAt}:${content}`);
      return true;
    },
    async continueDraft(_runId: RunId, content: string) {
      effects.push(`run:${content}`);
      return { run: { id: _runId } };
    },
    steer(_runId: RunId, content: string) {
      effects.push(`steer:${content}`);
    },
    async waitForIdle(_runId: RunId) {},
    async stop(_runId: RunId) {},
  };
  return {
    database,
    conversationId,
    runId,
    queuedInstructionId,
    effects,
    workflow,
    executor: new AgentTaskExecutor(database, workflow),
  };
}

function task(
  conversationId: ReturnType<typeof createId<"conversation">>,
  trigger: "queue" | "run-if-idle" | "steer",
  allowSteer = false,
) {
  return RuntimeTaskSchema.parse({
    id: `task-${trigger}`,
    pluginId: "system",
    conversationId,
    schedule: { type: "once", runAt: 10_000 },
    action: { type: "agent", instruction: "检查页面", trigger, allowSteer },
    misfire: "coalesce",
    enabled: true,
    nextRunAt: 10_000,
    claim: {
      token: "claim-1",
      owner: "scheduler-1",
      scheduledAt: 10_000,
      claimedAt: 10_001,
      expiresAt: 40_001,
    },
    failureCount: 0,
    createdAt: 1,
    updatedAt: 1,
  });
}

afterEach(async () => {
  await Promise.all(databases.splice(0).map((database) => database.delete()));
});

describe("AgentTaskExecutor", () => {
  it("queues an instruction behind an active run", async () => {
    const { executor, conversationId, effects } = await setup("running");

    await expect(executor.execute(task(conversationId, "queue"))).resolves.toEqual({
      status: "deferred",
      mode: "queued",
    });
    expect(effects).toEqual(["runtime-queue:task-queue:10000:检查页面"]);
  });

  it("preserves queue admission when its claim is lost during persistence", async () => {
    const setupResult = await setup("running");
    let finishQueue: () => void = () => undefined;
    const queueing = new Promise<void>((resolve) => {
      finishQueue = resolve;
    });
    const enqueueInstruction = vi
      .spyOn(setupResult.workflow, "enqueueRuntimeInstruction")
      .mockImplementation(async () => {
        await queueing;
        return true;
      });
    const controller = new AbortController();

    const execution = setupResult.executor.execute(
      task(setupResult.conversationId, "queue"),
      controller.signal,
    );
    await vi.waitFor(() => expect(enqueueInstruction).toHaveBeenCalledOnce());
    controller.abort(new DOMException("claim lost", "AbortError"));
    finishQueue();

    await expect(execution).resolves.toEqual({ status: "deferred", mode: "claim-lost" });
    expect(enqueueInstruction).toHaveBeenCalledWith(
      setupResult.runId,
      "检查页面",
      "task-queue",
      10_000,
    );
  });

  it("does not reinsert a queued runtime instruction when this scheduler claim is lost", async () => {
    const setupResult = await setup("running");
    let finishQueue: () => void = () => undefined;
    const queueing = new Promise<void>((resolve) => {
      finishQueue = resolve;
    });
    const enqueueRuntimeInstruction = vi
      .spyOn(setupResult.workflow, "enqueueRuntimeInstruction")
      .mockImplementation(async () => {
        await queueing;
        return true;
      });
    const controller = new AbortController();

    const execution = setupResult.executor.execute(
      task(setupResult.conversationId, "queue"),
      controller.signal,
    );
    await vi.waitFor(() =>
      expect(enqueueRuntimeInstruction).toHaveBeenCalledWith(
        setupResult.runId,
        "检查页面",
        "task-queue",
        10_000,
      ),
    );
    controller.abort(new DOMException("claim lost", "AbortError"));
    finishQueue();

    await expect(execution).resolves.toEqual({ status: "deferred", mode: "claim-lost" });
    expect(enqueueRuntimeInstruction).toHaveBeenCalledOnce();
  });

  it("starts an idle conversation immediately", async () => {
    const { executor, conversationId, effects } = await setup("completed");

    await expect(executor.execute(task(conversationId, "queue"))).resolves.toEqual({
      status: "handled",
    });
    expect(effects).toEqual(["run:检查页面"]);
  });

  it("acknowledges an admitted occurrence after its queue item has been consumed", async () => {
    const { executor, conversationId, effects } = await setup("completed");
    const scheduled = task(conversationId, "queue");

    await expect(
      executor.execute({ ...scheduled, lastQueuedOccurrenceAt: 10_000 }),
    ).resolves.toEqual({ status: "deferred", mode: "queued" });
    expect(effects).toEqual([]);
  });

  it("waits for a newly started Agent run to reach its real terminal state", async () => {
    const setupResult = await setup("created");
    let finishRun: () => void = () => undefined;
    const terminal = new Promise<void>((resolve) => {
      finishRun = resolve;
    });
    const waitForIdle = vi.spyOn(setupResult.workflow, "waitForIdle").mockReturnValue(terminal);

    let settled = false;
    const execution = setupResult.executor
      .execute(task(setupResult.conversationId, "queue"))
      .finally(() => (settled = true));
    await Promise.resolve();
    expect(settled).toBe(false);

    await setupResult.database.runs.update(setupResult.runId, {
      status: "completed",
      updatedAt: 2,
    });
    finishRun();
    await expect(execution).resolves.toEqual({ status: "handled" });
    expect(waitForIdle).toHaveBeenCalledWith(setupResult.runId);
  });

  it("stops a run when its claim is lost while the run is being created", async () => {
    const setupResult = await setup("created");
    let finishStart: () => void = () => undefined;
    const starting = new Promise<void>((resolve) => {
      finishStart = resolve;
    });
    const continueDraft = vi
      .spyOn(setupResult.workflow, "continueDraft")
      .mockImplementation(async () => {
        await starting;
        return { run: { id: setupResult.runId } };
      });
    const stop = vi.spyOn(setupResult.workflow, "stop");
    const waitForIdle = vi.spyOn(setupResult.workflow, "waitForIdle");
    const controller = new AbortController();

    const execution = setupResult.executor.execute(
      task(setupResult.conversationId, "queue"),
      controller.signal,
    );
    await vi.waitFor(() => expect(continueDraft).toHaveBeenCalledOnce());
    controller.abort(new DOMException("claim lost", "AbortError"));
    finishStart();

    await expect(execution).resolves.toEqual({ status: "deferred", mode: "claim-lost" });
    expect(stop).toHaveBeenCalledWith(setupResult.runId, {
      kind: "programmatic",
      code: "CLAIM_LOST",
    });
    expect(waitForIdle).not.toHaveBeenCalled();
  });

  it.each(["queue", "run-if-idle", "steer"] as const)(
    "does not execute a %s runtime task while user automation is frozen",
    async (trigger) => {
      const setupResult = await setup(trigger === "steer" ? "running" : "completed");
      await new ConversationAutomationRepository(setupResult.database).freeze(
        setupResult.conversationId,
        "USER_STOPPED",
      );

      await expect(
        setupResult.executor.execute(
          task(setupResult.conversationId, trigger, trigger === "steer"),
        ),
      ).resolves.toEqual({ status: "deferred", mode: "busy", retryAfterMs: 5_000 });
      expect(setupResult.effects).toEqual([]);
    },
  );

  it("defers run-if-idle while a run or queued instruction exists", async () => {
    const active = await setup("running");
    const queued = await setup("completed", true);

    await expect(
      active.executor.execute(task(active.conversationId, "run-if-idle")),
    ).resolves.toEqual({ status: "deferred", mode: "busy", retryAfterMs: 5_000 });
    await expect(
      queued.executor.execute(task(queued.conversationId, "run-if-idle")),
    ).resolves.toEqual({ status: "deferred", mode: "busy", retryAfterMs: 5_000 });
    expect(active.effects).toEqual([]);
    expect(queued.effects).toEqual([]);
  });

  it("steers only an active run after schema-level explicit authorization", async () => {
    const { executor, conversationId, effects } = await setup("running");

    await expect(executor.execute(task(conversationId, "steer", true))).resolves.toEqual({
      status: "handled",
    });
    expect(effects).toEqual(["steer:检查页面"]);
  });
});
