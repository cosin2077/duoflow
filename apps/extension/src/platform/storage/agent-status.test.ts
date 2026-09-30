import "fake-indexeddb/auto";

import {
  AgentRunSchema,
  CanonicalMessageSchema,
  ConversationSchema,
  createId,
} from "@web-assist/contracts";
import { afterEach, describe, expect, it } from "vitest";

import { WebAssistDatabase } from "./database";
import { ConversationRepository } from "./repositories";

const databases: WebAssistDatabase[] = [];

function createDatabase() {
  const database = new WebAssistDatabase(`agent-status-${crypto.randomUUID()}`);
  databases.push(database);
  return database;
}

afterEach(async () => {
  await Promise.all(databases.splice(0).map((database) => database.delete()));
});

async function seed(database: WebAssistDatabase) {
  const conversationId = createId("conversation");
  const run = AgentRunSchema.parse({
    id: createId("run"),
    sessionId: createId("session"),
    conversationId,
    mode: "guarded",
    status: "paused",
    revision: 1,
    eventSequence: 1,
    createdAt: 1,
    updatedAt: 1,
  });
  const conversation = ConversationSchema.parse({
    id: conversationId,
    title: "状态测试",
    messageIds: [],
    createdAt: 1,
    updatedAt: 1,
    revision: 0,
  });
  await database.runs.put(run);
  await database.conversations.put(conversation);
  return { run, conversation };
}

describe("ConversationRepository agent status", () => {
  it("updates the run's conversation without accepting a model supplied conversation id", async () => {
    const database = createDatabase();
    const { run, conversation } = await seed(database);
    const taskCycleId = createId("message");
    const userMessage = CanonicalMessageSchema.parse({
      id: createId("message"),
      taskCycleId,
      conversationId: conversation.id,
      role: "user",
      content: "完成当前任务",
      createdAt: 2,
      updatedAt: 2,
    });
    await database.messages.put(userMessage);
    await database.conversations.put({
      ...conversation,
      messageIds: [userMessage.id],
    });
    const repository = new ConversationRepository(database, () => 20);

    const result = await repository.updateAgentStatus(run.id, {
      action: "merge",
      focus: "current task",
    });

    expect(result).toMatchObject({ ok: true, revision: 1 });
    await expect(database.conversations.get(conversation.id)).resolves.toMatchObject({
      id: conversation.id,
      revision: 1,
      agentStatus: {
        revision: 1,
        focus: "current task",
        taskCycleId,
        updatedAt: 20,
      },
    });
  });

  it("does not write when the expected notebook revision is stale", async () => {
    const database = createDatabase();
    const { run, conversation } = await seed(database);
    await database.conversations.put({
      ...conversation,
      agentStatus: {
        revision: 3,
        focus: "fresh",
        todo: [],
        recent: [],
        counters: {},
        taskCycleId: "",
        goal: "",
        completionCriteria: "",
        taskPhase: "",
        taskStatus: "running",
        evidenceRefs: [],
        verification: "not_checked",
        stopReason: "",
        updatedAt: 10,
      },
    });
    const repository = new ConversationRepository(database, () => 20);

    await expect(
      repository.updateAgentStatus(run.id, { focus: "stale", expected_revision: 2 }),
    ).resolves.toEqual({
      ok: false,
      code: "status_conflict",
      error: "状态记事本版本已变化（当前 3）",
      currentRevision: 3,
    });
    await expect(database.conversations.get(conversation.id)).resolves.toMatchObject({
      revision: 0,
      agentStatus: { revision: 3, focus: "fresh", updatedAt: 10 },
    });
  });

  it("rejects an already aborted status write before committing", async () => {
    const database = createDatabase();
    const { run, conversation } = await seed(database);
    const repository = new ConversationRepository(database, () => 20);
    const controller = new AbortController();
    controller.abort(new Error("user stopped"));

    await expect(
      repository.updateAgentStatus(run.id, { focus: "should not persist" }, controller.signal),
    ).rejects.toThrow("user stopped");
    const stored = await database.conversations.get(conversation.id);
    expect(stored).toMatchObject({ revision: 0 });
    expect(stored).not.toHaveProperty("agentStatus");
  });

  it("preserves a newer notebook when a stale aggregate is saved afterward", async () => {
    const database = createDatabase();
    const { run, conversation } = await seed(database);
    const repository = new ConversationRepository(database, () => 20);
    const staleAggregate = await repository.get(conversation.id);
    if (staleAggregate === undefined) throw new Error("Conversation fixture is missing");

    await expect(
      repository.updateAgentStatus(run.id, { focus: "写入后的状态" }),
    ).resolves.toMatchObject({ ok: true, revision: 1 });

    await repository.save(staleAggregate.conversation, staleAggregate.messages);

    await expect(database.conversations.get(conversation.id)).resolves.toMatchObject({
      revision: 1,
      agentStatus: { revision: 1, focus: "写入后的状态", updatedAt: 20 },
    });
  });
});
