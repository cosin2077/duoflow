import "fake-indexeddb/auto";
import {
  type AgentRun,
  AgentRunSchema,
  type AgentSessionSnapshot,
  AgentSessionSnapshotSchema,
  ArtifactIdSchema,
  createId,
  RequestIdSchema,
  RpcResponseSchema,
  ToolCallSchema,
  toolDefinitionDigest,
} from "@duoflow/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";

import { DuoFlowDatabase } from "../../platform/storage/database";
import { ToolRegistry } from "../tools/registry";
import { FileSystemService } from "./file-system";
import { registerFileTools } from "./file-tools";
import { createAgentMessageHandler } from "./routes";

const databases: DuoFlowDatabase[] = [];

it("lists other web tabs and reads only an explicitly selected tab", async () => {
  const handler = createAgentMessageHandler({
    workflow: Promise.resolve({
      ...unusedConversationMethods(),
      start: vi.fn(),
      getSnapshot: vi.fn(),
      findLatestForTab: vi.fn(),
      steer: vi.fn(),
      stop: vi.fn(),
    }),
    documents: {
      get: () => ({
        tabId: 7,
        frameId: 0,
        documentId: "doc-7",
        url: "https://main.test/",
        navigationEpoch: 1,
        registeredAt: 1,
      }),
    },
    extensionId: "extension-id",
    listContextTabs: async () => [
      { id: 7, title: "Current", url: "https://main.test/" },
      { id: 8, title: "Other", url: "https://other.test/" },
      { id: 9, title: "Internal", url: "chrome://settings" },
    ],
    readContextTab: async (id) => ({
      title: "Other",
      url: "https://other.test/",
      text: `tab ${id}`,
    }),
  });
  const sender = { id: "extension-id", url: "https://main.test/", tab: { id: 7 } };
  const tabs = await handler(request("agent.context.tabs", {}), sender);
  expect(tabs.ok).toBe(true);
  if (!tabs.ok) throw new Error(tabs.error.message);
  expect(tabs.value).toEqual([{ id: 8, title: "Other", url: "https://other.test/" }]);
  const page = await handler(request("agent.context.read", { tabId: 8 }), sender);
  expect(page.ok).toBe(true);
  if (!page.ok) throw new Error(page.error.message);
  expect(page.value).toMatchObject({
    text: "tab 8",
  });
  expect((await handler(request("agent.context.read", { tabId: 7 }), sender)).ok).toBe(false);
});

afterEach(async () => {
  await Promise.all(databases.splice(0).map((database) => database.delete()));
});

function request(method: string, params: unknown) {
  return {
    version: 1 as const,
    id: RequestIdSchema.parse(createId("request")),
    method,
    params,
  };
}

function run(tabId: number): AgentRun {
  return AgentRunSchema.parse({
    id: createId("run"),
    sessionId: createId("session"),
    conversationId: createId("conversation"),
    mode: "guarded",
    status: "running",
    target: { tabId, frameId: 0, documentId: "document-1", url: "https://example.test/" },
    revision: 1,
    eventSequence: 1,
    createdAt: 1,
    updatedAt: 1,
  });
}

function unusedConversationMethods() {
  const unused = async (): Promise<never> => {
    throw new Error("unused conversation route");
  };
  return {
    createDraft: vi.fn(unused),
    continueDraft: vi.fn(unused),
    listForTab: vi.fn(async () => []),
    listTaskTitles: vi.fn(async () => []),
    renameConversation: vi.fn(unused),
    setMessageCollapsed: vi.fn(unused),
    getAutoSteeringPrompt: vi.fn(async () => ({ text: "", source: "builtin" as const })),
    setAutoSteeringPrompt: vi.fn(unused),
    forkConversation: vi.fn(unused),
    restartConversation: vi.fn(unused),
    compact: vi.fn(unused),
    retryConversationSave: vi.fn(unused),
    dismissTaskError: vi.fn(unused),
    deleteConversation: vi.fn(async () => undefined),
    listQueuedInstructions: vi.fn(async () => []),
    enqueueInstruction: vi.fn(unused),
    updateQueuedInstruction: vi.fn(unused),
    removeQueuedInstruction: vi.fn(async () => undefined),
    reorderQueuedInstructions: vi.fn(async () => []),
    steerQueuedInstruction: vi.fn(async () => undefined),
    runQueuedInstruction: vi.fn(unused),
    recoveryPending: vi.fn(async () => false),
    resolveRecovery: vi.fn(unused),
    resumeAutomation: vi.fn(async () => undefined),
  };
}

describe("agent message routes", () => {
  it("only allows a confirmed continuation through the side panel to its expected live page", async () => {
    const previous = run(7);
    const snapshot = {
      run: previous,
      conversation: { id: previous.conversationId },
    } as AgentSessionSnapshot;
    const document = {
      tabId: 8,
      frameId: 0,
      documentId: "document-2",
      url: "https://next.test/page",
      navigationEpoch: 2,
      registeredAt: 1,
    };
    let liveTab: { url: string } | undefined = { url: document.url };
    const workflow = {
      ...unusedConversationMethods(),
      start: vi.fn(),
      getSnapshot: vi.fn(async () => snapshot),
      findLatestForTab: vi.fn(),
      steer: vi.fn(),
      stop: vi.fn(),
      continueDraft: vi.fn(async () => snapshot),
      restartConversation: vi.fn(async () => snapshot),
    };
    const handler = createAgentMessageHandler({
      workflow: Promise.resolve(workflow),
      documents: { get: () => document },
      resolveTargetTab: async () => liveTab,
      extensionId: "extension-id",
    });
    const sender = { id: "extension-id", url: "chrome-extension://extension-id/sidepanel.html" };
    const send = (previousTabId?: number, senderUrl = sender.url) =>
      handler(
        request("agent.start", {
          prompt: "继续",
          runId: previous.id,
          ...(senderUrl === sender.url ? { targetTabId: 8 } : {}),
          pageBinding: {
            url: document.url,
            ...(previousTabId === undefined ? {} : { previousTabId }),
          },
        }),
        { ...sender, url: senderUrl },
      );

    await expect(send(7, "https://next.test/page")).resolves.toMatchObject({
      ok: false,
      error: { code: "PERMISSION_DENIED" },
    });
    await expect(send(9)).resolves.toMatchObject({
      ok: false,
      error: { code: "PERMISSION_DENIED" },
    });
    liveTab = { url: "https://next.test/changed" };
    await expect(send(7)).resolves.toMatchObject({ ok: false, error: { code: "STALE_TARGET" } });
    liveTab = undefined;
    await expect(send(7)).resolves.toMatchObject({
      ok: false,
      error: { code: "PERMISSION_DENIED" },
    });
    expect(workflow.continueDraft).not.toHaveBeenCalled();
    expect(workflow.resumeAutomation).not.toHaveBeenCalled();

    liveTab = { url: `${document.url}#anchor` };
    await expect(send(7)).resolves.toMatchObject({ ok: true });
    expect(workflow.continueDraft).toHaveBeenCalledExactlyOnceWith(
      previous.id,
      "继续",
      expect.objectContaining({
        tabId: 8,
        url: document.url,
        documentId: document.documentId,
      }),
      [],
    );

    const legacy = {
      ...snapshot,
      run: AgentRunSchema.parse({ ...previous, status: "completed", target: undefined }),
    };
    workflow.getSnapshot.mockResolvedValueOnce(legacy);
    await expect(send()).resolves.toMatchObject({ ok: true });
    expect(workflow.continueDraft).toHaveBeenCalledTimes(2);
    workflow.getSnapshot.mockResolvedValueOnce(legacy);
    await expect(send(7)).resolves.toMatchObject({
      ok: false,
      error: { code: "PERMISSION_DENIED" },
    });
    expect(workflow.continueDraft).toHaveBeenCalledTimes(2);

    // Regenerating after the conversation navigated to a new page succeeds as long as the live
    // tab still matches the resolved target document.
    workflow.getSnapshot.mockResolvedValueOnce({
      ...snapshot,
      run: run(8),
    });
    const migratedRestart = await handler(
      request("agent.restart", {
        runId: previous.id,
        targetTabId: 8,
        messageId: createId("message"),
        action: "regenerate",
      }),
      sender,
    );
    expect(migratedRestart).toMatchObject({ ok: true });
    expect(workflow.restartConversation).toHaveBeenCalledTimes(1);

    // If the live tab actually navigated away from the resolved document mid-flight, reject as stale.
    liveTab = { url: "https://next.test/raced-away" };
    workflow.getSnapshot.mockResolvedValueOnce({
      ...snapshot,
      run: run(8),
    });
    const response = await handler(
      request("agent.restart", {
        runId: previous.id,
        targetTabId: 8,
        messageId: createId("message"),
        action: "regenerate",
      }),
      sender,
    );
    expect(response).toMatchObject({ ok: false, error: { code: "STALE_TARGET" } });
    expect(workflow.restartConversation).toHaveBeenCalledTimes(1);
  });

  it("serves persisted create_file outputs from authorized run workspaces only", async () => {
    const database = new DuoFlowDatabase(`agent-files-routes-${crypto.randomUUID()}`);
    databases.push(database);
    const filesystem = new FileSystemService(database);
    const primaryRun = run(7);
    const otherConversationRun = run(7);
    const localFileRunBase = run(7);
    const localFileRun = AgentRunSchema.parse({
      ...localFileRunBase,
      target: { ...localFileRunBase.target, url: "file:///tmp/wa-review.html" },
    });
    const snapshotFor = (activeRun: AgentRun) =>
      AgentSessionSnapshotSchema.parse({
        run: activeRun,
        conversation: {
          id: activeRun.conversationId,
          title: "File route fixture",
          messageIds: [],
          createdAt: 1,
          updatedAt: 1,
          revision: 1,
        },
        messages: [],
      });
    const snapshots = new Map([
      [primaryRun.id, snapshotFor(primaryRun)],
      [otherConversationRun.id, snapshotFor(otherConversationRun)],
      [localFileRun.id, snapshotFor(localFileRun)],
    ]);
    const workflow = {
      ...unusedConversationMethods(),
      start: vi.fn(),
      getSnapshot: vi.fn(async (runId: AgentRun["id"]) => snapshots.get(runId)),
      findLatestForTab: vi.fn(async () => undefined),
      steer: vi.fn(),
      stop: vi.fn(async () => undefined),
    };
    const handler = createAgentMessageHandler({
      workflow: Promise.resolve(workflow),
      documents: { get: () => undefined },
      extensionId: "extension-id",
      getFileSystem: () => filesystem,
    });
    const sidePanelSender = {
      id: "extension-id",
      url: "chrome-extension://extension-id/sidepanel.html",
      documentId: "sidepanel-document",
      frameId: 0,
    };
    const registry = registerFileTools(
      new ToolRegistry(),
      {
        create: async () => {
          throw new Error("FileSystem should own this write");
        },
      },
      async () => undefined,
      {
        cdp: {
          acquire: async () => {
            throw new Error("CDP is unused by create_file");
          },
        },
        fileSystem: filesystem,
      },
    );
    const createFileTool = registry.get("create_file");
    if (!createFileTool) throw new Error("create_file tool is unavailable");
    const createFileCall = ToolCallSchema.parse({
      id: createId("tool"),
      runId: primaryRun.id,
      name: "create_file",
      arguments: { filename: "wa-review.txt", content: "WA_REVIEW_20261101" },
      capability: createFileTool.definition.capability,
      definitionDigest: await toolDefinitionDigest(createFileTool.definition),
      status: "planned",
      idempotencyKey: crypto.randomUUID(),
      createdAt: 1,
      updatedAt: 1,
    });
    const createResult = await createFileTool.execute(createFileCall, {
      site: primaryRun.target?.url ?? "about:blank",
      conversationId: primaryRun.conversationId,
    });
    const created = JSON.parse(createResult.observation) as {
      ok: boolean;
      fileRef: string;
      file: { path: string; revision: string };
    };
    expect(created).toMatchObject({
      ok: true,
      file: { path: expect.stringContaining("wa-review.txt") },
    });
    const localFileCall = ToolCallSchema.parse({
      id: createId("tool"),
      runId: localFileRun.id,
      name: "create_file",
      arguments: { filename: "local-page.txt", content: "LOCAL_FILE_WORKSPACE" },
      capability: createFileTool.definition.capability,
      definitionDigest: await toolDefinitionDigest(createFileTool.definition),
      status: "planned",
      idempotencyKey: crypto.randomUUID(),
      createdAt: 1,
      updatedAt: 1,
    });
    await createFileTool.execute(localFileCall, {
      site: localFileRun.target?.url ?? "about:blank",
      conversationId: localFileRun.conversationId,
    });

    const list = await handler(
      request("agent.files.list", { runId: primaryRun.id, recursive: true }),
      sidePanelSender,
    );
    expect(list).toMatchObject({ ok: true, value: { total: 2 } });
    if (!list.ok) throw new Error("Sidepanel file listing failed");
    expect(
      (list.value as { entries: Array<{ fileRef?: string }> }).entries.some(
        (entry) => entry.fileRef === created.fileRef,
      ),
    ).toBe(true);

    const localFileList = await handler(
      request("agent.files.list", { runId: localFileRun.id, recursive: true }),
      {
        id: "extension-id",
        url: "file:///tmp/wa-review.html",
        documentId: "local-file-document",
        frameId: 0,
        tab: { id: 7 },
      },
    );
    expect(localFileList).toMatchObject({ ok: true, value: { total: 2 } });
    const httpSenderForFileRun = await handler(
      request("agent.files.list", { runId: localFileRun.id }),
      {
        id: "extension-id",
        url: "https://example.test/",
        documentId: "http-document-for-file-run",
        frameId: 0,
        tab: { id: 7 },
      },
    );
    expect(httpSenderForFileRun).toMatchObject({
      ok: false,
      error: { code: "PERMISSION_DENIED" },
    });

    const info = await handler(
      request("agent.files.info", { runId: primaryRun.id }),
      sidePanelSender,
    );
    expect(info).toMatchObject({
      ok: true,
      value: {
        workspaceId: `origin:https://example.test:conversation:${primaryRun.conversationId}`,
        entries: 1,
        usage: { workspaceBytes: 18 },
      },
    });

    const read = await handler(
      request("agent.files.read", { runId: primaryRun.id, fileRef: created.fileRef }),
      sidePanelSender,
    );
    expect(read).toMatchObject({ ok: true, value: { content: "WA_REVIEW_20261101" } });
    const download = await handler(
      request("agent.files.download", { runId: primaryRun.id, fileRef: created.fileRef }),
      sidePanelSender,
    );
    expect(download).toMatchObject({ ok: true, value: { file: { path: created.file.path } } });

    const otherList = await handler(
      request("agent.files.list", { runId: otherConversationRun.id, recursive: true }),
      sidePanelSender,
    );
    expect(otherList).toMatchObject({ ok: true, value: { total: 0 } });
    const otherInfo = await handler(
      request("agent.files.info", { runId: otherConversationRun.id }),
      sidePanelSender,
    );
    expect(otherInfo).toMatchObject({
      ok: true,
      value: { entries: 0, usage: { workspaceBytes: 0 } },
    });
    const crossConversationRead = await handler(
      request("agent.files.read", { runId: otherConversationRun.id, fileRef: created.fileRef }),
      sidePanelSender,
    );
    expect(crossConversationRead).toMatchObject({ ok: false });

    const sameTabSameOriginList = await handler(
      request("agent.files.list", { runId: primaryRun.id, recursive: true }),
      {
        id: "extension-id",
        url: "https://example.test/another-page",
        documentId: "same-origin-document",
        frameId: 0,
        tab: { id: 7 },
      },
    );
    expect(sameTabSameOriginList).toMatchObject({ ok: true, value: { total: 2 } });

    const crossTabList = await handler(request("agent.files.list", { runId: primaryRun.id }), {
      id: "extension-id",
      url: "https://example.test/",
      documentId: "content-document",
      frameId: 0,
      tab: { id: 99 },
    });
    expect(crossTabList).toMatchObject({ ok: false, error: { code: "PERMISSION_DENIED" } });
    const crossOriginList = await handler(request("agent.files.list", { runId: primaryRun.id }), {
      id: "extension-id",
      url: "https://other.test/",
      documentId: "other-origin-document",
      frameId: 0,
      tab: { id: 7 },
    });
    expect(crossOriginList).toMatchObject({ ok: false, error: { code: "PERMISSION_DENIED" } });
    const opaqueOriginList = await handler(request("agent.files.list", { runId: primaryRun.id }), {
      id: "extension-id",
      url: "about:blank",
      documentId: "opaque-origin-document",
      frameId: 0,
      tab: { id: 7 },
    });
    expect(opaqueOriginList).toMatchObject({ ok: false, error: { code: "PERMISSION_DENIED" } });

    const clearOther = await handler(
      request("agent.files.clear", { runId: otherConversationRun.id, confirmed: true }),
      sidePanelSender,
    );
    expect(clearOther).toMatchObject({ ok: true });
    const primaryAfterOtherClear = await handler(
      request("agent.files.list", { runId: primaryRun.id, recursive: true }),
      sidePanelSender,
    );
    expect(primaryAfterOtherClear).toMatchObject({ ok: true, value: { total: 2 } });

    const remove = await handler(
      request("agent.files.remove", {
        runId: primaryRun.id,
        fileRef: created.fileRef,
        expectedRevision: created.file.revision,
      }),
      sidePanelSender,
    );
    expect(remove).toMatchObject({ ok: true });
  });

  it("reads successive chunks of one file through the sidepanel without an operation-id collision", async () => {
    const database = new DuoFlowDatabase(`agent-files-read-pages-${crypto.randomUUID()}`);
    databases.push(database);
    const filesystem = new FileSystemService(database);
    const activeRun = run(7);
    const snapshot = AgentSessionSnapshotSchema.parse({
      run: activeRun,
      conversation: {
        id: activeRun.conversationId,
        title: "Paged read fixture",
        messageIds: [],
        createdAt: 1,
        updatedAt: 1,
        revision: 1,
      },
      messages: [],
    });
    const workflow = {
      ...unusedConversationMethods(),
      start: vi.fn(),
      getSnapshot: vi.fn(async () => snapshot),
      findLatestForTab: vi.fn(async () => undefined),
      steer: vi.fn(),
      stop: vi.fn(async () => undefined),
    };
    const handler = createAgentMessageHandler({
      workflow: Promise.resolve(workflow),
      documents: { get: () => undefined },
      extensionId: "extension-id",
      getFileSystem: () => filesystem,
    });
    const sidePanelSender = {
      id: "extension-id",
      url: "chrome-extension://extension-id/sidepanel.html",
      documentId: "sidepanel-document",
      frameId: 0,
    };
    const workspaceId = `origin:https://example.test:conversation:${activeRun.conversationId}`;
    const content = "0123456789".repeat(200);
    const written = (await filesystem.execute(
      { action: "write", path: "outputs/paged.txt", content },
      { workspaceId },
    )) as { file: { fileRef: string } };

    const first = await handler(
      request("agent.files.read", {
        runId: activeRun.id,
        fileRef: written.file.fileRef,
        range: { offset: 0, limit: 100 },
      }),
      sidePanelSender,
    );
    expect(first).toMatchObject({ ok: true, value: { content: content.slice(0, 100) } });
    const second = await handler(
      request("agent.files.read", {
        runId: activeRun.id,
        fileRef: written.file.fileRef,
        range: { offset: 100, limit: 100 },
      }),
      sidePanelSender,
    );
    expect(second).toMatchObject({ ok: true, value: { content: content.slice(100, 200) } });
    const repeatFirst = await handler(
      request("agent.files.read", {
        runId: activeRun.id,
        fileRef: written.file.fileRef,
        range: { offset: 0, limit: 100 },
      }),
      sidePanelSender,
    );
    // 同一段重复读取仍命中幂等缓存，结果一致。
    expect(repeatFirst).toMatchObject({ ok: true, value: { content: content.slice(0, 100) } });
  });

  it("serializes an empty current conversation as an explicit null value", async () => {
    const workflow = {
      ...unusedConversationMethods(),
      start: vi.fn(),
      getSnapshot: vi.fn(),
      findLatestForTab: vi.fn(async () => undefined),
      steer: vi.fn(),
      stop: vi.fn(async () => undefined),
    };
    const handler = createAgentMessageHandler({
      workflow: Promise.resolve(workflow),
      documents: { get: () => undefined },
      extensionId: "extension-id",
    });

    const response = await handler(request("agent.current", {}), {
      id: "extension-id",
      tab: { id: 7, windowId: 3 },
    });

    expect(response).toEqual({
      version: 1,
      id: expect.any(String),
      ok: true,
      value: null,
    });
  });

  it("rechecks Tab ownership after computing an async UI context estimate", async () => {
    const activeRun = run(7);
    const snapshot = AgentSessionSnapshotSchema.parse({
      run: activeRun,
      conversation: {
        id: activeRun.conversationId,
        title: "fixture",
        createdAt: 1,
        updatedAt: 1,
        revision: 1,
      },
      messages: [],
    });
    const moved = {
      ...snapshot,
      run: AgentRunSchema.parse({ ...activeRun, target: { ...activeRun.target, tabId: 9 } }),
    };
    const workflow = {
      ...unusedConversationMethods(),
      start: vi.fn(),
      getSnapshot: vi.fn().mockResolvedValueOnce(snapshot).mockResolvedValue(moved),
      findLatestForTab: vi.fn(async () => snapshot),
      steer: vi.fn(),
      stop: vi.fn(async () => undefined),
    };
    const handler = createAgentMessageHandler({
      workflow: Promise.resolve(workflow),
      documents: { get: () => undefined },
      extensionId: "extension-id",
    });
    const result = await handler(request("agent.get", { runId: activeRun.id }), {
      id: "extension-id",
      tab: { id: 7 },
    });
    expect(result).toMatchObject({ ok: false, error: { code: "PERMISSION_DENIED" } });
    expect(result).not.toHaveProperty("value");
  });

  it("starts trajectory recording only through the run's bound page tab", async () => {
    const activeRun = run(7);
    const snapshot = AgentSessionSnapshotSchema.parse({
      run: activeRun,
      conversation: {
        id: activeRun.conversationId,
        title: "Current task",
        messageIds: [],
        createdAt: 1,
        updatedAt: 1,
        revision: 1,
      },
      messages: [],
    });
    const startTrajectoryRecording = vi.fn(async () => true);
    const workflow = {
      ...unusedConversationMethods(),
      start: vi.fn(),
      getSnapshot: vi.fn(async () => snapshot),
      findLatestForTab: vi.fn(),
      startTrajectoryRecording,
      steer: vi.fn(),
      stop: vi.fn(),
    };
    const handler = createAgentMessageHandler({
      workflow: Promise.resolve(workflow),
      documents: {
        get: () => ({
          tabId: 7,
          frameId: 0,
          documentId: "document-1",
          url: "https://example.test/",
          navigationEpoch: 1,
          registeredAt: 1,
        }),
      },
      extensionId: "extension-id",
    });

    const response = RpcResponseSchema.parse(
      await handler(request("agent.trajectory.start", { runId: activeRun.id }), {
        id: "extension-id",
        url: "https://example.test/",
        frameId: 0,
        tab: { id: 7 },
      }),
    );

    expect(response).toMatchObject({ ok: true, value: true });
    expect(startTrajectoryRecording).toHaveBeenCalledWith(activeRun.id);
  });

  it("exports the selected conversation's trajectory from the owning page tab", async () => {
    const activeRun = run(7);
    const snapshot = AgentSessionSnapshotSchema.parse({
      run: activeRun,
      conversation: {
        id: activeRun.conversationId,
        title: "Current task",
        messageIds: [],
        createdAt: 1,
        updatedAt: 1,
        revision: 1,
      },
      messages: [],
    });
    const exportTrajectory = vi.fn(async () => ({ downloadId: 42, traceCount: 2 }));
    const workflow = {
      ...unusedConversationMethods(),
      start: vi.fn(),
      getSnapshot: vi.fn(async () => snapshot),
      findLatestForTab: vi.fn(),
      steer: vi.fn(),
      stop: vi.fn(),
    };
    const handler = createAgentMessageHandler({
      workflow: Promise.resolve(workflow),
      documents: {
        get: () => ({
          tabId: 7,
          frameId: 0,
          documentId: "document-1",
          url: "https://example.test/",
          navigationEpoch: 1,
          registeredAt: 1,
        }),
      },
      extensionId: "extension-id",
      exportTrajectory,
    });

    const response = RpcResponseSchema.parse(
      await handler(request("trajectory.export-conversation", { runId: activeRun.id }), {
        id: "extension-id",
        url: "https://example.test/",
        frameId: 0,
        tab: { id: 7 },
      }),
    );

    expect(response).toMatchObject({ ok: true, value: { downloadId: 42, traceCount: 2 } });
    expect(exportTrajectory).toHaveBeenCalledWith({
      conversationId: activeRun.conversationId,
      title: "Current task",
    });
  });

  it("recovers a missing document binding after the extension worker restarts", async () => {
    const startedRun = run(7);
    const snapshot = AgentSessionSnapshotSchema.parse({
      run: startedRun,
      conversation: {
        id: startedRun.conversationId,
        title: "Read title",
        messageIds: [],
        createdAt: 1,
        updatedAt: 1,
        revision: 1,
      },
      messages: [],
    });
    const workflow = {
      ...unusedConversationMethods(),
      start: vi.fn(async () => snapshot),
      getSnapshot: vi.fn(async () => snapshot),
      findLatestForTab: vi.fn(async () => undefined),
      steer: vi.fn(),
      stop: vi.fn(async () => undefined),
    };
    const recovered = {
      tabId: 7,
      frameId: 0,
      documentId: "recovered-document",
      url: "https://example.test/",
      navigationEpoch: 1,
      registeredAt: 2,
    };
    const recoverDocument = vi.fn(async () => recovered);
    const handler = createAgentMessageHandler({
      workflow: Promise.resolve(workflow),
      documents: { get: () => undefined },
      extensionId: "extension-id",
      recoverDocument,
    });

    const response = RpcResponseSchema.parse(
      await handler(request("agent.start", { prompt: "Read title" }), {
        id: "extension-id",
        url: "https://example.test/",
        documentId: "chrome-document",
        frameId: 0,
        tab: { id: 7, windowId: 3 },
      }),
    );

    expect(response.ok).toBe(true);
    expect(recoverDocument).toHaveBeenCalledWith({
      tabId: 7,
      frameId: 0,
      chromeDocumentId: "chrome-document",
      url: "https://example.test/",
    });
    expect(workflow.start).toHaveBeenCalledWith(
      expect.objectContaining({
        target: expect.objectContaining({ documentId: "recovered-document" }),
      }),
    );
  });

  it("refreshes a registered document missing chromeDocumentId so screenshot UI isolation succeeds", async () => {
    const startedRun = run(7);
    const snapshot = AgentSessionSnapshotSchema.parse({
      run: startedRun,
      conversation: {
        id: startedRun.conversationId,
        title: "Take screenshot",
        messageIds: [],
        createdAt: 1,
        updatedAt: 1,
        revision: 1,
      },
      messages: [],
    });
    const workflow = {
      ...unusedConversationMethods(),
      start: vi.fn(async () => snapshot),
      getSnapshot: vi.fn(async () => snapshot),
      findLatestForTab: vi.fn(async () => undefined),
      steer: vi.fn(),
      stop: vi.fn(async () => undefined),
    };
    const existingWithoutChromeId = {
      tabId: 7,
      frameId: 0,
      documentId: "existing-document",
      url: "https://studio.example.com/editor",
      navigationEpoch: 1,
      registeredAt: 1,
    };
    const refreshed = {
      ...existingWithoutChromeId,
      chromeDocumentId: "chrome-doc-studio",
      registeredAt: 2,
    };
    const recoverDocument = vi.fn(async () => refreshed);
    const handler = createAgentMessageHandler({
      workflow: Promise.resolve(workflow),
      documents: { get: () => existingWithoutChromeId },
      extensionId: "extension-id",
      recoverDocument,
    });

    const response = RpcResponseSchema.parse(
      await handler(request("agent.start", { prompt: "Take screenshot", targetTabId: 7 }), {
        id: "extension-id",
        url: "chrome-extension://extension-id/sidepanel.html",
        documentId: "sidepanel-doc",
      }),
    );

    expect(response.ok).toBe(true);
    expect(recoverDocument).toHaveBeenCalledWith({
      tabId: 7,
      frameId: 0,
      url: "https://studio.example.com/editor",
    });
    expect(workflow.start).toHaveBeenCalledWith(
      expect.objectContaining({
        target: expect.objectContaining({
          tabId: 7,
          documentId: "existing-document",
          chromeDocumentId: "chrome-doc-studio",
        }),
      }),
    );
  });

  it("returns the first schema issue in Chinese when agent parameters are invalid", async () => {
    const handler = createAgentMessageHandler({
      workflow: Promise.resolve({
        ...unusedConversationMethods(),
        start: vi.fn(),
        getSnapshot: vi.fn(),
        findLatestForTab: vi.fn(),
        steer: vi.fn(),
        stop: vi.fn(),
      }),
      documents: { get: () => undefined },
      extensionId: "extension-id",
    });

    const response = RpcResponseSchema.parse(
      await handler(request("agent.start", { prompt: "" }), {
        id: "extension-id",
        url: "https://example.test/",
        tab: { id: 7, windowId: 3 },
      }),
    );

    expect(response).toMatchObject({
      ok: false,
      error: { code: "INVALID_MESSAGE" },
    });
    if (!response.ok) expect(response.error.message).toMatch(/^参数无效：/);
  });

  it("binds a content-script start request to its registered sender document", async () => {
    const artifactId = ArtifactIdSchema.parse(createId("artifact"));
    const startedRun = run(7);
    const snapshot = AgentSessionSnapshotSchema.parse({
      run: startedRun,
      conversation: {
        id: startedRun.conversationId,
        title: "Read title",
        messageIds: [],
        createdAt: 1,
        updatedAt: 1,
        revision: 1,
      },
      messages: [],
    });
    const workflow = {
      ...unusedConversationMethods(),
      start: vi.fn(async () => snapshot),
      getSnapshot: vi.fn(async () => snapshot),
      findLatestForTab: vi.fn(async () => undefined),
      steer: vi.fn(),
      stop: vi.fn(async () => undefined),
    };
    const handler = createAgentMessageHandler({
      workflow: Promise.resolve(workflow),
      documents: {
        get: () => ({
          tabId: 7,
          frameId: 0,
          documentId: "document-1",
          chromeDocumentId: "chrome-document-1",
          url: "https://example.test/",
          navigationEpoch: 2,
          registeredAt: 1,
        }),
      },
      extensionId: "extension-id",
    });

    const response = RpcResponseSchema.parse(
      await handler(
        request("agent.start", {
          prompt: "Read title",
          artifactIds: [artifactId],
          conversationId: startedRun.conversationId,
        }),
        {
          id: "extension-id",
          url: "https://example.test/",
          frameId: 0,
          tab: { id: 7, windowId: 3 },
        },
      ),
    );

    expect(response.ok).toBe(true);
    expect(workflow.start).toHaveBeenCalledWith({
      prompt: "Read title",
      artifactIds: [artifactId],
      conversationId: startedRun.conversationId,
      target: {
        tabId: 7,
        windowId: 3,
        frameId: 0,
        documentId: "document-1",
        chromeDocumentId: "chrome-document-1",
        url: "https://example.test/",
        navigationEpoch: 2,
      },
    });
  });

  it("forwards a page selection as transient environment context", async () => {
    const startedRun = run(7);
    const snapshot = AgentSessionSnapshotSchema.parse({
      run: startedRun,
      conversation: {
        id: startedRun.conversationId,
        title: "解释选区",
        messageIds: [],
        createdAt: 1,
        updatedAt: 1,
        revision: 1,
      },
      messages: [],
    });
    const workflow = {
      ...unusedConversationMethods(),
      start: vi.fn(async () => snapshot),
      getSnapshot: vi.fn(async () => snapshot),
      findLatestForTab: vi.fn(async () => undefined),
      steer: vi.fn(),
      stop: vi.fn(async () => undefined),
    };
    const handler = createAgentMessageHandler({
      workflow: Promise.resolve(workflow),
      documents: {
        get: () => ({
          tabId: 7,
          frameId: 0,
          documentId: "document-1",
          url: "https://example.test/article",
          navigationEpoch: 2,
          registeredAt: 1,
        }),
      },
      extensionId: "extension-id",
    });
    const environment = {
      selection: {
        text: "需要解释的原文",
        elementTag: "p",
        elementText: "需要解释的原文",
      },
    };

    const response = RpcResponseSchema.parse(
      await handler(request("agent.start", { prompt: "解释它", environment }), {
        id: "extension-id",
        url: "https://example.test/article",
        frameId: 0,
        tab: { id: 7, windowId: 3 },
      }),
    );

    expect(response.ok).toBe(true);
    expect(workflow.start).toHaveBeenCalledWith({
      prompt: "解释它",
      artifactIds: [],
      environment,
      target: {
        tabId: 7,
        windowId: 3,
        frameId: 0,
        documentId: "document-1",
        url: "https://example.test/article",
        navigationEpoch: 2,
      },
    });
  });

  it("routes the complete page conversation lifecycle through the sender tab", async () => {
    const draftRun = run(7);
    const snapshot = AgentSessionSnapshotSchema.parse({
      run: draftRun,
      conversation: {
        id: draftRun.conversationId,
        title: "新对话",
        messageIds: [],
        createdAt: 1,
        updatedAt: 1,
        revision: 0,
      },
      messages: [],
    });
    const messageId = createId("message");
    const workflow = {
      ...unusedConversationMethods(),
      start: vi.fn(async () => snapshot),
      continueDraft: vi.fn(async () => snapshot),
      createDraft: vi.fn(async () => snapshot),
      listForTab: vi.fn(async () => [snapshot]),
      renameConversation: vi.fn(async () => snapshot),
      setMessageCollapsed: vi.fn(async () => snapshot),
      forkConversation: vi.fn(async () => snapshot),
      restartConversation: vi.fn(async () => snapshot),
      compact: vi.fn(async () => snapshot),
      retryConversationSave: vi.fn(async () => snapshot),
      dismissTaskError: vi.fn(async () => snapshot),
      recoveryPending: vi.fn(async () => true),
      resolveRecovery: vi.fn(async () => snapshot),
      deleteConversation: vi.fn(async () => undefined),
      getSnapshot: vi.fn(async () => snapshot),
      findLatestForTab: vi.fn(async () => snapshot),
      steer: vi.fn(),
      stop: vi.fn(async () => undefined),
    };
    const document = {
      tabId: 7,
      frameId: 0,
      documentId: "document-1",
      url: "https://example.test/",
      navigationEpoch: 2,
      registeredAt: 1,
    };
    const handler = createAgentMessageHandler({
      workflow: Promise.resolve(workflow),
      documents: { get: () => document },
      extensionId: "extension-id",
    });
    const sender = {
      id: "extension-id",
      url: "https://example.test/",
      frameId: 0,
      tab: { id: 7, windowId: 3 },
    };

    await handler(request("agent.list", {}), sender);
    await handler(request("agent.new", { reuseEmpty: true }), sender);
    await handler(request("agent.start", { prompt: "继续", runId: draftRun.id }), sender);
    await handler(request("agent.rename", { runId: draftRun.id, title: "研究" }), sender);
    await handler(
      request("agent.message.collapse", { runId: draftRun.id, messageId, collapsed: true }),
      sender,
    );
    await handler(request("agent.fork", { runId: draftRun.id, messageId }), sender);
    await handler(
      request("agent.restart", {
        runId: draftRun.id,
        messageId,
        action: "edit",
        prompt: "修改后的问题",
      }),
      sender,
    );
    await handler(request("agent.delete", { runId: draftRun.id }), sender);
    await handler(request("agent.compact", { runId: draftRun.id }), sender);
    await handler(request("agent.save.retry", { runId: draftRun.id }), sender);
    await handler(request("agent.error.dismiss", { runId: draftRun.id }), sender);
    await handler(request("agent.recovery.get", { runId: draftRun.id }), sender);
    await handler(
      request("agent.recovery.resolve", { runId: draftRun.id, decision: "resume" }),
      sender,
    );

    const target = {
      tabId: 7,
      windowId: 3,
      frameId: 0,
      documentId: "document-1",
      url: "https://example.test/",
      navigationEpoch: 2,
    };
    expect(workflow.listForTab).toHaveBeenCalledWith(7);
    expect(workflow.createDraft).toHaveBeenCalledWith(target, undefined, { reuseEmpty: true });
    expect(workflow.continueDraft).toHaveBeenCalledWith(draftRun.id, "继续", target, []);
    expect(workflow.renameConversation).toHaveBeenCalledWith(draftRun.id, "研究");
    expect(workflow.setMessageCollapsed).toHaveBeenCalledWith(draftRun.id, messageId, true);
    expect(workflow.forkConversation).toHaveBeenCalledWith(draftRun.id, messageId, target);
    expect(workflow.restartConversation).toHaveBeenCalledWith(
      draftRun.id,
      messageId,
      { action: "edit", prompt: "修改后的问题" },
      target,
    );
    expect(workflow.deleteConversation).toHaveBeenCalledWith(draftRun.id);
    expect(workflow.compact).toHaveBeenCalledWith(draftRun.id, "normal");
    expect(workflow.retryConversationSave).toHaveBeenCalledWith(draftRun.id);
    expect(workflow.dismissTaskError).toHaveBeenCalledWith(draftRun.id);
    expect(workflow.recoveryPending).toHaveBeenCalledWith(draftRun.id);
    expect(workflow.resolveRecovery).toHaveBeenCalledWith(draftRun.id, "resume");
  });

  it("filters cross-origin conversations when agent.list is called from untrusted content pages", async () => {
    const hnRun = {
      ...run(7),
      target: { tabId: 7, url: "https://news.ycombinator.com/item", documentId: "doc-hn" },
    };
    const hnSnapshot = AgentSessionSnapshotSchema.parse({
      run: hnRun,
      conversation: {
        id: hnRun.conversationId,
        title: "HN 会话",
        messageIds: [],
        createdAt: 1,
        updatedAt: 1,
        revision: 0,
      },
      messages: [],
    });
    const exampleRun = {
      ...run(7),
      target: { tabId: 7, url: "https://example.test/article", documentId: "doc-ex" },
    };
    const exampleSnapshot = AgentSessionSnapshotSchema.parse({
      run: exampleRun,
      conversation: {
        id: exampleRun.conversationId,
        title: "Example 会话",
        messageIds: [],
        createdAt: 1,
        updatedAt: 1,
        revision: 0,
      },
      messages: [],
    });
    const workflow = {
      ...unusedConversationMethods(),
      start: vi.fn(),
      getSnapshot: vi.fn(),
      findLatestForTab: vi.fn(),
      steer: vi.fn(),
      stop: vi.fn(),
      listForTab: vi.fn(async () => [hnSnapshot, exampleSnapshot]),
    };
    const handler = createAgentMessageHandler({
      workflow: Promise.resolve(workflow),
      documents: { get: () => undefined },
      extensionId: "extension-id",
    });
    const sender = {
      id: "extension-id",
      url: "https://example.test/page",
      frameId: 0,
      tab: { id: 7, windowId: 1 },
    };
    const response = await handler(request("agent.list", {}), sender);
    expect(response).toMatchObject({
      ok: true,
      value: [exampleSnapshot],
    });
  });

  it("returns task titles to the trusted side panel and refuses them on a web page", async () => {
    const workflow = {
      ...unusedConversationMethods(),
      start: vi.fn(),
      getSnapshot: vi.fn(),
      findLatestForTab: vi.fn(),
      steer: vi.fn(),
      stop: vi.fn(),
      listTaskTitles: vi.fn(async () => {
        const runId = createId("run");
        return [{ runId, title: "整理新闻" }];
      }),
    };
    const handler = createAgentMessageHandler({
      workflow: Promise.resolve(workflow),
      documents: { get: () => undefined },
      extensionId: "extension-id",
    });
    const trusted = await handler(request("agent.task-titles", {}), {
      id: "extension-id",
      url: "chrome-extension://extension-id/sidepanel.html",
    });
    expect(trusted).toMatchObject({
      ok: true,
      value: [{ title: "整理新闻" }],
    });
    const page = await handler(request("agent.task-titles", {}), {
      id: "extension-id",
      url: "https://example.test/page",
      frameId: 0,
      tab: { id: 7, windowId: 1 },
    });
    expect(page).toMatchObject({ ok: false, error: { code: "PERMISSION_DENIED" } });
  });

  it("routes queued attachments and steering attachments through to the workflow", async () => {
    const activeRun = run(7);
    const snapshot = AgentSessionSnapshotSchema.parse({
      run: activeRun,
      conversation: {
        id: activeRun.conversationId,
        title: "Queue",
        messageIds: [],
        createdAt: 1,
        updatedAt: 1,
        revision: 1,
      },
      messages: [],
    });
    const workflow = {
      ...unusedConversationMethods(),
      start: vi.fn(),
      getSnapshot: vi.fn(async () => snapshot),
      findLatestForTab: vi.fn(),
      steer: vi.fn(),
      stop: vi.fn(),
    };
    const handler = createAgentMessageHandler({
      workflow: Promise.resolve(workflow),
      documents: { get: vi.fn() },
      extensionId: "extension-id",
    });
    const sender = { id: "extension-id", url: "https://example.test/", tab: { id: 7 } };
    const artifactId = ArtifactIdSchema.parse(createId("artifact"));

    await handler(
      request("agent.queue.add", {
        runId: activeRun.id,
        content: "结合截图检查",
        artifactIds: [artifactId],
      }),
      sender,
    );
    await handler(
      request("agent.steer", {
        runId: activeRun.id,
        message: "结合日志检查",
        artifactIds: [artifactId],
      }),
      sender,
    );

    expect(workflow.enqueueInstruction).toHaveBeenCalledWith(
      activeRun.id,
      "结合截图检查",
      undefined,
      [artifactId],
    );
    expect(workflow.steer).toHaveBeenCalledWith(activeRun.id, "结合日志检查", [artifactId]);
  });

  it("routes durable queue operations independently from immediate steering", async () => {
    const activeRun = run(7);
    const snapshot = AgentSessionSnapshotSchema.parse({
      run: activeRun,
      conversation: {
        id: activeRun.conversationId,
        title: "Queue",
        messageIds: [],
        createdAt: 1,
        updatedAt: 1,
        revision: 1,
      },
      messages: [],
    });
    const instructionId = createId("queue");
    const workflow = {
      ...unusedConversationMethods(),
      start: vi.fn(),
      getSnapshot: vi.fn(async () => snapshot),
      findLatestForTab: vi.fn(),
      steer: vi.fn(),
      stop: vi.fn(),
    };
    const handler = createAgentMessageHandler({
      workflow: Promise.resolve(workflow),
      documents: { get: vi.fn() },
      extensionId: "extension-id",
    });
    const sender = { id: "extension-id", url: "https://example.test/", tab: { id: 7 } };

    await handler(
      request("agent.queue.add", {
        runId: activeRun.id,
        content: "下一步",
        researchMode: true,
      }),
      sender,
    );
    await handler(
      request("agent.queue.update", {
        runId: activeRun.id,
        instructionId,
        content: "修改后的下一步",
        researchMode: true,
      }),
      sender,
    );
    await handler(
      request("agent.queue.reorder", { runId: activeRun.id, instructionIds: [instructionId] }),
      sender,
    );
    await handler(request("agent.queue.steer", { runId: activeRun.id, instructionId }), sender);

    expect(workflow.enqueueInstruction).toHaveBeenCalledWith(activeRun.id, "下一步", true, []);
    expect(workflow.updateQueuedInstruction).toHaveBeenCalledWith(
      activeRun.id,
      instructionId,
      "修改后的下一步",
      true,
    );
    expect(workflow.reorderQueuedInstructions).toHaveBeenCalledWith(activeRun.id, [instructionId]);
    expect(workflow.steerQueuedInstruction).toHaveBeenCalledWith(activeRun.id, instructionId);
    expect(workflow.steer).not.toHaveBeenCalled();
  });

  it("runs a queued instruction against the sender's current document", async () => {
    const completedRun = AgentRunSchema.parse({ ...run(7), status: "completed" });
    const snapshot = AgentSessionSnapshotSchema.parse({
      run: completedRun,
      conversation: {
        id: completedRun.conversationId,
        title: "Queue",
        messageIds: [],
        createdAt: 1,
        updatedAt: 1,
        revision: 1,
      },
      messages: [],
    });
    const workflow = {
      ...unusedConversationMethods(),
      start: vi.fn(),
      getSnapshot: vi.fn(async () => snapshot),
      findLatestForTab: vi.fn(),
      steer: vi.fn(),
      stop: vi.fn(),
      runQueuedInstruction: vi.fn(async () => snapshot),
    };
    const currentDocument = {
      tabId: 7,
      frameId: 0,
      documentId: "document-current",
      url: "https://example.test/current",
      navigationEpoch: 3,
      registeredAt: 4,
    };
    const handler = createAgentMessageHandler({
      workflow: Promise.resolve(workflow),
      documents: { get: () => currentDocument },
      extensionId: "extension-id",
    });

    const response = await handler(request("agent.queue.run", { runId: completedRun.id }), {
      id: "extension-id",
      url: currentDocument.url,
      tab: { id: 7, windowId: 2 },
    });

    expect(response).toMatchObject({ ok: true, value: snapshot });
    expect(workflow.runQueuedInstruction).toHaveBeenCalledWith(
      completedRun.id,
      {
        tabId: 7,
        windowId: 2,
        frameId: 0,
        documentId: "document-current",
        url: currentDocument.url,
        navigationEpoch: 3,
      },
      { manual: true },
    );
  });

  it("allows Side Panel agent.queue.run to retarget onto a new tab or continue unbound when original tab is closed", async () => {
    const completedRun = { ...run(7), status: "completed" as const };
    const snapshot = AgentSessionSnapshotSchema.parse({
      run: completedRun,
      conversation: {
        id: completedRun.conversationId,
        title: "Queued retarget",
        messageIds: [],
        createdAt: 1,
        updatedAt: 1,
        revision: 1,
      },
      messages: [],
    });
    const workflow = {
      ...unusedConversationMethods(),
      start: vi.fn(),
      getSnapshot: vi.fn(async () => snapshot),
      findLatestForTab: vi.fn(),
      steer: vi.fn(),
      stop: vi.fn(),
      runQueuedInstruction: vi.fn(async () => snapshot),
    };
    const newTabDocument = {
      tabId: 12,
      frameId: 0,
      documentId: "document-new",
      url: "https://new-site.test/page",
      navigationEpoch: 1,
      registeredAt: 5,
    };
    const handler = createAgentMessageHandler({
      workflow: Promise.resolve(workflow),
      documents: { get: (tabId) => (tabId === 12 ? newTabDocument : undefined) },
      extensionId: "extension-id",
      resolveTargetTab: async (tabId) => (tabId === 12 ? { url: newTabDocument.url } : undefined),
    });
    const sidePanelSender = {
      id: "extension-id",
      url: "chrome-extension://extension-id/sidepanel.html",
      documentId: "sidepanel-doc",
    };

    const retargeted = await handler(
      request("agent.queue.run", {
        runId: completedRun.id,
        targetTabId: 12,
        pageBinding: { url: newTabDocument.url, previousTabId: 7 },
      }),
      sidePanelSender,
    );
    expect(retargeted).toMatchObject({ ok: true, value: snapshot });
    expect(workflow.runQueuedInstruction).toHaveBeenCalledWith(
      completedRun.id,
      {
        tabId: 12,
        frameId: 0,
        documentId: "document-new",
        url: newTabDocument.url,
        navigationEpoch: 1,
      },
      { manual: true, allowRetarget: true },
    );

    const unbound = await handler(
      request("agent.queue.run", { runId: completedRun.id }),
      sidePanelSender,
    );
    expect(unbound).toMatchObject({ ok: true, value: snapshot });
    expect(workflow.runQueuedInstruction).toHaveBeenLastCalledWith(completedRun.id, undefined, {
      manual: true,
      unbound: true,
    });
  });

  it("does not expose another tab's run to a content script", async () => {
    const foreign = run(8);
    const foreignSnapshot = AgentSessionSnapshotSchema.parse({
      run: foreign,
      conversation: {
        id: foreign.conversationId,
        title: "Foreign",
        messageIds: [],
        createdAt: 1,
        updatedAt: 1,
        revision: 1,
      },
      messages: [],
    });
    const workflow = {
      ...unusedConversationMethods(),
      start: vi.fn(),
      getSnapshot: vi.fn(async () => foreignSnapshot),
      findLatestForTab: vi.fn(),
      steer: vi.fn(),
      stop: vi.fn(),
    };
    const handler = createAgentMessageHandler({
      workflow: Promise.resolve(workflow),
      documents: { get: vi.fn() },
      extensionId: "extension-id",
    });

    const response = RpcResponseSchema.parse(
      await handler(request("agent.get", { runId: foreign.id }), {
        id: "extension-id",
        url: "https://example.test/",
        frameId: 0,
        tab: { id: 7 },
      }),
    );

    expect(response).toMatchObject({ ok: false, error: { code: "PERMISSION_DENIED" } });
  });

  it("allows global history only in extension pages, without a live target tab", async () => {
    const foreign = run(8);
    const saved = AgentSessionSnapshotSchema.parse({
      run: foreign,
      conversation: {
        id: foreign.conversationId,
        title: "Saved history",
        messageIds: [],
        createdAt: 1,
        updatedAt: 1,
        revision: 1,
      },
      messages: [],
    });
    const workflow = {
      ...unusedConversationMethods(),
      start: vi.fn(),
      getSnapshot: vi.fn(async () => saved),
      listConversationSnapshots: vi.fn(async () => [saved]),
      searchConversationHistory: vi.fn(async () => [
        { runId: foreign.id, snippet: "命中的消息片段" },
      ]),
      findLatestForTab: vi.fn(),
      steer: vi.fn(),
      stop: vi.fn(),
    };
    const documents = { get: vi.fn() };
    const handler = createAgentMessageHandler({
      workflow: Promise.resolve(workflow),
      documents,
      extensionId: "extension-id",
    });
    const foreignPage = { id: "extension-id", url: "https://example.test/", tab: { id: 7 } };
    const sidePanel = { id: "extension-id", url: "chrome-extension://extension-id/sidepanel.html" };
    for (const [method, params] of [
      ["agent.history.list", {}],
      ["agent.history.get", { runId: foreign.id }],
      ["agent.history.rename", { runId: foreign.id, title: "新的标题" }],
      ["agent.history.delete", { runId: foreign.id }],
    ] as const) {
      expect(await handler(request(method, params), foreignPage)).toMatchObject({
        ok: false,
        error: { code: "PERMISSION_DENIED" },
      });
    }
    expect(workflow.getSnapshot).not.toHaveBeenCalled();
    expect(workflow.listConversationSnapshots).not.toHaveBeenCalled();
    expect(
      await handler(request("agent.history.list", {}), {
        ...sidePanel,
        url: "chrome-extension://extension-id/options.html",
      }),
    ).toMatchObject({ ok: false, error: { code: "PERMISSION_DENIED" } });
    expect(await handler(request("agent.history.list", {}), sidePanel)).toMatchObject({
      ok: true,
      value: [saved],
    });
    expect(workflow.listConversationSnapshots).toHaveBeenCalledWith(undefined, {
      includeMessages: false,
    });
    expect(
      await handler(request("agent.history.search", { query: "命中" }), sidePanel),
    ).toMatchObject({
      ok: true,
      value: [{ runId: foreign.id, snippet: "命中的消息片段" }],
    });
    expect(workflow.searchConversationHistory).toHaveBeenCalledWith("命中");
    expect(
      await handler(request("agent.history.get", { runId: foreign.id }), sidePanel),
    ).toMatchObject({
      ok: true,
      value: saved,
    });
    expect(documents.get).not.toHaveBeenCalled();
  });

  it("does not let a content script recover another tab's run", async () => {
    const foreign = run(8);
    const foreignSnapshot = AgentSessionSnapshotSchema.parse({
      run: foreign,
      conversation: {
        id: foreign.conversationId,
        title: "Foreign recovery",
        messageIds: [],
        createdAt: 1,
        updatedAt: 1,
        revision: 1,
      },
      messages: [],
    });
    const workflow = {
      ...unusedConversationMethods(),
      start: vi.fn(),
      getSnapshot: vi.fn(async () => foreignSnapshot),
      findLatestForTab: vi.fn(),
      steer: vi.fn(),
      stop: vi.fn(),
    };
    const handler = createAgentMessageHandler({
      workflow: Promise.resolve(workflow),
      documents: { get: vi.fn() },
      extensionId: "extension-id",
    });
    const sender = {
      id: "extension-id",
      url: "https://example.test/",
      frameId: 0,
      tab: { id: 7 },
    };

    const getResponse = RpcResponseSchema.parse(
      await handler(request("agent.recovery.get", { runId: foreign.id }), sender),
    );
    const resolveResponse = RpcResponseSchema.parse(
      await handler(
        request("agent.recovery.resolve", { runId: foreign.id, decision: "discard" }),
        sender,
      ),
    );

    expect(getResponse).toMatchObject({ ok: false, error: { code: "PERMISSION_DENIED" } });
    expect(resolveResponse).toMatchObject({ ok: false, error: { code: "PERMISSION_DENIED" } });
    expect(workflow.recoveryPending).not.toHaveBeenCalled();
    expect(workflow.resolveRecovery).not.toHaveBeenCalled();
  });

  it("allows a content script to resolve only its own tab approval", async () => {
    const pendingRun = run(7);
    const pendingSnapshot = AgentSessionSnapshotSchema.parse({
      run: pendingRun,
      conversation: {
        id: pendingRun.conversationId,
        title: "Pending approval",
        messageIds: [],
        createdAt: 1,
        updatedAt: 1,
        revision: 0,
      },
      messages: [],
    });
    const workflow = {
      ...unusedConversationMethods(),
      start: vi.fn(),
      getSnapshot: vi.fn(async () => pendingSnapshot),
      findLatestForTab: vi.fn(),
      steer: vi.fn(),
      stop: vi.fn(),
      getPendingApproval: vi.fn(async () => undefined),
      resolveApproval: vi.fn(async () => undefined),
    };
    const handler = createAgentMessageHandler({
      workflow: Promise.resolve(workflow),
      documents: { get: vi.fn() },
      extensionId: "extension-id",
    });
    const approval = request("agent.approval.resolve", {
      runId: pendingRun.id,
      decision: "approve",
    });
    const getApproval = request("agent.approval.get", { runId: pendingRun.id });

    const read = RpcResponseSchema.parse(
      await handler(getApproval, {
        id: "extension-id",
        url: "https://example.test/",
        tab: { id: 7 },
      }),
    );
    const accepted = RpcResponseSchema.parse(
      await handler(approval, {
        id: "extension-id",
        url: "https://example.test/",
        tab: { id: 7 },
      }),
    );
    const denied = RpcResponseSchema.parse(
      await handler(approval, {
        id: "extension-id",
        url: "https://foreign.example/",
        tab: { id: 9 },
      }),
    );
    const trusted = RpcResponseSchema.parse(
      await handler(approval, {
        id: "extension-id",
        url: "chrome-extension://extension-id/sidepanel.html",
      }),
    );

    expect(read).toMatchObject({ ok: true });
    expect(accepted).toMatchObject({ ok: true });
    expect(denied).toMatchObject({ ok: false, error: { code: "PERMISSION_DENIED" } });
    expect(trusted).toMatchObject({ ok: true });
    expect(workflow.resolveApproval).toHaveBeenCalledTimes(2);
  });
  it("keeps the approving side panel document identity when binding its followed tab", async () => {
    const pendingRun = run(7);
    const workflow = {
      ...unusedConversationMethods(),
      start: vi.fn(),
      getSnapshot: vi.fn(),
      findLatestForTab: vi.fn(),
      steer: vi.fn(),
      stop: vi.fn(),
      resolveApproval: vi.fn(async () => undefined),
    };
    const handler = createAgentMessageHandler({
      workflow: Promise.resolve(workflow),
      documents: { get: vi.fn() },
      extensionId: "extension-id",
    });
    const viewId = crypto.randomUUID();
    const callId = createId("tool");
    const response = await handler(
      request("agent.approval.resolve", {
        runId: pendingRun.id,
        decision: "approve",
        targetTabId: 7,
        selection: { callId, conversationViewId: viewId },
      }),
      {
        id: "extension-id",
        url: "chrome-extension://extension-id/sidepanel.html",
        documentId: "side-panel-document",
        frameId: 0,
        tab: { id: 3 },
      },
    );
    expect(response).toMatchObject({ ok: true });
    expect(workflow.resolveApproval).toHaveBeenCalledWith(pendingRun.id, "approve", {
      callId,
      conversationViewId: `side-panel-document:${viewId}`,
    });
  });
  it("persists a sender-scoped approval view before waiting for Workflow readiness", async () => {
    const workflow = {
      ...unusedConversationMethods(),
      start: vi.fn(),
      getSnapshot: vi.fn(),
      findLatestForTab: vi.fn(),
      steer: vi.fn(),
      stop: vi.fn(),
    };
    let release = () => {};
    const pending = new Promise<typeof workflow>((resolve) => {
      release = () => resolve(workflow);
    });
    const order: string[] = [];
    const handler = createAgentMessageHandler({
      workflow: pending,
      extensionId: "extension-id",
      documents: { get: () => undefined },
      approvalViewIntent: async (view) => {
        order.push("intent");
        expect(view.uiDocumentId).toBe("ui-doc");
      },
      activateApprovalView: async (view) => {
        order.push("active");
        expect(view.extensionPage).toBe(true);
      },
    });
    const result = await handler(
      request("agent.approval.view", {
        viewId: crypto.randomUUID(),
        revision: 1,
        conversationId: createId("conversation"),
      }),
      {
        id: "extension-id",
        documentId: "ui-doc",
        url: "chrome-extension://extension-id/sidepanel.html",
      },
    );
    expect(result).toMatchObject({ ok: true });
    expect(order).toEqual(["intent", "active"]);
    release();
  });
  it.each(["foreign-extension", "child-frame", "missing-document"])(
    "refuses %s before recording approval view intent",
    async (kind) => {
      const workflow = {
        ...unusedConversationMethods(),
        start: vi.fn(),
        getSnapshot: vi.fn(),
        findLatestForTab: vi.fn(),
        steer: vi.fn(),
        stop: vi.fn(),
      };
      const intent = vi.fn(async () => undefined);
      const active = vi.fn(async () => undefined);
      const handler = createAgentMessageHandler({
        workflow: Promise.resolve(workflow),
        documents: { get: () => undefined },
        extensionId: "extension-id",
        approvalViewIntent: intent,
        activateApprovalView: active,
      });
      const result = await handler(
        request("agent.approval.view", { viewId: crypto.randomUUID(), revision: 2 }),
        {
          id: kind === "foreign-extension" ? "foreign" : "extension-id",
          url: "chrome-extension://extension-id/sidepanel.html",
          ...(kind === "missing-document" ? {} : { documentId: "ui-doc" }),
          frameId: kind === "child-frame" ? 1 : 0,
        },
      );
      expect(result).toMatchObject({ ok: false, error: { code: "PERMISSION_DENIED" } });
      expect(intent).not.toHaveBeenCalled();
      expect(active).not.toHaveBeenCalled();
    },
  );

  it("allows unbound agent requests from trusted Side Panel without targetTabId while keeping content scripts gated", async () => {
    const conversationId = createId("conversation");
    const unboundRun = AgentRunSchema.parse({
      id: createId("run"),
      sessionId: createId("session"),
      conversationId,
      mode: "guarded",
      status: "completed",
      contextScope: "unbound",
      revision: 1,
      eventSequence: 0,
      createdAt: 1,
      updatedAt: 1,
    });
    const unboundSnapshot = AgentSessionSnapshotSchema.parse({
      run: unboundRun,
      conversation: {
        id: conversationId,
        title: "纯对话",
        messageIds: [],
        createdAt: 1,
        updatedAt: 1,
        revision: 1,
      },
      messages: [],
    });
    const workflow = {
      ...unusedConversationMethods(),
      start: vi.fn(async (_input: unknown) => unboundSnapshot),
      createDraft: vi.fn(async () => unboundSnapshot),
      continueDraftFromUser: vi.fn(async () => unboundSnapshot),
      getSnapshot: vi.fn(async () => unboundSnapshot),
      findLatestForTab: vi.fn(),
      steer: vi.fn(),
      stop: vi.fn(),
    };
    const handler = createAgentMessageHandler({
      workflow: Promise.resolve(workflow),
      documents: { get: vi.fn() },
      extensionId: "extension-id",
      listContextTabs: vi.fn(async () => [
        { id: 12, title: "Docs", url: "https://docs.example.test/" },
      ]),
    });

    const sidePanel = {
      id: "extension-id",
      url: "chrome-extension://extension-id/sidepanel.html",
    };

    const started = await handler(request("agent.start", { prompt: "纯对话测试" }), sidePanel);
    expect(started).toMatchObject({ ok: true, value: unboundSnapshot });
    expect(workflow.start).toHaveBeenCalledWith(expect.objectContaining({ prompt: "纯对话测试" }));
    expect(workflow.start.mock.calls[0]?.[0]).not.toHaveProperty("target");

    const draft = await handler(request("agent.new", {}), sidePanel);
    expect(draft).toMatchObject({ ok: true, value: unboundSnapshot });
    expect(workflow.createDraft).toHaveBeenCalledWith(undefined, undefined, {});

    const tabs = await handler(request("agent.context.tabs", {}), sidePanel);
    expect(tabs).toMatchObject({
      ok: true,
      value: [{ id: 12, title: "Docs", url: "https://docs.example.test/" }],
    });

    // Continuing a previously bound run in unbound mode from Side Panel is allowed.
    const boundRun = run(7);
    const boundSnapshot = AgentSessionSnapshotSchema.parse({
      run: boundRun,
      conversation: {
        id: boundRun.conversationId,
        title: "跨标签对话",
        messageIds: [],
        createdAt: 1,
        updatedAt: 1,
        revision: 1,
      },
      messages: [],
    });
    workflow.getSnapshot.mockResolvedValueOnce(boundSnapshot);
    const continued = await handler(
      request("agent.start", { prompt: "切到纯对话继续", runId: boundRun.id }),
      sidePanel,
    );
    expect(continued).toMatchObject({ ok: true, value: unboundSnapshot });
    expect(workflow.continueDraftFromUser).toHaveBeenCalledWith(
      boundRun.id,
      "切到纯对话继续",
      undefined,
      [],
      undefined,
      undefined,
    );

    // Content scripts without a sender tab remain rejected.
    const denied = await handler(request("agent.start", { prompt: "恶意调用" }), {
      id: "extension-id",
      url: "https://evil.example/",
    });
    expect(denied).toMatchObject({ ok: false, error: { code: "PERMISSION_DENIED" } });
  });

  it("serves lightweight agent.status.summary without loading full snapshots", async () => {
    const getStatusSummary = vi.fn(async (tabId?: number) => ({
      activeCount: 2,
      approvalCount: 1,
      uncertainCount: 0,
      attentionRunId: createId("run"),
      tabActiveCount: tabId === 7 ? 1 : 0,
      tabStatus: "running" as const,
    }));
    const workflow = {
      ...unusedConversationMethods(),
      start: vi.fn(),
      getSnapshot: vi.fn(),
      findLatestForTab: vi.fn(),
      steer: vi.fn(),
      stop: vi.fn(),
      getStatusSummary,
    };
    const handler = createAgentMessageHandler({
      workflow: Promise.resolve(workflow),
      documents: { get: vi.fn() },
      extensionId: "extension-id",
    });

    const pageRes = await handler(request("agent.status.summary", {}), {
      id: "extension-id",
      url: "https://example.test/",
      tab: { id: 7 },
    });
    expect(pageRes).toMatchObject({
      ok: true,
      value: expect.objectContaining({ activeCount: 2, approvalCount: 1, tabActiveCount: 1 }),
    });
    expect(getStatusSummary).toHaveBeenCalledWith(7);
    expect(workflow.getSnapshot).not.toHaveBeenCalled();
  });

  it("allows Side Panel to toggle message collapse across tabs while still blocking untrusted cross-tab callers", async () => {
    const runId = createId("run");
    const messageId = createId("message");
    const snapshot = {
      run: { id: runId, target: { tabId: 7, frameId: 0, url: "https://origin-a.test/" } },
      conversation: { id: createId("conversation"), title: "会话" },
      messages: [],
    };
    const setMessageCollapsed = vi.fn(async () => snapshot);
    const dismissNoticeMessage = vi.fn(async () => snapshot);
    const workflow = {
      ...unusedConversationMethods(),
      start: vi.fn(),
      getSnapshot: vi.fn(async () => snapshot),
      findLatestForTab: vi.fn(),
      steer: vi.fn(),
      stop: vi.fn(),
      setMessageCollapsed,
      dismissNoticeMessage,
    };
    const documents = {
      get: vi.fn((tabId: number) => ({
        tabId,
        frameId: 0,
        documentId: `doc-${tabId}`,
        url: `https://tab-${tabId}.test/`,
        navigationEpoch: 1,
        registeredAt: 1,
      })),
    };
    const handler = createAgentMessageHandler({
      workflow: Promise.resolve(workflow as never),
      documents: documents as never,
      extensionId: "extension-id",
    });

    // Side Panel viewing a run from tab 7 while active browser tab is 99 must succeed.
    const sidepanelRes = await handler(
      request("agent.message.collapse", { runId, messageId, collapsed: false, targetTabId: 99 }),
      {
        id: "extension-id",
        url: "chrome-extension://extension-id/sidepanel.html",
      },
    );
    expect(sidepanelRes).toMatchObject({ ok: true });
    expect(setMessageCollapsed).toHaveBeenCalledWith(runId, messageId, false);

    const dismissSidepanelRes = await handler(
      request("agent.message.dismiss-notice", { runId, messageId, targetTabId: 99 }),
      {
        id: "extension-id",
        url: "chrome-extension://extension-id/sidepanel.html",
      },
    );
    expect(dismissSidepanelRes).toMatchObject({ ok: true });
    expect(dismissNoticeMessage).toHaveBeenCalledWith(runId, messageId);

    // Untrusted page content script on tab 99 must still be blocked from mutating tab 7's run.
    const untrustedRes = await handler(
      request("agent.message.collapse", { runId, messageId, collapsed: true }),
      {
        id: "extension-id",
        url: "https://tab-99.test/",
        tab: { id: 99 },
      },
    );
    expect(untrustedRes).toMatchObject({
      ok: false,
      error: { code: "PERMISSION_DENIED", message: "Run belongs to another tab" },
    });

    const untrustedDismissRes = await handler(
      request("agent.message.dismiss-notice", { runId, messageId }),
      {
        id: "extension-id",
        url: "https://tab-99.test/",
        tab: { id: 99 },
      },
    );
    expect(untrustedDismissRes).toMatchObject({
      ok: false,
      error: { code: "PERMISSION_DENIED", message: "Run belongs to another tab" },
    });
  });

  it("allows Side Panel lifecycle control RPCs (stop, recovery, approval, get, queue) even when targetTabId is closed or unfocused", async () => {
    const runId = createId("run");
    const canonicalRunId = createId("run");
    const conversationId = createId("conversation");
    const snapshot = {
      run: {
        id: runId,
        conversationId,
        status: "running",
        target: { tabId: 7, frameId: 0, url: "https://postiz.com/pricing" },
      },
      conversation: { id: conversationId, title: "Postiz" },
      messages: [],
    };
    const canonicalSnapshot = {
      ...snapshot,
      run: { ...snapshot.run, id: canonicalRunId },
    };
    const stop = vi.fn(async () => undefined);
    const recoveryPending = vi.fn(async () => true);
    const resolveRecovery = vi.fn(async () => ({
      ...canonicalSnapshot,
      run: { ...canonicalSnapshot.run, status: "aborted" },
    }));
    const resolveApproval = vi.fn(async () => undefined);
    const dismissTaskError = vi.fn(async () => canonicalSnapshot);
    const removeQueuedInstruction = vi.fn(async () => undefined);
    const workflow = {
      ...unusedConversationMethods(),
      start: vi.fn(),
      getSnapshot: vi.fn(async () => snapshot),
      getCanonicalSnapshot: vi.fn(async () => canonicalSnapshot),
      findLatestForTab: vi.fn(),
      steer: vi.fn(),
      stop,
      recoveryPending,
      resolveRecovery,
      resolveApproval,
      dismissTaskError,
      removeQueuedInstruction,
    };
    // Simulate the original target tab (7) having been CLOSED (`resolveTargetTab` returns undefined).
    const handler = createAgentMessageHandler({
      workflow: Promise.resolve(workflow as never),
      documents: { get: vi.fn(() => undefined) } as never,
      resolveTargetTab: async () => undefined,
      extensionId: "extension-id",
    });
    const sidepanelSender = {
      id: "extension-id",
      url: "chrome-extension://extension-id/sidepanel.html",
    };

    // 1. Stop must succeed even though targetTabId 7 is closed, and should target canonicalRunId.
    const stopRes = await handler(
      request("agent.stop", { runId, targetTabId: 7 }),
      sidepanelSender,
    );
    expect(stopRes).toMatchObject({ ok: true, value: { stopped: true } });
    expect(stop).toHaveBeenCalledWith(canonicalRunId, { kind: "user", code: "USER_STOPPED" });

    // 2. Recovery check & discard must succeed even though targetTabId 7 is closed.
    const recGet = await handler(
      request("agent.recovery.get", { runId, targetTabId: 7 }),
      sidepanelSender,
    );
    expect(recGet).toMatchObject({ ok: true, value: true });

    const recDiscard = await handler(
      request("agent.recovery.resolve", { runId, decision: "discard", targetTabId: 7 }),
      sidepanelSender,
    );
    expect(recDiscard).toMatchObject({ ok: true });
    expect(resolveRecovery).toHaveBeenCalledWith(canonicalRunId, "discard");

    // 3. Reading snapshot, dismissing error, removing queued item, and denying approval must all succeed.
    expect(
      await handler(request("agent.get", { runId, targetTabId: 7 }), sidepanelSender),
    ).toMatchObject({ ok: true });
    expect(
      await handler(request("agent.error.dismiss", { runId, targetTabId: 7 }), sidepanelSender),
    ).toMatchObject({ ok: true });
    expect(
      await handler(
        request("agent.queue.remove", {
          runId,
          instructionId: createId("queue"),
          targetTabId: 7,
        }),
        sidepanelSender,
      ),
    ).toMatchObject({ ok: true });

    // 4. Starting a NEW page-bound run on the closed tab 7 must STILL be rejected!
    const startRes = await handler(
      request("agent.start", { prompt: "新任务", targetTabId: 7 }),
      sidepanelSender,
    );
    expect(startRes).toMatchObject({
      ok: false,
      error: { code: "PERMISSION_DENIED", message: "The followed tab is not available" },
    });
  });
});
