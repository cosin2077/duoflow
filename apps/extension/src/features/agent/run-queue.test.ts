import "fake-indexeddb/auto";

import {
  AgentRunSchema,
  ConversationIdSchema,
  createId,
  RuntimeTaskSchema,
} from "@duoflow/contracts";
import { afterEach, describe, expect, it } from "vitest";

import { DuoFlowDatabase } from "../../platform/storage/database";
import { RunQueueRepository } from "./run-queue";

const databases: DuoFlowDatabase[] = [];

function harness() {
  const database = new DuoFlowDatabase(`web-assist-queue-${crypto.randomUUID()}`);
  databases.push(database);
  return { database, queue: new RunQueueRepository(database, () => 100) };
}

async function seedRuntimeTask(
  database: DuoFlowDatabase,
  id: string,
  conversationId: ReturnType<typeof createId<"conversation">>,
  nextRunAt: number,
) {
  await database.runtimeTasks.put(
    RuntimeTaskSchema.parse({
      id,
      pluginId: "system",
      conversationId,
      schedule: { type: "interval", intervalMs: 1_000 },
      action: { type: "agent", instruction: "周期检查", trigger: "queue", allowSteer: false },
      misfire: "coalesce",
      enabled: true,
      nextRunAt,
      failureCount: 0,
      createdAt: 1,
      updatedAt: 1,
    }),
  );
}

afterEach(async () => {
  await Promise.all(databases.splice(0).map((database) => database.delete()));
});

describe("RunQueueRepository", () => {
  it("persists concurrent instructions in a stable order", async () => {
    const { queue } = harness();
    const conversationId = ConversationIdSchema.parse(createId("conversation"));

    await Promise.all([
      queue.enqueue(conversationId, "第一条"),
      queue.enqueue(conversationId, "第二条"),
      queue.enqueue(conversationId, "第三条"),
    ]);

    const listed = await queue.list(conversationId);
    expect(listed.map(({ content }) => content)).toEqual(["第一条", "第二条", "第三条"]);
    expect(listed.map(({ position }) => position)).toEqual([0, 1, 2]);
  });

  it("reuses a runtime queue admission for the same scheduled occurrence", async () => {
    const { queue, database } = harness();
    const conversationId = ConversationIdSchema.parse(createId("conversation"));
    const taskId = "task-stable";
    await seedRuntimeTask(database, taskId, conversationId, 10_000);
    const results = await Promise.all([
      queue.enqueueRuntimeOccurrence(conversationId, "检查页面", taskId, 10_000),
      queue.enqueueRuntimeOccurrence(conversationId, "重复检查页面", taskId, 10_000),
    ]);

    expect(results.filter(Boolean)).toHaveLength(1);
    await queue.takeNext(conversationId);
    await expect(
      queue.enqueueRuntimeOccurrence(conversationId, "重复检查页面", taskId, 10_000),
    ).resolves.toBe(false);
    await expect(queue.list(conversationId)).resolves.toEqual([]);
  });

  it("keeps separate scheduled occurrences of one interval task", async () => {
    const { queue, database } = harness();
    const conversationId = ConversationIdSchema.parse(createId("conversation"));
    const taskId = "task-periodic";
    await seedRuntimeTask(database, taskId, conversationId, 10_000);

    const first = await queue.enqueueRuntimeOccurrence(conversationId, "周期检查", taskId, 10_000);
    const second = await queue.enqueueRuntimeOccurrence(conversationId, "周期检查", taskId, 20_000);

    expect(first).toBe(true);
    expect(second).toBe(true);
    await expect(queue.list(conversationId)).resolves.toMatchObject([
      { content: "周期检查", position: 0 },
      { content: "周期检查", position: 1 },
    ]);
  });

  it("updates, removes, and reorders only the selected conversation", async () => {
    const { queue } = harness();
    const firstConversation = ConversationIdSchema.parse(createId("conversation"));
    const secondConversation = ConversationIdSchema.parse(createId("conversation"));
    const first = await queue.enqueue(firstConversation, "A");
    const second = await queue.enqueue(firstConversation, "B");
    const foreign = await queue.enqueue(secondConversation, "C");

    await queue.update(first.id, "A updated");
    await queue.reorder(firstConversation, [second.id, first.id]);
    await queue.remove(second.id);

    await expect(queue.list(firstConversation)).resolves.toMatchObject([
      { id: first.id, content: "A updated", position: 0 },
    ]);
    await expect(queue.list(secondConversation)).resolves.toMatchObject([
      { id: foreign.id, content: "C", position: 0 },
    ]);
  });

  it("strips and persists research mode when a queued prompt is edited", async () => {
    const { queue } = harness();
    const conversationId = ConversationIdSchema.parse(createId("conversation"));
    const instruction = await queue.enqueue(conversationId, "/research 比较浏览器 Agent 架构");

    expect(instruction).toMatchObject({
      content: "比较浏览器 Agent 架构",
      researchMode: true,
    });
    await expect(queue.update(instruction.id, "补充核对浏览器 API")).resolves.toMatchObject({
      content: "补充核对浏览器 API",
      researchMode: true,
    });
    await expect(queue.update(instruction.id, "改为普通任务", false)).resolves.toMatchObject({
      content: "改为普通任务",
      researchMode: false,
    });
    await expect(
      queue.update(instruction.id, "/research 比较安全模型", false),
    ).resolves.toMatchObject({ content: "比较安全模型", researchMode: true });
    await expect(queue.enqueue(conversationId, "/research")).resolves.toMatchObject({
      content: "请先询问我本次研究的主题，不要猜测。",
      researchMode: true,
    });
  });

  it("persists the attachments of a queued instruction", async () => {
    const { queue } = harness();
    const conversationId = ConversationIdSchema.parse(createId("conversation"));
    const artifactId = createId("artifact");

    const instruction = await queue.enqueue(conversationId, "结合截图检查", undefined, [
      artifactId,
    ]);

    expect(instruction).toMatchObject({ artifactIds: [artifactId] });
    await expect(queue.list(conversationId)).resolves.toMatchObject([
      { content: "结合截图检查", artifactIds: [artifactId] },
    ]);
  });

  it("keeps queued attachments when only the text is edited", async () => {
    const { queue } = harness();
    const conversationId = ConversationIdSchema.parse(createId("conversation"));
    const artifactId = createId("artifact");
    const instruction = await queue.enqueue(conversationId, "结合截图检查", undefined, [
      artifactId,
    ]);

    await expect(queue.update(instruction.id, "改为检查日志")).resolves.toMatchObject({
      content: "改为检查日志",
      artifactIds: [artifactId],
    });
  });

  it("takes one instruction atomically and compacts the remaining positions", async () => {
    const { queue } = harness();
    const conversationId = ConversationIdSchema.parse(createId("conversation"));
    const first = await queue.enqueue(conversationId, "A");
    await queue.enqueue(conversationId, "B");

    await expect(queue.takeNext(conversationId)).resolves.toMatchObject({ id: first.id });
    await expect(queue.list(conversationId)).resolves.toMatchObject([
      { content: "B", position: 0 },
    ]);
    await expect(
      queue.takeNext(ConversationIdSchema.parse(createId("conversation"))),
    ).resolves.toBeUndefined();
  });

  it("keeps a claimed instruction until the continuation confirms completion", async () => {
    const { queue } = harness();
    const conversationId = ConversationIdSchema.parse(createId("conversation"));
    const instruction = await queue.enqueue(conversationId, "恢复这条");

    const claim = await queue.claimNext(conversationId, "claim-1");
    expect(claim).toMatchObject({ instruction: { id: instruction.id }, claimId: "claim-1" });
    await expect(queue.list(conversationId)).resolves.toHaveLength(1);
    await expect(queue.claimNext(conversationId, "claim-2")).resolves.toBeUndefined();

    await queue.releaseClaim(conversationId, instruction.id, "claim-1");
    await expect(queue.claimNext(conversationId, "claim-2")).resolves.toMatchObject({
      instruction: { id: instruction.id },
      claimId: "claim-2",
    });
    await queue.completeClaim(conversationId, instruction.id, "claim-2");
    await expect(queue.list(conversationId)).resolves.toEqual([]);
  });

  it("reorders pending instructions while preserving a claimed instruction", async () => {
    const { queue } = harness();
    const conversationId = ConversationIdSchema.parse(createId("conversation"));
    const first = await queue.enqueue(conversationId, "first");
    const second = await queue.enqueue(conversationId, "second");
    const third = await queue.enqueue(conversationId, "third");
    await queue.claimNext(conversationId, "claim");

    const reordered = await queue.reorder(conversationId, [third.id, second.id]);
    expect(reordered.map(({ id }) => id)).toEqual([first.id, third.id, second.id]);
  });

  it("clears abandoned claims so a recovered worker can retry the queued item", async () => {
    const { queue } = harness();
    const conversationId = ConversationIdSchema.parse(createId("conversation"));
    const instruction = await queue.enqueue(conversationId, "重试这条");
    await queue.claimNext(conversationId, "abandoned");

    await queue.recoverClaims();

    await expect(queue.claimNext(conversationId, "recovered")).resolves.toMatchObject({
      instruction: { id: instruction.id },
      claimId: "recovered",
    });
  });

  it("keeps a claim owned by a persisted active run during worker recovery", async () => {
    const database = new DuoFlowDatabase(`web-assist-queue-${crypto.randomUUID()}`);
    databases.push(database);
    const queue = new RunQueueRepository(database, () => 100);
    const conversationId = ConversationIdSchema.parse(createId("conversation"));
    const runId = createId("run");
    const instruction = await queue.enqueue(conversationId, "正在执行");
    await queue.claimNext(conversationId, runId);
    await queue.bindClaim(conversationId, instruction.id, runId, runId);
    await database.runs.add(
      AgentRunSchema.parse({
        id: runId,
        sessionId: createId("session"),
        conversationId,
        mode: "guarded",
        status: "running",
        target: {
          tabId: 1,
          frameId: 0,
          documentId: "document-1",
          url: "https://example.test/",
        },
        revision: 1,
        eventSequence: 1,
        createdAt: 1,
        updatedAt: 1,
      }),
    );

    await queue.recoverClaims();

    await expect(queue.claimNext(conversationId, createId("run"))).resolves.toBeUndefined();
    await expect(queue.listPending(conversationId)).resolves.toEqual([]);
  });

  it("rejects duplicate identifiers without changing the queue collection", async () => {
    const { queue } = harness();
    const conversationId = ConversationIdSchema.parse(createId("conversation"));
    const first = await queue.enqueue(conversationId, "A");
    const second = await queue.enqueue(conversationId, "B");

    await expect(queue.reorder(conversationId, [first.id, first.id])).rejects.toThrow(
      "Queue order must contain every instruction exactly once",
    );

    const listed = await queue.list(conversationId);
    expect(listed.map(({ id }) => id)).toEqual([first.id, second.id]);
    expect(new Set(listed.map(({ id }) => id))).toHaveProperty("size", 2);
    expect(listed.map(({ position }) => position)).toEqual([0, 1]);
  });

  it.each(["aborted", "failed"] as const)(
    "completes a legacy claim owned by a persisted %s run during recovery instead of resurrecting it",
    async (terminalStatus) => {
      const { database, queue } = harness();
      const conversationId = ConversationIdSchema.parse(createId("conversation"));
      const runId = createId("run");
      const first = await queue.enqueue(conversationId, "已开始并中止的指令");
      const second = await queue.enqueue(conversationId, "尚未执行的后续指令");
      await queue.claimNext(conversationId, "legacy-claim");
      await queue.bindClaim(conversationId, first.id, "legacy-claim", runId);
      await database.runs.add(
        AgentRunSchema.parse({
          id: runId,
          sessionId: createId("session"),
          conversationId,
          mode: "guarded",
          status: terminalStatus,
          target: {
            tabId: 1,
            frameId: 0,
            documentId: "document-1",
            url: "https://example.test/",
          },
          revision: 2,
          eventSequence: 2,
          createdAt: 1,
          updatedAt: 2,
        }),
      );

      await queue.recoverClaims();

      await expect(queue.list(conversationId)).resolves.toMatchObject([
        { id: second.id, content: "尚未执行的后续指令", position: 0 },
      ]);
      await expect(database.queueClaims.get(conversationId)).resolves.toBeUndefined();
    },
  );
});
