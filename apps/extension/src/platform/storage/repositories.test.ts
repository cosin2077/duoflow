import { PRODUCT_NAME } from "@duoflow/brand";
import "fake-indexeddb/auto";

import {
  AgentRunSchema,
  ArtifactIdSchema,
  CanonicalMessageSchema,
  ConversationSchema,
  createId,
  ProviderProfileSchema,
  RuntimeTaskSchema,
} from "@duoflow/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { registerSettingsRoutes } from "../../features/settings/routes";
import { RpcRouter } from "../messaging/router";
import { DuoFlowDatabase, type StoredArtifact } from "./database";
import {
  ArtifactRepository,
  ConversationAutomationRepository,
  ConversationRepository,
  RemoteControlTaskRepository,
  RunRepository,
  RuntimeTaskRepository,
  SubAgentRunRepository,
} from "./repositories";
import { extensionsRevision, SettingsStore, type TrustedStorageArea } from "./settings";

const databases: DuoFlowDatabase[] = [];

function createDatabase() {
  const database = new DuoFlowDatabase(`web-assist-repository-${crypto.randomUUID()}`);
  databases.push(database);
  return database;
}

function makeRun(updatedAt: number) {
  return AgentRunSchema.parse({
    id: createId("run"),
    sessionId: createId("session"),
    conversationId: createId("conversation"),
    mode: "guarded",
    status: "paused",
    revision: 1,
    eventSequence: 1,
    createdAt: updatedAt,
    updatedAt,
  });
}

function makeRemoteTask(taskId: string, executionToken = "exec-old") {
  return {
    v: 1 as const,
    taskId,
    idempotencyKey: "remote-key",
    action: "agent.run" as const,
    target: {
      clientId: "client-1",
      tabId: "7",
      host: "example.com",
      conversation: { mode: "id" as const, id: "conversation-1" },
    },
    input: { text: "继续", url: "" },
    resolvedClientId: "client-1",
    resolvedTabId: "7",
    resolvedConvId: "conversation-1",
    status: "dispatched" as const,
    blockedReason: "",
    claim: null,
    execution: {
      clientId: "client-1",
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
    expiresAt: 60_000,
    finishedAt: null,
    claimToken: "claim-1",
    executionToken,
  };
}

async function persistAcceptedRemoteTask(
  repository: RemoteControlTaskRepository,
  task: ReturnType<typeof makeRemoteTask>,
) {
  await repository.prepare(
    { ...task, status: "claimed" as const, executionToken: undefined },
    createId("run"),
    false,
  );
  await repository.receive(task);
}

describe("ConversationAutomationRepository", () => {
  it("persists a user freeze and clears it without retaining stop metadata", async () => {
    const database = createDatabase();
    const conversationId = createId("conversation");
    const repository = new ConversationAutomationRepository(database, () => 10);

    await repository.freeze(conversationId, "USER_STOPPED");

    await expect(
      new ConversationAutomationRepository(database, () => 20).get(conversationId),
    ).resolves.toMatchObject({
      conversationId,
      frozen: true,
      stopCode: "USER_STOPPED",
      frozenAt: 10,
    });
    await repository.clear(conversationId);
    await expect(repository.get(conversationId)).resolves.toEqual({
      conversationId,
      frozen: false,
      updatedAt: 10,
    });
  });
});

function createStorageArea(initial: Record<string, unknown> = {}): TrustedStorageArea & {
  accessLevels: chrome.storage.AccessLevel[];
  values: Record<string, unknown>;
} {
  const values = { ...initial };
  const accessLevels: chrome.storage.AccessLevel[] = [];

  return {
    accessLevels,
    values,
    async get(key) {
      return key in values ? { [key]: values[key] } : {};
    },
    async set(items) {
      Object.assign(values, items);
    },
    async remove(key) {
      delete values[key];
    },
    async setAccessLevel({ accessLevel }) {
      accessLevels.push(accessLevel);
    },
  };
}

afterEach(async () => {
  await Promise.all(databases.splice(0).map((database) => database.delete()));
});

describe("storage repositories", () => {
  it("keeps an executing remote task claimed after a duplicate pull", async () => {
    const database = createDatabase();
    const repository = new RemoteControlTaskRepository(database);
    const task = makeRemoteTask("remote-task-1");
    await persistAcceptedRemoteTask(repository, task);
    expect(await repository.claimExecution(task.taskId)).toBe(true);
    await repository.receive(task);

    expect(await repository.claimExecution(task.taskId)).toBe(false);
    expect((await database.remoteTasks.get(task.taskId))?.executionStatus).toBe("executing");
  });

  it("persists a bounded navigation recovery intent and clears it after resume", async () => {
    const database = createDatabase();
    const repository = new RemoteControlTaskRepository(database);
    const task = makeRemoteTask("remote-task-navigation");
    await persistAcceptedRemoteTask(repository, task);
    await repository.claimExecution(task.taskId);
    const intent = {
      kind: "navigate" as const,
      url: "https://next.example/path",
      expiresAt: 120_000,
    };

    await repository.setNavigationIntent(task.taskId, intent);
    await expect(database.remoteTasks.get(task.taskId)).resolves.toMatchObject({
      navigationIntent: intent,
      executionStatus: "executing",
    });

    await repository.setNavigationIntent(task.taskId, undefined);
    await expect(database.remoteTasks.get(task.taskId)).resolves.toMatchObject({
      executionStatus: "executing",
      navigationIntent: undefined,
    });
  });

  it("persists the prepared Run binding before Remote acceptance and keeps it on commit", async () => {
    const database = createDatabase();
    const repository = new RemoteControlTaskRepository(database);
    const task = makeRemoteTask("remote-task-prepared");
    const runId = createId("run");
    const preparedTask = { ...task, status: "claimed" as const, executionToken: undefined };
    await repository.prepare(preparedTask, runId, true);

    await expect(database.remoteTasks.get(task.taskId)).resolves.toMatchObject({
      runId,
      createdTab: true,
      executionStatus: "prepared",
    });

    await repository.receive(task);
    await expect(database.remoteTasks.get(task.taskId)).resolves.toMatchObject({
      runId,
      createdTab: true,
      executionStatus: "received",
      task,
    });
  });

  it("lists a durable claim with a partially prepared Tab for Worker recovery", async () => {
    const database = createDatabase();
    const repository = new RemoteControlTaskRepository(database);
    const claimed = {
      ...makeRemoteTask("remote-task-partial"),
      status: "claimed" as const,
      resolvedTabId: "",
      resolvedConvId: "",
      execution: null,
      executionToken: undefined,
    };

    await repository.receiveClaim(claimed);
    await repository.savePreparedTab(claimed.taskId, 17, true);

    await expect(repository.listRecoverable()).resolves.toEqual([
      expect.objectContaining({
        id: claimed.taskId,
        tabId: 17,
        createdTab: true,
        executionStatus: "claimed",
      }),
    ]);
  });

  it("refreshes a recovered acceptance and fences every pending terminal Outbox record", async () => {
    const database = createDatabase();
    const repository = new RemoteControlTaskRepository(database, () => 20_000);
    const task = makeRemoteTask("remote-task-recovered");
    await persistAcceptedRemoteTask(repository, task);
    await repository.claimExecution(task.taskId);
    await repository.recordTerminal(
      task.taskId,
      task.executionToken,
      "completed",
      {},
      "terminal-key",
    );

    const refreshed = {
      ...task,
      status: "running" as const,
      executionToken: "exec-new",
      updatedAt: 20_000,
    };
    await repository.refreshAcceptance(refreshed);

    await expect(repository.listRecoverable()).resolves.toEqual([
      expect.objectContaining({ id: task.taskId, executionStatus: "reported", task: refreshed }),
    ]);
    await expect(database.remoteOutbox.get("terminal-key")).resolves.toMatchObject({
      taskId: task.taskId,
      executionToken: "exec-new",
      sequence: 2,
    });
    await repository.acknowledgeTerminal("terminal-key");
    await expect(repository.listRecoverable()).resolves.toEqual([]);
  });

  it("keeps one durable terminal when completion and cancellation race", async () => {
    const database = createDatabase();
    const repository = new RemoteControlTaskRepository(database, () => 20_000);
    const task = makeRemoteTask("remote-task-terminal-race");
    await persistAcceptedRemoteTask(repository, task);
    await repository.claimExecution(task.taskId);

    await Promise.all([
      repository.recordTerminal(
        task.taskId,
        task.executionToken,
        "completed",
        { result: "done" },
        "completed-terminal",
      ),
      repository.recordTerminal(
        task.taskId,
        task.executionToken,
        "cancelled",
        {},
        "cancelled-terminal",
      ),
    ]);

    await expect(database.remoteOutbox.toArray()).resolves.toEqual([
      expect.objectContaining({ taskId: task.taskId, sequence: 2 }),
    ]);
  });

  it("allocates heartbeat and terminal sequences from one durable counter", async () => {
    const database = createDatabase();
    const repository = new RemoteControlTaskRepository(database, () => 20_000);
    const task = makeRemoteTask("remote-task-heartbeat-sequence");
    await persistAcceptedRemoteTask(repository, task);
    await repository.claimExecution(task.taskId);

    await expect(repository.allocateSequence(task.taskId, 0)).resolves.toBe(1);
    await expect(repository.allocateSequence(task.taskId, 1)).resolves.toBe(2);
    await repository.recordTerminal(
      task.taskId,
      task.executionToken,
      "completed",
      {},
      "heartbeat-terminal",
    );

    await expect(database.remoteOutbox.get("heartbeat-terminal")).resolves.toMatchObject({
      sequence: 3,
    });
  });

  it("does not allocate a heartbeat after a terminal Outbox record is durable", async () => {
    const database = createDatabase();
    const repository = new RemoteControlTaskRepository(database, () => 20_000);
    const task = makeRemoteTask("remote-task-terminal-fence");
    await persistAcceptedRemoteTask(repository, task);
    await repository.claimExecution(task.taskId);
    await repository.recordTerminal(
      task.taskId,
      task.executionToken,
      "completed",
      {},
      "terminal-fence",
    );

    await expect(repository.allocateSequence(task.taskId, 1)).rejects.toThrow("already terminal");
    await expect(database.remoteOutbox.get("terminal-fence")).resolves.toMatchObject({
      sequence: 2,
      type: "completed",
    });
  });

  it("claims a due runtime task once inside an IndexedDB transaction", async () => {
    const database = createDatabase();
    const repository = new RuntimeTaskRepository(database, () => 10_000);
    const task = RuntimeTaskSchema.parse({
      id: "task-due",
      pluginId: "system",
      schedule: { type: "once", runAt: 10_000 },
      action: { type: "event", event: "document.ready" },
      misfire: "coalesce",
      enabled: true,
      nextRunAt: 10_000,
      failureCount: 0,
      createdAt: 1,
      updatedAt: 1,
    });
    await repository.put(task);

    const first = await repository.claimDue("task-due", "owner-a", 10_000, 5_000);
    const second = await repository.claimDue("task-due", "owner-b", 10_000, 5_000);

    expect(first?.claim?.owner).toBe("owner-a");
    expect(second).toBeUndefined();
  });

  it("creates an explicit runtime task atomically instead of replacing an existing task", async () => {
    const database = createDatabase();
    const repository = new RuntimeTaskRepository(database, () => 10_000);
    const original = RuntimeTaskSchema.parse({
      id: "task-stable",
      pluginId: "system",
      schedule: { type: "once", runAt: 10_000 },
      action: { type: "event", event: "document.ready" },
      misfire: "coalesce",
      enabled: true,
      nextRunAt: 10_000,
      failureCount: 0,
      createdAt: 1,
      updatedAt: 1,
    });
    await repository.add(original);

    await expect(
      repository.add({
        ...original,
        action: { type: "event", event: "document.changed" },
      }),
    ).rejects.toThrow();
    await expect(repository.get(original.id)).resolves.toEqual(original);
  });

  it("renews only the current runtime task claim", async () => {
    let now = 10_000;
    const database = createDatabase();
    const repository = new RuntimeTaskRepository(database, () => now);
    const task = RuntimeTaskSchema.parse({
      id: "task-renew",
      pluginId: "system",
      schedule: { type: "once", runAt: 10_000 },
      action: { type: "event", event: "document.ready" },
      misfire: "coalesce",
      enabled: true,
      nextRunAt: 10_000,
      failureCount: 0,
      createdAt: 1,
      updatedAt: 1,
    });
    await repository.put(task);
    const claimed = await repository.claimDue(task.id, "owner-a", 10_000, 1_000);
    now = 10_500;

    await expect(repository.renewClaim(task.id, "stale-token", 2_000)).resolves.toBe(false);
    await expect(repository.renewClaim(task.id, claimed?.claim?.token ?? "", 2_000)).resolves.toBe(
      true,
    );
    await expect(repository.get(task.id)).resolves.toMatchObject({
      claim: { owner: "owner-a", expiresAt: 12_500 },
    });
  });

  it("reclaims a task after an expired claim and rejects stale completion", async () => {
    let now = 10_000;
    const database = createDatabase();
    const repository = new RuntimeTaskRepository(database, () => now);
    const task = RuntimeTaskSchema.parse({
      id: "task-recover",
      pluginId: "system",
      schedule: { type: "once", runAt: 10_000 },
      action: { type: "event", event: "document.ready" },
      misfire: "coalesce",
      enabled: true,
      nextRunAt: 10_000,
      failureCount: 0,
      createdAt: 1,
      updatedAt: 1,
    });
    await repository.put(task);
    const first = await repository.claimDue("task-recover", "owner-a", 10_000, 1_000);
    now = 12_000;
    const recovered = await repository.claimDue("task-recover", "owner-b", 10_000, 1_000);

    expect(recovered?.claim?.owner).toBe("owner-b");
    await expect(
      repository.complete("task-recover", first?.claim?.token ?? "", { lastStatus: "completed" }),
    ).resolves.toBe(false);
    await expect(
      repository.complete("task-recover", recovered?.claim?.token ?? "", {
        lastStatus: "completed",
        nextRunAt: null,
        enabled: false,
      }),
    ).resolves.toBe(true);
  });

  it("includes terminal runtime tasks without a next run in diagnostics", async () => {
    const database = createDatabase();
    const repository = new RuntimeTaskRepository(database);
    const terminal = RuntimeTaskSchema.parse({
      id: "task-terminal",
      pluginId: "system",
      schedule: { type: "once", runAt: 10_000 },
      action: { type: "event", event: "document.ready" },
      misfire: "coalesce",
      enabled: false,
      nextRunAt: null,
      failureCount: 0,
      lastStatus: "completed",
      createdAt: 1,
      updatedAt: 20,
    });
    const pending = RuntimeTaskSchema.parse({
      ...terminal,
      id: "task-pending",
      enabled: true,
      nextRunAt: 30_000,
      lastStatus: "pending",
      updatedAt: 10,
    });
    await database.runtimeTasks.bulkPut([terminal, pending]);

    await expect(repository.list()).resolves.toEqual([terminal, pending]);
  });

  it("lists runs from most recently updated to oldest", async () => {
    const repository = new RunRepository(createDatabase());
    const older = makeRun(10);
    const newer = makeRun(20);

    await repository.save(older);
    await repository.save(newer);

    expect((await repository.list()).map((run) => run.id)).toEqual([newer.id, older.id]);
  });

  it("persists sub-agent transcripts under a stable parent tool-call identity", async () => {
    let now = 20;
    const database = createDatabase();
    const repository = new SubAgentRunRepository(database, () => now);
    const ownerConversationId = createId("conversation");
    const transcriptConversationId = createId("conversation");
    const input = {
      ownerConversationId,
      parentRunId: createId("run"),
      toolCallId: createId("tool"),
      runId: createId("run"),
      sessionId: createId("session"),
      task: "Research the page",
      status: "running" as const,
      stopReason: "",
      summary: "",
      artifactRefs: [],
      messages: [
        CanonicalMessageSchema.parse({
          id: createId("message"),
          conversationId: transcriptConversationId,
          role: "user",
          content: "Research the page",
          createdAt: 10,
          updatedAt: 10,
        }),
      ],
      startedAt: 10,
    };

    const created = await repository.save(input);
    now = 15;
    const completed = await repository.save({ ...input, status: "completed", summary: "Done" });

    expect(completed).toMatchObject({
      id: created.id,
      ownerConversationId,
      toolCallId: input.toolCallId,
      startedAt: 10,
      updatedAt: 21,
      summary: "Done",
    });
    await expect(repository.get(ownerConversationId, input.toolCallId)).resolves.toEqual(completed);
    await expect(repository.list(ownerConversationId)).resolves.toEqual([completed]);
  });

  it("rejects invalid run snapshots before they reach IndexedDB", async () => {
    const database = createDatabase();
    const repository = new RunRepository(database);

    await expect(repository.save({ ...makeRun(10), status: "unknown" })).rejects.toThrow();
    expect(await database.runs.count()).toBe(0);
  });

  it("saves a conversation and its messages as one aggregate", async () => {
    const database = createDatabase();
    const repository = new ConversationRepository(database);
    const conversationId = createId("conversation");
    const message = CanonicalMessageSchema.parse({
      id: createId("message"),
      conversationId,
      role: "user",
      content: "Inspect this page",
      createdAt: 10,
      updatedAt: 10,
    });
    const conversation = ConversationSchema.parse({
      id: conversationId,
      title: "Page inspection",
      messageIds: [message.id],
      createdAt: 10,
      updatedAt: 10,
      revision: 1,
    });

    await repository.save(conversation, [message]);

    await expect(repository.get(conversation.id)).resolves.toEqual({
      conversation: { ...conversation, lastUserMessageAt: 10 },
      messages: [message],
    });
  });

  it("tracks lastUserMessageAt on real user turns and keeps it stable across assistant/streaming/system writes", async () => {
    const database = createDatabase();
    const repository = new ConversationRepository(database, () => 400);
    const conversationId = createId("conversation");
    const firstUserMessage = CanonicalMessageSchema.parse({
      id: createId("message"),
      conversationId,
      role: "user",
      content: "First prompt",
      createdAt: 100,
      updatedAt: 100,
    });
    const baseConversation = ConversationSchema.parse({
      id: conversationId,
      title: "Stable ordering",
      messageIds: [firstUserMessage.id],
      createdAt: 100,
      updatedAt: 100,
      revision: 1,
    });

    await repository.save(baseConversation, [firstUserMessage]);
    expect((await repository.get(conversationId))?.conversation.lastUserMessageAt).toBe(100);

    // Assistant reply and background-tab-outcome pseudo-user message must NOT advance lastUserMessageAt.
    const assistantMessage = CanonicalMessageSchema.parse({
      id: createId("message"),
      conversationId,
      role: "assistant",
      content: "Working on it",
      createdAt: 200,
      updatedAt: 200,
    });
    const backgroundOutcome = CanonicalMessageSchema.parse({
      id: createId("message"),
      conversationId,
      role: "user",
      kind: "background-tab-outcome",
      content: "Background tab finished",
      createdAt: 300,
      updatedAt: 300,
    });
    await repository.save(
      ConversationSchema.parse({
        ...baseConversation,
        messageIds: [firstUserMessage.id, assistantMessage.id, backgroundOutcome.id],
        updatedAt: 300,
        revision: 2,
      }),
      [firstUserMessage, assistantMessage, backgroundOutcome],
    );
    expect((await repository.get(conversationId))?.conversation.lastUserMessageAt).toBe(100);

    // Streaming upsert must NOT change lastUserMessageAt.
    await repository.upsertStreamingMessage(
      conversationId,
      CanonicalMessageSchema.parse({
        ...assistantMessage,
        content: "Streaming chunk...",
        updatedAt: 400,
      }),
      400,
    );
    expect((await repository.get(conversationId))?.conversation.lastUserMessageAt).toBe(100);

    // A real follow-up user turn DOES advance lastUserMessageAt.
    const followUpUserMessage = CanonicalMessageSchema.parse({
      id: createId("message"),
      conversationId,
      role: "user",
      content: "Follow-up prompt",
      createdAt: 500,
      updatedAt: 500,
    });
    await repository.save(
      ConversationSchema.parse({
        ...baseConversation,
        messageIds: [
          firstUserMessage.id,
          assistantMessage.id,
          backgroundOutcome.id,
          followUpUserMessage.id,
        ],
        updatedAt: 500,
        revision: 4,
      }),
      [firstUserMessage, assistantMessage, backgroundOutcome, followUpUserMessage],
    );
    expect((await repository.get(conversationId))?.conversation.lastUserMessageAt).toBe(500);
  });

  it("uses the expected revision as a transactional CAS for concurrent aggregate edits", async () => {
    const database = createDatabase();
    const repository = new ConversationRepository(database);
    const conversationId = createId("conversation");
    const message = CanonicalMessageSchema.parse({
      id: createId("message"),
      conversationId,
      role: "user",
      content: "Initial value",
      createdAt: 10,
      updatedAt: 10,
    });
    const conversation = ConversationSchema.parse({
      id: conversationId,
      title: "Initial title",
      messageIds: [message.id],
      createdAt: 10,
      updatedAt: 10,
      revision: 1,
    });
    await repository.save(conversation, [message]);

    const left = ConversationSchema.parse({
      ...conversation,
      title: "Writer A",
      updatedAt: 20,
      revision: 2,
    });
    const right = ConversationSchema.parse({
      ...conversation,
      title: "Writer B",
      updatedAt: 21,
      revision: 2,
    });
    const results = await Promise.allSettled([
      repository.save(
        left,
        [CanonicalMessageSchema.parse({ ...message, content: "writer-a", updatedAt: 20 })],
        { expectedRevision: 1 },
      ),
      repository.save(right, [
        CanonicalMessageSchema.parse({ ...message, content: "writer-b", updatedAt: 21 }),
      ]),
    ]);

    expect(results.filter(({ status }) => status === "fulfilled")).toHaveLength(1);
    expect(results.filter(({ status }) => status === "rejected")).toHaveLength(1);
    const conflict = results.find(({ status }) => status === "rejected");
    expect(conflict).toMatchObject({
      status: "rejected",
      reason: { code: "REVISION_CONFLICT", details: { actualRevision: 2 } },
    });
    const saved = await repository.get(conversationId);
    expect(saved).toBeDefined();
    expect([
      { title: "Writer A", content: "writer-a" },
      { title: "Writer B", content: "writer-b" },
    ]).toContainEqual({
      title: saved?.conversation.title,
      content: saved?.messages[0]?.content,
    });
    expect(saved?.conversation.revision).toBe(2);
  });

  it("rejects changed content that reuses an already committed revision", async () => {
    const database = createDatabase();
    const repository = new ConversationRepository(database);
    const conversationId = createId("conversation");
    const message = CanonicalMessageSchema.parse({
      id: createId("message"),
      conversationId,
      role: "user",
      content: "Initial value",
      createdAt: 10,
      updatedAt: 10,
    });
    const conversation = ConversationSchema.parse({
      id: conversationId,
      title: "Initial title",
      messageIds: [message.id],
      createdAt: 10,
      updatedAt: 10,
      revision: 1,
    });
    await repository.save(conversation, [message]);

    await repository.save(
      ConversationSchema.parse({ ...conversation, title: "Committed", revision: 2 }),
      [message],
      { expectedRevision: 1 },
    );
    await expect(
      repository.save(
        ConversationSchema.parse({ ...conversation, title: "Stale overwrite", revision: 2 }),
        [CanonicalMessageSchema.parse({ ...message, content: "stale message" })],
      ),
    ).rejects.toMatchObject({ code: "REVISION_CONFLICT", details: { actualRevision: 2 } });

    await expect(repository.get(conversationId)).resolves.toMatchObject({
      conversation: { title: "Committed", revision: 2 },
      messages: [{ content: "Initial value" }],
    });
  });

  it("preserves an assistant collapse preference across stale aggregate saves", async () => {
    const database = createDatabase();
    const repository = new ConversationRepository(database, () => 20);
    const conversationId = createId("conversation");
    const message = CanonicalMessageSchema.parse({
      id: createId("message"),
      conversationId,
      role: "assistant",
      content: "A long answer",
      collapsed: false,
      createdAt: 10,
      updatedAt: 10,
    });
    const conversation = ConversationSchema.parse({
      id: conversationId,
      title: "Long answer",
      messageIds: [message.id],
      createdAt: 10,
      updatedAt: 10,
      revision: 1,
    });

    await repository.save(conversation, [message]);
    await repository.setMessageCollapsed(message.id, true);
    await repository.save(conversation, [message]);

    await expect(repository.get(conversationId)).resolves.toMatchObject({
      messages: [{ id: message.id, collapsed: true }],
    });
    await repository.setMessageCollapsed(message.id, false);
    await expect(repository.get(conversationId)).resolves.toMatchObject({
      messages: [{ id: message.id, collapsed: false }],
    });
  });

  it("ignores setMessageCollapsed on user messages", async () => {
    const database = createDatabase();
    const repository = new ConversationRepository(database, () => 100);
    const conversationId = createId("conversation");
    const userMessage = CanonicalMessageSchema.parse({
      id: createId("message"),
      conversationId,
      role: "user",
      content: "很长的用户指令",
      createdAt: 10,
      updatedAt: 10,
    });
    const conversation = ConversationSchema.parse({
      id: conversationId,
      title: "Long user prompt",
      messageIds: [userMessage.id],
      createdAt: 10,
      updatedAt: 10,
      revision: 1,
    });

    await repository.save(conversation, [userMessage]);
    await repository.setMessageCollapsed(userMessage.id, false);
    await expect(repository.get(conversationId)).resolves.toMatchObject({
      messages: [{ id: userMessage.id, role: "user" }],
    });
  });

  it("dismisses notice messages while preserving conversation updatedAt and rejecting non-notices", async () => {
    const database = createDatabase();
    const repository = new ConversationRepository(database, () => 200);
    const conversationId = createId("conversation");
    const userMessage = CanonicalMessageSchema.parse({
      id: createId("message"),
      conversationId,
      role: "user",
      content: "继续",
      createdAt: 10,
      updatedAt: 10,
    });
    const errorNotice = CanonicalMessageSchema.parse({
      id: createId("message"),
      conversationId,
      role: "system",
      kind: "notice",
      noticeLevel: "error",
      content: "请求失败：Provider stream error: 1301 内容拦截",
      createdAt: 11,
      updatedAt: 11,
    });
    const warnNotice = CanonicalMessageSchema.parse({
      id: createId("message"),
      conversationId,
      role: "system",
      kind: "notice",
      noticeLevel: "warn",
      content: "助手未返回任何内容",
      createdAt: 12,
      updatedAt: 12,
    });
    const conversation = ConversationSchema.parse({
      id: conversationId,
      title: "Notice cleanup",
      messageIds: [userMessage.id, errorNotice.id, warnNotice.id],
      createdAt: 10,
      updatedAt: 12,
      revision: 3,
    });

    await repository.save(conversation, [userMessage, errorNotice, warnNotice]);

    await expect(
      repository.dismissNoticeMessage(conversationId, userMessage.id),
    ).rejects.toMatchObject({ code: "INVALID_MESSAGE" });

    await expect(repository.dismissNoticeMessage(conversationId, errorNotice.id)).resolves.toBe(
      true,
    );
    await expect(repository.dismissNoticeMessage(conversationId, errorNotice.id)).resolves.toBe(
      false,
    );

    const afterFirst = await repository.get(conversationId);
    expect(afterFirst?.conversation.revision).toBe(4);
    expect(afterFirst?.conversation.updatedAt).toBe(12);
    expect(afterFirst?.messages.map(({ id }) => id)).toEqual([userMessage.id, warnNotice.id]);
    await expect(database.messages.get(errorNotice.id)).resolves.toBeUndefined();

    await expect(repository.dismissNoticeMessage(conversationId, warnNotice.id)).resolves.toBe(
      true,
    );
    const afterSecond = await repository.get(conversationId);
    expect(afterSecond?.messages.map(({ id }) => id)).toEqual([userMessage.id]);
  });

  it("rejects an aggregate write after its matching conversation lease expires", async () => {
    const database = createDatabase();
    const repository = new ConversationRepository(database, () => 100);
    const conversationId = createId("conversation");
    const message = CanonicalMessageSchema.parse({
      id: createId("message"),
      conversationId,
      role: "user",
      content: "Must not persist",
      createdAt: 10,
      updatedAt: 10,
    });
    const conversation = ConversationSchema.parse({
      id: conversationId,
      title: "Expired lease",
      messageIds: [message.id],
      createdAt: 10,
      updatedAt: 10,
      revision: 1,
    });
    const authority = { owner: "worker-a", token: "lease-expired" };
    await database.conversationLeases.put({
      conversationId,
      ...authority,
      kind: "running",
      expiresAt: 100,
      updatedAt: 10,
    });

    await expect(repository.save(conversation, [message], { lease: authority })).rejects.toThrow(
      "Conversation lease authority is stale",
    );
    expect(await database.conversations.count()).toBe(0);
    expect(await database.messages.count()).toBe(0);
  });

  it("does not save a conversation containing a foreign message", async () => {
    const database = createDatabase();
    const repository = new ConversationRepository(database);
    const conversation = ConversationSchema.parse({
      id: createId("conversation"),
      title: "Page inspection",
      messageIds: [createId("message")],
      createdAt: 10,
      updatedAt: 10,
      revision: 1,
    });
    const message = CanonicalMessageSchema.parse({
      id: conversation.messageIds[0],
      conversationId: createId("conversation"),
      role: "user",
      content: "Inspect this page",
      createdAt: 10,
      updatedAt: 10,
    });

    await expect(repository.save(conversation, [message])).rejects.toThrow(
      "Conversation message does not match its aggregate",
    );
    expect(await database.conversations.count()).toBe(0);
    expect(await database.messages.count()).toBe(0);
  });

  it.each(["display", "model"])(
    "atomically describes the %s artifact and advances the conversation revision",
    async (kind) => {
      const database = createDatabase();
      const repository = new ConversationRepository(database);
      const conversationId = createId("conversation");
      const artifactId = ArtifactIdSchema.parse(createId("artifact"));
      const message = CanonicalMessageSchema.parse({
        id: createId("message"),
        conversationId,
        role: "user",
        content: "Inspect the attachment",
        artifactIds:
          kind === "model" ? [ArtifactIdSchema.parse(createId("artifact"))] : [artifactId],
        modelArtifactIds: [artifactId],
        createdAt: 10,
        updatedAt: 10,
      });
      const conversation = ConversationSchema.parse({
        id: conversationId,
        title: "Attachment",
        messageIds: [message.id],
        createdAt: 10,
        updatedAt: 10,
        revision: 1,
      });
      await repository.save(conversation, [message]);

      await repository.saveArtifactDescriptions(
        message.id,
        { [artifactId]: "A visible dashboard" },
        20,
        new AbortController().signal,
      );

      await expect(repository.get(conversation.id)).resolves.toMatchObject({
        conversation: { revision: 2, updatedAt: 20 },
        messages: [
          {
            id: message.id,
            updatedAt: 20,
            artifactDescriptions: { [artifactId]: "A visible dashboard" },
          },
        ],
      });
    },
  );

  it("does not add artifact descriptions after the run signal is aborted", async () => {
    const database = createDatabase();
    const repository = new ConversationRepository(database);
    const conversationId = createId("conversation");
    const artifactId = ArtifactIdSchema.parse(createId("artifact"));
    const message = CanonicalMessageSchema.parse({
      id: createId("message"),
      conversationId,
      role: "user",
      content: "Inspect the attachment",
      artifactIds: [artifactId],
      createdAt: 10,
      updatedAt: 10,
    });
    const conversation = ConversationSchema.parse({
      id: conversationId,
      title: "Attachment",
      messageIds: [message.id],
      createdAt: 10,
      updatedAt: 10,
      revision: 1,
    });
    await repository.save(conversation, [message]);
    const controller = new AbortController();
    controller.abort();

    await expect(
      repository.saveArtifactDescriptions(
        message.id,
        { [artifactId]: "Must not persist" },
        20,
        controller.signal,
      ),
    ).rejects.toMatchObject({ name: "AbortError" });
    await expect(repository.get(conversation.id)).resolves.toEqual({
      conversation: { ...conversation, lastUserMessageAt: 10 },
      messages: [message],
    });
  });

  it("rolls back both message and conversation when the run aborts during the transaction", async () => {
    const database = createDatabase();
    const repository = new ConversationRepository(database);
    const conversationId = createId("conversation");
    const artifactId = ArtifactIdSchema.parse(createId("artifact"));
    const message = CanonicalMessageSchema.parse({
      id: createId("message"),
      conversationId,
      role: "user",
      content: "Inspect the attachment",
      artifactIds: [artifactId],
      createdAt: 10,
      updatedAt: 10,
    });
    const conversation = ConversationSchema.parse({
      id: conversationId,
      title: "Attachment",
      messageIds: [message.id],
      createdAt: 10,
      updatedAt: 10,
      revision: 1,
    });
    await repository.save(conversation, [message]);
    const controller = new AbortController();
    database.messages.hook("updating", () => {
      controller.abort();
    });

    await expect(
      repository.saveArtifactDescriptions(
        message.id,
        { [artifactId]: "Must roll back" },
        20,
        controller.signal,
      ),
    ).rejects.toBeDefined();
    await expect(repository.get(conversation.id)).resolves.toEqual({
      conversation: { ...conversation, lastUserMessageAt: 10 },
      messages: [message],
    });
  });

  it("deduplicates artifact blobs by SHA-256", async () => {
    const database = createDatabase();
    const repository = new ArtifactRepository(database);
    const first: StoredArtifact = {
      id: ArtifactIdSchema.parse(createId("artifact")),
      kind: "file",
      mimeType: "text/plain",
      name: "first.txt",
      size: 4,
      sha256: "a".repeat(64),
      createdAt: 10,
    };
    const duplicate: StoredArtifact = {
      ...first,
      id: ArtifactIdSchema.parse(createId("artifact")),
      name: "duplicate.txt",
      createdAt: 20,
    };

    const blob = { sha256: first.sha256, size: first.size, blob: new Blob(["same"]) };

    expect(await repository.put(first, blob)).toEqual(first);
    expect(await repository.put(duplicate, blob)).toMatchObject({
      id: duplicate.id,
      name: duplicate.name,
      sha256: first.sha256,
    });
    expect(await database.artifacts.count()).toBe(2);
    expect(await database.artifactBlobs.count()).toBe(1);

    await expect(repository.discard(first.id)).resolves.toBe(true);
    await expect(database.artifactBlobs.count()).resolves.toBe(1);
    await expect(repository.discard(duplicate.id)).resolves.toBe(true);
    await expect(database.artifactBlobs.count()).resolves.toBe(0);
  });
});

describe("SettingsStore", () => {
  const SettingsSchema = z
    .object({
      enabled: z.boolean(),
      apiKey: z.string().min(1),
    })
    .strict();

  it("restricts storage access to trusted extension contexts", async () => {
    const storage = createStorageArea();
    const settings = new SettingsStore(storage);

    await settings.restrictToTrustedContexts();

    expect(storage.accessLevels).toEqual(["TRUSTED_CONTEXTS"]);
  });

  it("validates settings when writing and reading", async () => {
    const storage = createStorageArea();
    const settings = new SettingsStore(storage);

    await settings.set("provider", SettingsSchema, { enabled: true, apiKey: "secret" });
    await expect(settings.get("provider", SettingsSchema)).resolves.toEqual({
      enabled: true,
      apiKey: "secret",
    });

    storage.values.provider = { enabled: "yes", apiKey: "secret" };
    await expect(settings.get("provider", SettingsSchema)).rejects.toThrow();
  });

  it("removes settings without exposing another key", async () => {
    const storage = createStorageArea({ provider: { enabled: true }, unrelated: "keep" });
    const settings = new SettingsStore(storage);

    await settings.remove("provider");

    expect(storage.values).toEqual({ unrelated: "keep" });
  });

  it("preserves a stored API key when a provider update leaves it blank", async () => {
    const storage = createStorageArea();
    const settings = new SettingsStore(storage);
    const profile = ProviderProfileSchema.parse({
      id: "primary",
      name: "主模型",
      kind: "openai-compatible",
      baseUrl: "https://provider.example/v1",
      model: "agent-model",
      apiKey: "stored-secret",
    });
    await settings.saveProviderProfile(profile);

    await settings.saveProviderProfile({
      id: profile.id,
      name: "更新后的模型",
      kind: profile.kind,
      baseUrl: profile.baseUrl,
      model: profile.model,
    });

    await expect(settings.getSnapshot()).resolves.toMatchObject({
      providers: {
        activeProfileId: "primary",
        profiles: [{ id: "primary", name: "更新后的模型", apiKey: "stored-secret" }],
      },
      permissions: { enhancedControl: { enabled: false } },
    });
  });

  it("merges field-level settings writes from stale forms without replaying other fields", async () => {
    const settings = new SettingsStore(createStorageArea());
    const before = await settings.getSnapshot();
    const cleanup = vi.fn(async () => undefined);
    const router = registerSettingsRoutes(new RpcRouter(), settings, {
      afterAgentSave: cleanup,
      countConversations: async () => 0,
      testProvider: async () => ({ latencyMs: 1 }),
      loadContext: async () => ({}),
    });

    const saveAgent = (value: typeof before.agent, fields: string[]) =>
      router.dispatch({
        version: 1,
        id: createId("request"),
        method: "settings.agent.save",
        params: { settings: value, fields },
      });

    const saves = await Promise.all([
      saveAgent({ ...before.agent, historyDisplayMode: "full" }, ["historyDisplayMode"]),
      saveAgent({ ...before.agent, runningSendMode: "steer" }, ["runningSendMode"]),
      saveAgent({ ...before.agent, desktopNotifications: true, maxConversations: 1 }, [
        "desktopNotifications",
      ]),
    ]);

    expect(saves.every((save) => save.ok)).toBe(true);
    await expect(settings.getSnapshot()).resolves.toMatchObject({
      agent: {
        historyDisplayMode: "full",
        runningSendMode: "steer",
        desktopNotifications: true,
        maxConversations: before.agent.maxConversations,
      },
    });
    expect(cleanup).not.toHaveBeenCalled();
  });

  it("clears a global provider API key only when the save route explicitly requests it", async () => {
    const storage = createStorageArea();
    const settings = new SettingsStore(storage);
    const profile = ProviderProfileSchema.parse({
      id: "primary",
      name: "主模型",
      kind: "openai-compatible",
      baseUrl: "https://provider.example/v1",
      model: "agent-model",
      apiKey: "configured-key",
    });
    await settings.saveProviderProfile(profile);

    const router = registerSettingsRoutes(new RpcRouter(), settings, {
      countConversations: async () => 0,
      testProvider: async () => ({ latencyMs: 1 }),
      loadContext: async () => ({}),
    });
    const clearResponse = await router.dispatch({
      version: 1,
      id: createId("request"),
      method: "settings.provider.save",
      params: {
        profile,
        clearApiKey: true,
        siteConfiguration: {
          siteKey: "docs.example.com",
          override: { apiKey: "" },
        },
      },
    });

    expect(clearResponse).toMatchObject({ ok: true });
    const reloaded = await new SettingsStore(storage).getSnapshot();
    expect(reloaded.providers.profiles[0]).not.toHaveProperty("apiKey");
    expect(reloaded.providers.siteOverrides["docs.example.com"]).toEqual({ apiKey: "" });

    await router.dispatch({
      version: 1,
      id: createId("request"),
      method: "settings.provider.save",
      params: {
        profile: { ...profile, apiKey: "legacy-preserved-key" },
      },
    });
    await router.dispatch({
      version: 1,
      id: createId("request"),
      method: "settings.provider.save",
      params: {
        profile: {
          id: profile.id,
          name: "更新后的模型",
          kind: profile.kind,
          baseUrl: profile.baseUrl,
          model: profile.model,
        },
      },
    });
    await expect(new SettingsStore(storage).getSnapshot()).resolves.toMatchObject({
      providers: { profiles: [{ id: "primary", apiKey: "legacy-preserved-key" }] },
    });
  });

  it("saves and removes a provider site override with the provider profile atomically", async () => {
    const settings = new SettingsStore(createStorageArea());
    const profile = ProviderProfileSchema.parse({
      id: "primary",
      name: "主模型",
      kind: "openai-compatible",
      baseUrl: "https://provider.example/v1",
      model: "global-model",
      apiKey: "global-secret",
    });

    await settings.saveProviderProfile(profile, {
      siteKey: "docs.example.com",
      override: { model: "site-model", apiKey: "site-secret" },
    });
    await expect(settings.getSnapshot()).resolves.toMatchObject({
      providers: {
        profiles: [{ id: "primary", model: "global-model", apiKey: "global-secret" }],
        siteOverrides: {
          "docs.example.com": { model: "site-model", apiKey: "site-secret" },
        },
      },
    });

    await settings.saveProviderProfile(profile, {
      siteKey: "docs.example.com",
      override: undefined,
    });
    await expect(settings.getSnapshot()).resolves.toMatchObject({
      providers: { siteOverrides: {} },
    });
  });

  it("does not enable Enhanced Page Control without a recorded acknowledgement", async () => {
    const settings = new SettingsStore(createStorageArea());

    await expect(
      settings.savePermissions({
        ...(await settings.getSnapshot()).permissions,
        enhancedControl: { enabled: true },
      }),
    ).rejects.toThrow("Enabled permissions require a recorded acknowledgement");
  });

  it("does not persist Enhanced Page Control when Chrome User Scripts are unavailable", async () => {
    const storage = createStorageArea();
    const verifyUserScripts = vi.fn(async () => {
      throw new Error("Developer mode toggle is disabled");
    });
    const settings = new SettingsStore(storage, verifyUserScripts);

    await expect(
      settings.savePermissions({
        ...(await settings.getSnapshot()).permissions,
        enhancedControl: { enabled: true, acknowledgedAt: 10 },
      }),
    ).rejects.toThrow("请在 Chrome 扩展详情中开启“允许用户脚本”，然后重试。");
    await expect(settings.getSnapshot()).resolves.toMatchObject({
      permissions: { enhancedControl: { enabled: false } },
    });
    expect(verifyUserScripts).toHaveBeenCalledOnce();
  });

  it("allows unrelated permission changes and revocation after User Scripts access is lost", async () => {
    const verifyUserScripts = vi.fn(async () => undefined);
    const settings = new SettingsStore(createStorageArea(), verifyUserScripts);
    await settings.savePermissions({
      ...(await settings.getSnapshot()).permissions,
      enhancedControl: { enabled: true, acknowledgedAt: 10 },
    });
    verifyUserScripts.mockRejectedValue(new Error("User Scripts revoked"));
    await settings.savePermissions({
      ...(await settings.getSnapshot()).permissions,
      browserControl: { enabled: true, acknowledgedAt: 11 },
    });
    expect((await settings.getSnapshot()).permissions.browserControl.enabled).toBe(true);
    await settings.savePermissions({
      ...(await settings.getSnapshot()).permissions,
      enhancedControl: { enabled: false },
    });
    expect((await settings.getSnapshot()).permissions.enhancedControl.enabled).toBe(false);
    expect(verifyUserScripts).toHaveBeenCalledOnce();
  });

  it("still verifies User Scripts before enabling page extensions", async () => {
    const verifyUserScripts = vi.fn().mockRejectedValue(new Error("Access revoked"));
    const settings = new SettingsStore(createStorageArea(), verifyUserScripts);
    await expect(
      settings.savePermissions({
        ...(await settings.getSnapshot()).permissions,
        pageExtensions: { enabled: true, acknowledgedAt: 10 },
      }),
    ).rejects.toMatchObject({ code: "INVALID_CONFIGURATION" });
    expect((await settings.getSnapshot()).permissions.pageExtensions.enabled).toBe(false);
  });

  it("replaces the complete trusted settings snapshot during backup restore", async () => {
    const settings = new SettingsStore(createStorageArea());
    await settings.saveProviderProfile({
      id: "old",
      name: "Old",
      kind: "openai-compatible",
      baseUrl: "https://old.example/v1",
      model: "old-model",
    });

    await settings.replaceSnapshot({
      providers: {
        profiles: [
          {
            id: "restored",
            name: "Restored",
            kind: "anthropic",
            baseUrl: "https://api.anthropic.com",
            model: "restored-model",
          },
        ],
        activeProfileId: "restored",
      },
    });

    await expect(settings.getSnapshot()).resolves.toMatchObject({
      providers: { profiles: [{ id: "restored" }], activeProfileId: "restored" },
    });
  });

  it("keeps local provider credentials when restoring the same provider", async () => {
    const settings = new SettingsStore(createStorageArea());
    await settings.saveProviderProfile({
      id: "primary",
      name: "Before restore",
      kind: "openai-compatible",
      baseUrl: "https://before.example/v1",
      model: "before-model",
      apiKey: "local-api-key",
      customHeaders: { "X-Local-Auth": "local-header-secret" },
    });

    await settings.replaceSnapshot({
      providers: {
        profiles: [
          {
            id: "primary",
            name: "Restored",
            kind: "anthropic",
            baseUrl: "https://before.example/v2",
            model: "restored-model",
          },
        ],
        activeProfileId: "primary",
      },
    });

    await expect(settings.getSnapshot()).resolves.toMatchObject({
      providers: {
        profiles: [
          {
            id: "primary",
            name: "Restored",
            apiKey: "local-api-key",
            customHeaders: { "X-Local-Auth": "local-header-secret" },
          },
        ],
      },
    });
  });

  it("keeps a local site API key when restoring the same provider override", async () => {
    const settings = new SettingsStore(createStorageArea());
    const profile = ProviderProfileSchema.parse({
      id: "primary",
      name: "Before restore",
      kind: "openai-compatible",
      baseUrl: "https://before.example/v1",
      model: "before-model",
    });
    await settings.saveProviderProfile(profile, {
      siteKey: "docs.example.com",
      override: { model: "local-site-model", apiKey: "local-site-secret" },
    });

    await settings.replaceSnapshot({
      providers: {
        profiles: [
          {
            ...profile,
            name: "Restored",
            baseUrl: "https://restored.example/v1",
            model: "restored-model",
          },
        ],
        activeProfileId: "primary",
        siteOverrides: {
          "docs.example.com": { model: "restored-site-model" },
        },
      },
    });

    await expect(settings.getSnapshot()).resolves.toMatchObject({
      providers: {
        siteOverrides: {
          "docs.example.com": {
            model: "restored-site-model",
            apiKey: "local-site-secret",
          },
        },
      },
    });
  });

  it("restores an encrypted site API key while preserving local custom headers", async () => {
    const settings = new SettingsStore(createStorageArea());
    const profile = ProviderProfileSchema.parse({
      id: "primary",
      name: "Primary",
      kind: "openai-compatible",
      baseUrl: "https://provider.example/v1",
      model: "agent-model",
    });
    await settings.saveProviderProfile(profile, {
      siteKey: "docs.example.com",
      override: {
        apiKey: "local-site-secret",
        customHeaders: { "X-Local-Auth": "local-header-secret" },
      },
    });

    await settings.replaceSnapshot(
      {
        providers: {
          profiles: [profile],
          activeProfileId: "primary",
          siteOverrides: {
            "docs.example.com": { apiKey: "encrypted-site-secret", model: "site-model" },
          },
        },
      },
      { includeIncomingSiteApiKeys: true },
    );

    await expect(settings.getSnapshot()).resolves.toMatchObject({
      providers: {
        siteOverrides: {
          "docs.example.com": {
            apiKey: "encrypted-site-secret",
            model: "site-model",
            customHeaders: { "X-Local-Auth": "local-header-secret" },
          },
        },
      },
    });
  });

  it("saves product setting domains atomically and exposes only public status", async () => {
    const settings = new SettingsStore(createStorageArea());
    await settings.saveProviderProfile({
      id: "primary",
      name: "主模型",
      kind: "openai-compatible",
      baseUrl: "https://provider.example/v1",
      model: "agent-model",
      apiKey: "private-key",
    });

    await settings.saveDomain("shortcuts", {
      panel: "ctrl+shift+x",
      maximizePanel: "alt+shift+m",
      translate: "alt+a",
      highlight: "alt+y",
      note: "ctrl+n",
      screenshot: "alt+s",
      screenshotMode: "page",
      hostSelectionBySite: { "reader.example": true },
      highlightEngine: "highlight",
      highlightColor: "green",
      noteColor: "pink",
    });

    await expect(settings.getSnapshot()).resolves.toMatchObject({
      shortcuts: {
        panel: "ctrl+shift+x",
        hostSelectionBySite: { "reader.example": true },
      },
      capabilities: { domToolsEnabled: true },
    });
    const status = await settings.getPublicStatus();
    expect(status).toEqual({
      providerConfigured: true,
      providerName: "主模型",
      enhancedControlEnabled: false,
      companionEnabled: false,
      driveConfigured: false,
    });
    expect(JSON.stringify(status)).not.toContain("private-key");
  });

  it("serializes concurrent snapshot updates without losing another settings domain", async () => {
    const settings = new SettingsStore(createStorageArea());

    await Promise.all([
      settings.saveDomain("capabilities", {
        domToolsEnabled: false,
        showUsageStats: true,
        agentOperationPointerEnabled: true,
        agentOperationPointerPace: "normal",
      }),
      settings.saveDomain("shortcuts", {
        panel: "ctrl+shift+x",
        maximizePanel: "alt+shift+m",
        translate: "alt+a",
        highlight: "alt+y",
        note: "ctrl+n",
        screenshot: "alt+s",
        screenshotMode: "page",
        hostSelectionBySite: { "reader.example": true },
        highlightEngine: "highlight",
        highlightColor: "green",
        noteColor: "pink",
      }),
    ]);

    await expect(settings.getSnapshot()).resolves.toMatchObject({
      capabilities: { domToolsEnabled: false, showUsageStats: true },
      shortcuts: { panel: "ctrl+shift+x", highlightColor: "green" },
    });
  });

  it("keeps invocation order when an older enhanced-control validation is slow", async () => {
    let finishVerification: () => void = () => undefined;
    const verification = new Promise<void>((resolve) => {
      finishVerification = resolve;
    });
    const settings = new SettingsStore(createStorageArea(), () => verification);

    const current = (await settings.getSnapshot()).permissions;
    const enable = settings.savePermissions({
      ...current,
      enhancedControl: { enabled: true, acknowledgedAt: 10 },
    });
    const disable = settings.savePermissions({
      ...current,
      enhancedControl: { enabled: false },
    });
    finishVerification();
    await Promise.all([enable, disable]);

    await expect(settings.getSnapshot()).resolves.toMatchObject({
      permissions: { enhancedControl: { enabled: false } },
    });
  });

  it("binds Remote Control approval to the current Server connection and revokes it on change", async () => {
    const settings = new SettingsStore(createStorageArea());
    const initial = await settings.getSnapshot();
    await settings.saveDomain("services", {
      ...initial.services,
      server: {
        url: "https://server-a.example/remote/assist",
        authMode: "token",
        username: "",
        password: "",
        token: "secret-a",
      },
    });
    const current = await settings.getSnapshot();
    const approved = await settings.savePermissions({
      ...current.permissions,
      remoteControl: { enabled: true, acknowledgedAt: 10 },
    });
    expect(approved.permissions.remoteControl).toMatchObject({
      enabled: true,
      connectionFingerprint: expect.stringMatching(/^[0-9a-f]{64}$/),
    });

    const changed = await settings.saveDomain("services", {
      ...approved.services,
      server: { ...approved.services.server, url: "https://server-b.example/remote/assist" },
    });

    expect(changed.permissions.remoteControl).toEqual({
      enabled: false,
      clientName: `${PRODUCT_NAME} Browser`,
    });
  });

  it("rejects stale extensions saves when another tab already updated extensions", async () => {
    const settings = new SettingsStore(createStorageArea());
    const initial = await settings.getSnapshot();
    const staleRevision = await extensionsRevision(initial.extensions);
    await settings.saveDomain(
      "extensions",
      { ...initial.extensions, globalMemory: "authoritative" },
      undefined,
      staleRevision,
    );
    await expect(
      settings.saveDomain(
        "extensions",
        { ...initial.extensions, globalMemory: "stale overwrite" },
        undefined,
        staleRevision,
      ),
    ).rejects.toMatchObject({ code: "STALE_TARGET" });
    expect((await settings.getSnapshot()).extensions.globalMemory).toBe("authoritative");
  });

  it("evolves stored settings.v1 when unrecognized keys exist without losing valid domains", async () => {
    const storage = createStorageArea();
    const settings = new SettingsStore(storage);
    const baseline = await settings.getSnapshot();
    await storage.set({
      "settings.v1": {
        ...baseline,
        agent: {
          ...baseline.agent,
          retiredField: true,
        },
        services: {
          ...baseline.services,
          server: {
            ...baseline.services.server,
            url: "https://existing.example/duoflow",
          },
        },
      },
    });

    const recovered = await settings.getSnapshot();
    expect(recovered.services.server.url).toBe("https://existing.example/duoflow");
    expect("retiredField" in recovered.agent).toBe(false);

    const saved = await settings.saveDomain("services", {
      ...recovered.services,
      server: { ...recovered.services.server, url: "https://updated.example/duoflow" },
    });
    expect(saved.services.server.url).toBe("https://updated.example/duoflow");
  });
});
