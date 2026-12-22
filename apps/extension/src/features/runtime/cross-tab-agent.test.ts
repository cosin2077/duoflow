import "fake-indexeddb/auto";

import {
  AgentBehaviorSettingsSchema,
  type AgentRun,
  type CanonicalMessage,
  type Conversation,
  createId,
} from "@duoflow/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";

import { DuoFlowDatabase } from "../../platform/storage/database";
import { CrossTabAgentService } from "./cross-tab-agent";

const databases: DuoFlowDatabase[] = [];

interface TestSnapshot {
  run: Pick<AgentRun, "id" | "status">;
  conversation: Pick<Conversation, "id">;
  messages: Array<Pick<CanonicalMessage, "role" | "content">>;
}

function setup(overrides: { autoRun?: boolean } = {}) {
  const database = new DuoFlowDatabase(`cross-tab-agent-${crypto.randomUUID()}`);
  databases.push(database);
  const target = {
    tabId: 12,
    windowId: 2,
    frameId: 0,
    documentId: "target-document",
    url: "https://target.example/article",
    navigationEpoch: 1,
    registeredAt: 50,
  };
  const documents = [target];
  const workflow = {
    listForTab: vi.fn(async (): Promise<TestSnapshot[]> => []),
    createDraft: vi.fn(
      async (): Promise<TestSnapshot> => ({
        run: { id: createId("run"), status: "created" as const },
        conversation: { id: createId("conversation") },
        messages: [],
      }),
    ),
    continueDraft: vi.fn(async () => ({ run: { id: createId("run") } })),
    enqueueInstruction: vi.fn(async () => ({ id: createId("queue") })),
    steer: vi.fn(),
    waitForIdle: vi.fn(async () => undefined),
    getSnapshot: vi.fn(
      async (_runId: AgentRun["id"]): Promise<TestSnapshot | undefined> => ({
        run: { id: createId("run"), status: "completed" as const },
        conversation: { id: createId("conversation") },
        messages: [{ role: "assistant" as const, content: "目标结果" }],
      }),
    ),
  };
  return {
    database,
    target,
    workflow,
    service: new CrossTabAgentService({
      database,
      documents: { list: () => documents },
      workflow,
      loadSettings: async () =>
        AgentBehaviorSettingsSchema.parse({ crossTabAutoRun: overrides.autoRun ?? false }),
      notify: vi.fn(async () => undefined),
      now: () => 100,
    }),
    documents,
  };
}

afterEach(async () => {
  await Promise.all(databases.splice(0).map((database) => database.delete()));
});

describe("CrossTabAgentService", () => {
  it("keeps a suspended delegation pending without handing back partial output", async () => {
    const { service, target, workflow, database } = setup({ autoRun: true });
    workflow.getSnapshot.mockImplementation(async (id) => ({
      run: { id, status: "paused" },
      conversation: { id: createId("conversation") },
      messages: [{ role: "assistant", content: "partial" }],
    }));
    const response = await service.execute(
      createId("run"),
      {
        action: "send",
        to: "target.example",
        target_tab_id: 12,
        payload: "work",
        mode: "run",
        conversation_mode: "new",
        wait: true,
      },
      { source: { ...target, tabId: 7 } },
    );
    expect(response).toMatchObject({ ok: true, status: "running", runState: "paused" });
    expect(response).not.toHaveProperty("result");
    expect(await database.crossPageMailbox.toArray()).toMatchObject([{ status: "running" }]);
  });
  it("binds async receipts to the source run, tab and host without exposing the target transcript", async () => {
    const { service, target, workflow, database } = setup({ autoRun: true });
    const owner = createId("run");
    const source = { ...target, tabId: 7, url: "https://source.example/" };
    const runId = createId("run");
    workflow.continueDraft.mockResolvedValue({ run: { id: runId } });
    await service.execute(
      owner,
      { action: "send", mode: "run", to: "target.example", target_tab_id: 12, payload: "work" },
      { source },
    );
    const [item] = await database.crossPageMailbox.toArray();
    if (!item) throw new Error("Missing receipt");
    const read = { action: "status", id: item.id };
    await database.runs.put({
      id: runId,
      conversationId: item.targetConversationId,
      status: "paused",
    } as AgentRun);
    expect(await service.execute(owner, read, { source })).toMatchObject({
      status: "running",
      runState: "paused",
      runId,
    });
    expect(await service.execute(createId("run"), read, { source })).toMatchObject({
      error: "receipt_not_found",
    });
    expect(await service.execute(owner, read, { source: target })).toMatchObject({
      error: "receipt_not_found",
    });
    await database.runs.update(runId, { status: "completed" });
    expect(await service.execute(owner, read, { source })).toEqual({
      ok: true,
      id: item.id,
      status: "completed",
      runId,
    });
    expect(workflow.getSnapshot).not.toHaveBeenCalled();
  });

  it("lists currently registered top-frame tabs as exact peers", async () => {
    const { service } = setup();
    await expect(service.execute(createId("run"), { action: "peers" })).resolves.toEqual({
      ok: true,
      peers: [
        expect.objectContaining({
          hostname: "target.example",
          tab_id: "12",
          url: "https://target.example/article",
        }),
      ],
    });
  });

  it("persists notify messages and exposes them only to the addressed tab inbox", async () => {
    const { service, target } = setup();
    await service.execute(
      createId("run"),
      { action: "send", to: "target.example", payload: "核对完成", mode: "notify" },
      { source: { ...target, tabId: 7, url: "https://source.example" } },
    );

    await expect(
      service.execute(createId("run"), { action: "inbox" }, { source: target }),
    ).resolves.toMatchObject({
      ok: true,
      unread: 1,
      items: [{ from: "source.example", payload: "核对完成", mode: "notify" }],
    });
  });

  it("keeps an offline host notification for seven days and exposes it when the host opens", async () => {
    const { service, target, documents, database } = setup();
    documents.length = 0;

    await expect(
      service.execute(
        createId("run"),
        { action: "send", to: "target.example", payload: "离线通知", mode: "notify" },
        { source: { ...target, tabId: 7, url: "https://source.example" } },
      ),
    ).resolves.toMatchObject({ ok: true, status: "pending" });
    const [stored] = await database.crossPageMailbox.toArray();
    expect(stored).toMatchObject({
      targetHost: "target.example",
      expiresAt: 100 + 7 * 24 * 60 * 60 * 1_000,
    });
    expect(stored).not.toHaveProperty("targetTabId");

    documents.push(target);
    await expect(
      service.execute(createId("run"), { action: "inbox" }, { source: target }),
    ).resolves.toMatchObject({
      unread: 1,
      items: [{ payload: "离线通知" }],
    });
  });

  it("rejects run delivery when the independent auto-run permission is disabled", async () => {
    const { service, target, workflow } = setup();
    await expect(
      service.execute(
        createId("run"),
        {
          action: "send",
          to: "target.example",
          target_tab_id: "12",
          payload: "继续处理",
          mode: "run",
        },
        { source: { ...target, tabId: 7, url: "https://source.example" } },
      ),
    ).resolves.toMatchObject({ ok: false, error: "permission_required" });
    expect(workflow.continueDraft).not.toHaveBeenCalled();
  });

  it("runs an authorized targeted task and returns the terminal assistant result", async () => {
    const { service, target, workflow } = setup({ autoRun: true });
    await expect(
      service.execute(
        createId("run"),
        {
          action: "send",
          to: "target.example",
          target_tab_id: "12",
          payload: "继续处理",
          mode: "run",
          conversation_mode: "new",
          wait: true,
        },
        { source: { ...target, tabId: 7, url: "https://source.example" } },
      ),
    ).resolves.toMatchObject({ ok: true, status: "completed", result: "目标结果" });
    expect(workflow.createDraft).toHaveBeenCalledWith(
      expect.objectContaining({ tabId: 12, documentId: "target-document" }),
    );
    expect(workflow.continueDraft).toHaveBeenCalledWith(
      expect.any(String),
      expect.stringContaining("继续处理"),
      expect.objectContaining({ tabId: 12, documentId: "target-document" }),
    );
  });

  it("waits for the queued run created after an active target run", async () => {
    const { service, target, workflow, database } = setup({ autoRun: true });
    const activeRunId = createId("run");
    const queuedRunId = createId("run");
    const conversationId = createId("conversation");
    const active = {
      run: { id: activeRunId, status: "running" as const },
      conversation: { id: conversationId },
      messages: [{ role: "assistant" as const, content: "旧结果" }],
    };
    const queued = {
      run: { id: queuedRunId, status: "completed" as const },
      conversation: { id: conversationId },
      messages: [{ role: "assistant" as const, content: "排队任务结果" }],
    };
    const instructionId = createId("queue");
    workflow.enqueueInstruction.mockResolvedValue({ id: instructionId });
    await database.runs.bulkPut([
      {
        id: createId("run"),
        conversationId,
        status: "completed",
        queuedInstructionId: createId("queue"),
      },
      { id: queuedRunId, conversationId, status: "completed", queuedInstructionId: instructionId },
    ] as AgentRun[]);
    workflow.listForTab.mockResolvedValueOnce([active]).mockResolvedValue([queued, active]);
    workflow.getSnapshot.mockImplementation(async (runId: AgentRun["id"]) =>
      runId === queuedRunId ? queued : active,
    );

    await expect(
      service.execute(
        createId("run"),
        {
          action: "send",
          to: "target.example",
          target_tab_id: "12",
          payload: "排队继续",
          mode: "run",
          wait: true,
        },
        { source: { ...target, tabId: 7, url: "https://source.example" } },
      ),
    ).resolves.toMatchObject({ ok: true, status: "completed", result: "排队任务结果" });
    expect(workflow.waitForIdle).toHaveBeenCalledWith(activeRunId);
    expect(workflow.getSnapshot).toHaveBeenCalledWith(queuedRunId);
  });
});
