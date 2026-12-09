// @vitest-environment jsdom
import "fake-indexeddb/auto";

import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { ModelProvider } from "@duoflow/agent-core";
import {
  type AgentSessionSnapshot,
  createId,
  domainError,
  type PageTarget,
  type ProviderProfile,
  ProviderProfileSchema,
  RequestIdSchema,
  type RunMode,
  ToolCallSchema,
  toolDefinitionDigest,
} from "@duoflow/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { FilesystemCapability } from "../../../../companion/src/capabilities/filesystem";
import { FileWorkspace } from "../../../../server/src/files/file-workspace";
import { PageContentService } from "../../content/page-content";
import { DuoFlowDatabase } from "../../platform/storage/database";
import {
  BROWSER_TABS_CLOSE_TOOL_NAME,
  registerBrowserControlTools,
} from "../browser-control/tools";
import { GetPageTextCommandSchema, ResolveTextCommandSchema } from "../page-control/types";
import { AgentSupervisor } from "../supervisor/supervisor";
import { type DispatchContext, ToolDispatcher } from "../tools/dispatcher";
import { GrantService, type SessionStorageArea } from "../tools/grants";
import { ToolRegistry } from "../tools/registry";
import { registerBrowserRuntimeTools } from "./browser-runtime-tools";
import { createCompanionTools, loadCompanionTools } from "./companion-tools";
import { conversationFileSystemWorkspaceId, FileSystemService } from "./file-system";
import { reconcileFileSystemCall, registerFileSystemTool } from "./file-system-tools";
import { ModelProcessingService } from "./model-processing";
import { registerModelProcessingTools } from "./model-tools";
import { registerPageTools } from "./page-tools";
import { createAgentMessageHandler } from "./routes";
import { createServerTools } from "./server-tools";
import { AgentWorkflow } from "./workflow";

const databases: DuoFlowDatabase[] = [];
const tempDirs: string[] = [];

function createSessionStorage(): SessionStorageArea {
  const store = new Map<string, unknown>();
  return {
    async get(key: string) {
      return store.has(key) ? { [key]: store.get(key) } : {};
    },
    async set(items: Record<string, unknown>) {
      for (const [key, value] of Object.entries(items)) {
        store.set(key, value);
      }
    },
    async remove(key: string) {
      store.delete(key);
    },
  };
}

function createDatabase(): DuoFlowDatabase {
  const db = new DuoFlowDatabase(`tools-review-${crypto.randomUUID()}`);
  databases.push(db);
  return db;
}

async function createTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "duoflow-tools-review-"));
  tempDirs.push(dir);
  return dir;
}

const testProfile: ProviderProfile = ProviderProfileSchema.parse({
  id: "primary",
  name: "Primary",
  kind: "openai-compatible",
  baseUrl: "https://api.example.test/v1",
  apiKey: "test-key",
  model: "agent-model",
});

function makeTarget(tabId: number, url: string, documentId = `doc-${tabId}`): PageTarget {
  return {
    tabId,
    windowId: 1,
    frameId: 0,
    documentId,
    url,
    navigationEpoch: 1,
  };
}

afterEach(async () => {
  document.body.replaceChildren();
  await Promise.all(databases.splice(0).map((db) => db.delete()));
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("tools-review.md verification suite", () => {
  it("[P1-1] keeps conversation FileSystem workspace bound across cross-site navigation for both Agent and File Panel", async () => {
    const database = createDatabase();
    const fileSystem = new FileSystemService(database);
    const registry = registerFileSystemTool(new ToolRegistry(), fileSystem);
    const grants = new GrantService(createSessionStorage());
    const dispatcher = new ToolDispatcher(registry, grants);
    const supervisor = await AgentSupervisor.open(database);

    const originA = "https://site-a.example/workspace/start";
    const originB = "https://site-b.example/other/page";
    let step = 0;
    let writtenFileRef = "";
    let writtenRevision = "";
    let crossOriginReadPayload: Record<string, unknown> | undefined;

    const workflow = new AgentWorkflow({
      database,
      supervisor,
      loadProviderProfile: async () => testProfile,
      tools: registry.definitions(),
      preflightTool: (call, ctx) => dispatcher.preflight(call, ctx),
      classifyToolCapability: (call, ctx) => dispatcher.classifyCapability(call, ctx),
      dispatchTool: async (call, ctx) => {
        const res = await dispatcher.dispatch(call, ctx);
        if (res.ok && call.arguments.action === "write") {
          const parsed = JSON.parse(res.observation) as {
            file: { fileRef: string; revision: string };
          };
          writtenFileRef = parsed.file.fileRef;
          writtenRevision = parsed.file.revision;
        }
        if (res.ok && call.arguments.action === "read") {
          crossOriginReadPayload = JSON.parse(res.observation) as Record<string, unknown>;
        }
        return res;
      },
      createProvider: (): ModelProvider => ({
        profile: testProfile,
        async *stream() {
          step += 1;
          if (step === 1) {
            yield {
              type: "tool-call",
              id: "write-on-a",
              name: "file_system",
              arguments: {
                action: "write",
                path: "note.txt",
                content: "跨站后仍可读取的会话笔记",
              },
            };
            yield { type: "finish", reason: "tool_calls" };
            return;
          }
          if (step === 2) {
            yield { type: "text", delta: "A 站点写入完成" };
            yield { type: "finish", reason: "stop" };
            return;
          }
          if (step === 3) {
            yield {
              type: "tool-call",
              id: "read-on-b",
              name: "file_system",
              arguments: {
                action: "read",
                fileRef: writtenFileRef,
              },
            };
            yield { type: "finish", reason: "tool_calls" };
            return;
          }
          yield { type: "text", delta: "B 站点读取完成" };
          yield { type: "finish", reason: "stop" };
        },
      }),
    });

    const firstRun = await workflow.start({
      prompt: "在 A 站点写入 note.txt",
      target: makeTarget(11, originA, "doc-a"),
      mode: "autonomous",
    });
    await workflow.waitForIdle(firstRun.run.id);
    expect(writtenFileRef).toBeTruthy();
    expect(writtenRevision).toBeTruthy();

    // Navigate the same conversation to site B and continue:
    const secondRun = await workflow.continueDraft(
      firstRun.run.id,
      "切到 B 站点后继续读取刚写入的 fileRef",
      makeTarget(11, originB, "doc-b"),
    );
    await workflow.waitForIdle(secondRun.run.id);

    // 1. Agent read on site B succeeded with identical content & revision:
    expect(crossOriginReadPayload).toMatchObject({
      content: "跨站后仍可读取的会话笔记",
      file: {
        fileRef: writtenFileRef,
        path: "note.txt",
        revision: writtenRevision,
      },
    });

    // 2. File Panel RPC (`agent.files.read` & `agent.files.list`) on site B sees the exact same fileRef & revision:
    const handler = createAgentMessageHandler({
      workflow: Promise.resolve(workflow as never),
      getFileSystem: () => fileSystem,
      documents: {
        get: () => ({
          tabId: 11,
          frameId: 0,
          documentId: "doc-b",
          url: originB,
          navigationEpoch: 2,
          registeredAt: 20,
        }),
      },
      extensionId: "ext-id",
    });
    const senderOnSiteB = {
      id: "ext-id",
      url: "chrome-extension://ext-id/sidepanel.html",
      documentId: "sidepanel-document",
      frameId: 0,
    };
    const panelRead = await handler(
      {
        version: 1,
        id: RequestIdSchema.parse(createId("request")),
        method: "agent.files.read",
        params: { runId: secondRun.run.id, fileRef: writtenFileRef },
      },
      senderOnSiteB,
    );
    expect(panelRead.ok).toBe(true);
    if (!panelRead.ok) throw new Error(panelRead.error.message);
    expect(panelRead.value).toMatchObject({
      content: "跨站后仍可读取的会话笔记",
      file: {
        fileRef: writtenFileRef,
        path: "note.txt",
        revision: writtenRevision,
      },
    });
  });

  it("[P1-2] blocks real browser_tabs_close when any tab in tab_ids is occupied, including after approval wait", async () => {
    const database = createDatabase();
    const supervisor = await AgentSupervisor.open(database);
    const grants = new GrantService(createSessionStorage());
    const fakeTabController = {
      list: vi.fn(async () => []),
      open: vi.fn(),
      activate: vi.fn(),
      update: vi.fn(),
      reload: vi.fn(),
      duplicate: vi.fn(),
      move: vi.fn(),
      group: vi.fn(),
      ungroup: vi.fn(),
      discard: vi.fn(),
      close: vi.fn(async (ids: number[]) => ({ closed: ids, vanished: [] })),
      captureVisible: vi.fn(),
    };
    const registry = registerBrowserControlTools(new ToolRegistry(), fakeTabController as never);
    const dispatcher = new ToolDispatcher(registry, grants);

    let markTaskARunning!: () => void;
    const taskARunning = new Promise<void>((resolve) => {
      markTaskARunning = resolve;
    });
    let finishTaskA!: () => void;
    const holdTaskA = new Promise<void>((resolve) => {
      finishTaskA = resolve;
    });

    let closeAttempts = 0;
    const workflow = new AgentWorkflow({
      database,
      supervisor,
      loadProviderProfile: async () => testProfile,
      tools: registry.definitions(),
      preflightTool: (call, ctx) => dispatcher.preflight(call, ctx),
      classifyToolCapability: (call, ctx) => dispatcher.classifyCapability(call, ctx),
      requiresToolApproval: (call, ctx) => dispatcher.requiresApproval(call, ctx),
      authorizeTool: async (call, ctx) => {
        const grant = await grants.issue({
          runId: call.runId,
          sitePattern: `${new URL(ctx.site).origin}/*`,
          capabilities: [call.name],
          definitionDigest: call.definitionDigest,
          toolCallId: call.id,
          ttlMs: 60_000,
          replayAllowed: false,
        });
        return ToolCallSchema.parse({ ...call, approvalGrantId: grant.id, status: "approved" });
      },
      dispatchTool: (call, ctx) => dispatcher.dispatch(call, ctx),
      createProvider: (): ModelProvider => ({
        profile: testProfile,
        async *stream(req) {
          const isTaskA = req.messages.some(
            (m) => typeof m.content === "string" && m.content.includes("占用标签页 10"),
          );
          if (isTaskA) {
            markTaskARunning();
            await holdTaskA;
            yield { type: "text", delta: "任务 A 结束" };
            yield { type: "finish", reason: "stop" };
            return;
          }
          closeAttempts += 1;
          if (closeAttempts === 1) {
            yield {
              type: "tool-call",
              id: "batch-close-1",
              name: BROWSER_TABS_CLOSE_TOOL_NAME,
              arguments: { tab_ids: [25, 10] },
            };
            yield { type: "finish", reason: "tool_calls" };
            return;
          }
          yield { type: "text", delta: "检测到标签页占用，已取消关闭" };
          yield { type: "finish", reason: "stop" };
        },
      }),
    });

    // Scenario A: Task B pauses for approval first while tab 10 is idle; THEN Task A starts on tab 10 before approval resolves!
    const runB = await workflow.start({
      prompt: "批量关闭标签页 25 和 10",
      target: makeTarget(20, "https://manager.example/dashboard"),
      mode: "guarded",
    });
    await workflow.waitForIdle(runB.run.id);
    expect((await workflow.getSnapshot(runB.run.id))?.run.status).toBe("paused");

    // While runB is waiting for user approval, Task A begins occupying tab 10:
    const runA = await workflow.start({
      prompt: "在标签页上占用标签页 10 执行长任务",
      target: makeTarget(10, "https://worker.example/task"),
      mode: "guarded",
    });
    await taskARunning;

    // User approves runB's pending browser_tabs_close({ tab_ids: [25, 10] }):
    await workflow.resolveApproval(runB.run.id, "approve");
    await workflow.waitForIdle(runB.run.id);

    // Controller close count MUST be 0 because tab 10 in [25, 10] is occupied!
    expect(fakeTabController.close).toHaveBeenCalledTimes(0);
    const snapB = await workflow.getSnapshot(runB.run.id);
    expect(snapB?.run.status).toBe("completed");
    expect(
      snapB?.messages.some(
        (m) => m.role === "tool" && m.content.includes("标签页 10 正被另一个运行中的任务占用"),
      ),
    ).toBe(true);

    finishTaskA();
    await workflow.waitForIdle(runA.run.id);
  });

  it("[P1-3] persists action-computed replay policy from real planner calls and recovers read/write/remove as retry/reconcile/uncertain", async () => {
    const runScenario = async (
      actionArgs: Record<string, unknown>,
      seedBeforeCrash?: (
        files: FileSystemService,
        workspaceId: string,
      ) => Promise<Record<string, unknown>>,
    ) => {
      const database = createDatabase();
      const fileSystem = new FileSystemService(database);
      const registry = registerFileSystemTool(new ToolRegistry(), fileSystem);
      const grants = new GrantService(createSessionStorage());
      const dispatcher = new ToolDispatcher(registry, grants);
      const firstSupervisor = await AgentSupervisor.open(database);
      const siteUrl = "https://recover.example/app";

      let crashTriggered = false;
      let markDispatched!: () => void;
      const dispatchedBarrier = new Promise<void>((resolve) => {
        markDispatched = resolve;
      });
      const hangForever = new Promise<never>(() => undefined);

      let preparedArgs = actionArgs;
      let seededRevision: string | undefined;

      const firstWorkflow = new AgentWorkflow({
        database,
        supervisor: firstSupervisor,
        loadProviderProfile: async () => testProfile,
        loadAgentSettings: async () => ({ executionMode: "autonomous" }),
        tools: registry.definitions(),
        preflightTool: (call, ctx) => dispatcher.preflight(call, ctx),
        classifyToolCapability: (call, ctx) => dispatcher.classifyCapability(call, ctx),
        dispatchTool: async (call, ctx) => {
          if (!crashTriggered) {
            crashTriggered = true;
            // For write scenario, let the underlying FileSystem commit its idempotent operation before losing the receipt!
            if (call.arguments.action === "write") {
              await dispatcher.dispatch(call, ctx);
            }
            markDispatched();
            return hangForever;
          }
          return dispatcher.dispatch(call, ctx);
        },
        createProvider: (): ModelProvider => ({
          profile: testProfile,
          async *stream() {
            yield {
              type: "tool-call",
              id: `call-${String(preparedArgs.action)}`,
              name: "file_system",
              arguments: preparedArgs,
            };
            yield { type: "finish", reason: "tool_calls" };
          },
        }),
      });

      const draft = await firstWorkflow.createDraft(makeTarget(31, siteUrl));
      const workspaceId = `origin:https://recover.example:conversation:${draft.conversation.id}`;
      if (seedBeforeCrash) {
        preparedArgs = await seedBeforeCrash(fileSystem, workspaceId);
        if (typeof preparedArgs.expectedRevision === "string") {
          seededRevision = preparedArgs.expectedRevision;
        }
      }

      void firstWorkflow.continueDraft(
        draft.run.id,
        `执行 file_system ${String(preparedArgs.action)}`,
        makeTarget(31, siteUrl),
      );
      await dispatchedBarrier;

      // Verify the planner created static capability `replay: "safe"` while workflow persisted `effectiveCapability`!
      const persistedCalls = await database.toolCalls.where("runId").equals(draft.run.id).toArray();
      expect(persistedCalls).toHaveLength(1);
      const persistedCall = persistedCalls[0];
      if (!persistedCall) throw new Error("missing persisted call");
      expect(persistedCall.status).toBe("dispatched");
      expect(persistedCall.capability.replay).toBe("safe");

      // Release in-memory lease to simulate Service Worker restart:
      await database.conversationLeases.clear();

      const recoveredSupervisor = await AgentSupervisor.open(database);
      const replayDispatchSpy = vi.fn((call, ctx) => dispatcher.dispatch(call, ctx));
      const reconcileSpy = vi.fn(async (call, ctx) => {
        const reconciled = await reconcileFileSystemCall(fileSystem, call, ctx);
        return reconciled
          ? {
              ok: true as const,
              observation: JSON.stringify(reconciled.result),
              outputTrust: "local-file" as const,
            }
          : undefined;
      });

      const secondWorkflow = new AgentWorkflow({
        database,
        supervisor: recoveredSupervisor,
        loadProviderProfile: async () => testProfile,
        tools: registry.definitions(),
        preflightTool: (call, ctx) => dispatcher.preflight(call, ctx),
        classifyToolCapability: (call, ctx) => dispatcher.classifyCapability(call, ctx),
        dispatchTool: replayDispatchSpy,
        reconcileTool: reconcileSpy,
        createProvider: (): ModelProvider => ({
          profile: testProfile,
          async *stream() {
            yield { type: "text", delta: "恢复后继续完成" };
            yield { type: "finish", reason: "stop" };
          },
        }),
      });

      const runAfterSupervisorOpen = await recoveredSupervisor.getRun(draft.run.id);
      if (runAfterSupervisorOpen?.status !== "uncertain") {
        await secondWorkflow.recoverRun(draft.run.id);
        await secondWorkflow.waitForIdle(draft.run.id);
      }

      const finalSnapshot = (await secondWorkflow.getSnapshot(
        draft.run.id,
      )) as AgentSessionSnapshot;
      return {
        persistedCall,
        finalSnapshot,
        replayDispatchSpy,
        reconcileSpy,
        seededRevision,
      };
    };

    // 1. `read` -> effective replay is `"safe"` -> re-dispatches read and completes:
    const readOutcome = await runScenario(
      { action: "read", path: "seed.txt" },
      async (files, ws) => {
        await files.execute(
          { action: "write", path: "seed.txt", content: "hello-read" },
          { workspaceId: ws },
        );
        return { action: "read", path: "seed.txt" };
      },
    );
    expect(readOutcome.persistedCall.effectiveCapability?.replay).toBe("safe");
    expect(readOutcome.replayDispatchSpy).toHaveBeenCalledTimes(1);
    expect(readOutcome.reconcileSpy).not.toHaveBeenCalled();
    expect(readOutcome.finalSnapshot.run.status).toBe("completed");
    expect(
      readOutcome.finalSnapshot.messages.some(
        (m) => m.role === "tool" && m.content.includes("hello-read"),
      ),
    ).toBe(true);

    // 2. `write` -> effective replay is `"reconcile"` -> reconciles without re-dispatching and completes:
    const writeOutcome = await runScenario({
      action: "write",
      path: "written.txt",
      content: "once-only",
    });
    expect(writeOutcome.persistedCall.effectiveCapability?.replay).toBe("reconcile");
    expect(writeOutcome.reconcileSpy).toHaveBeenCalledTimes(1);
    expect(writeOutcome.replayDispatchSpy).not.toHaveBeenCalled();
    expect(writeOutcome.finalSnapshot.run.status).toBe("completed");

    // 3. `remove` -> effective replay is `"never"` -> transitions to `"uncertain"` without replaying or reconciling:
    const removeOutcome = await runScenario(
      { action: "remove", path: "temp.txt" },
      async (files, ws) => {
        const created = (await files.execute(
          { action: "write", path: "temp.txt", content: "to-delete" },
          { workspaceId: ws },
        )) as { file: { revision: string } };
        return {
          action: "remove",
          path: "temp.txt",
          expectedRevision: created.file.revision,
        };
      },
    );
    expect(removeOutcome.persistedCall.effectiveCapability?.replay).toBe("never");
    expect(removeOutcome.replayDispatchSpy).not.toHaveBeenCalled();
    expect(removeOutcome.reconcileSpy).not.toHaveBeenCalled();
    expect(removeOutcome.finalSnapshot.run.status).toBe("uncertain");
  });

  it("[P2-1] reads > 500 KiB mixed Chinese/ASCII files end-to-end via server_fs_read and Companion filesystem_read byte cursors", async () => {
    const dir = await createTempDir();
    const segment = "第1节-DuoFlow大文件混合字节分页验证-🚀-AlphaBravoCharlie-0123456789\n";
    const fullText = segment.repeat(8_500);
    const fullBytes = Buffer.from(fullText, "utf8");
    expect(fullBytes.byteLength).toBeGreaterThan(550 * 1024);
    await writeFile(join(dir, "corpus.txt"), fullBytes);

    // 1. Server `server_fs_read` wired to real `FileWorkspace`:
    const workspace = new FileWorkspace(dir, []);
    const serverSettings = {
      url: "http://127.0.0.1:8787/remote/assist",
      authMode: "token" as const,
      username: "",
      password: "",
      token: "tok",
    };
    const serverTools = createServerTools(
      {
        json: async (_settings, endpoint, body) => {
          expect(endpoint).toBe("/fs/read");
          const req = body as { path: string; offset?: number; length?: number };
          return workspace.read(req.path, {
            ...(req.offset === undefined ? {} : { offset: req.offset }),
            ...(req.length === undefined ? {} : { length: req.length }),
          });
        },
        binary: async () => new ArrayBuffer(0),
      },
      serverSettings,
      {
        settings: serverSettings,
        generation: 1,
        health: { ok: true, version: "0.5.0", capabilities: ["fs"] },
        tools: [
          {
            type: "function",
            xDuoFlow: { risk: "PRIVILEGED_IO", outputTrust: "server", timeoutMs: 60_000 },
            function: {
              name: "server_fs_read",
              description: "read",
              parameters: {
                type: "object",
                properties: { path: { type: "string" } },
                required: ["path"],
              },
            },
          },
        ],
      },
      new Set(),
    );
    const serverFsRead = serverTools.find((t) => t.definition.name === "server_fs_read");
    if (!serverFsRead) throw new Error("missing server_fs_read");

    let serverOffset = 0;
    const serverChunks: string[] = [];
    let serverPages = 0;
    while (true) {
      serverPages += 1;
      // Deliberately request maxChars=200_000 on first page to verify it never degrades into a `preview` wrapper!
      const maxChars = serverPages === 1 ? 200_000 : 90_000;
      const normalizedArgs = serverFsRead.normalizeArguments
        ? serverFsRead.normalizeArguments({ path: "corpus.txt", offset: serverOffset, maxChars })
        : { path: "corpus.txt", offset: serverOffset, maxChars };
      const res = await serverFsRead.execute(
        ToolCallSchema.parse({
          id: createId("tool"),
          runId: createId("run"),
          name: "server_fs_read",
          arguments: normalizedArgs,
          capability: serverFsRead.definition.capability,
          definitionDigest: await toolDefinitionDigest(serverFsRead.definition),
          status: "dispatched",
          idempotencyKey: `srv-${serverPages}`,
          createdAt: 1,
          updatedAt: 1,
        }),
        { site: "https://example.test" },
      );
      expect(res.observation.length).toBeLessThanOrEqual(200_000);
      const parsed = JSON.parse(res.observation) as {
        preview?: string;
        content: string;
        offset: number;
        nextOffset: number | null;
        truncated: boolean;
        truncationNote?: string;
      };
      expect(parsed.preview).toBeUndefined();
      expect(typeof parsed.content).toBe("string");
      expect(parsed.content.includes("…(已截断")).toBe(false);
      expect(parsed.offset).toBe(serverOffset);
      serverChunks.push(parsed.content);
      if (parsed.nextOffset === null) break;
      expect(parsed.truncationNote).toBeTruthy();
      expect(parsed.nextOffset).toBeGreaterThan(serverOffset);
      serverOffset = parsed.nextOffset;
    }
    expect(serverPages).toBeGreaterThan(2);
    expect(Buffer.compare(Buffer.from(serverChunks.join(""), "utf8"), fullBytes)).toBe(0);

    // 2. Companion `filesystem_read` wired to real `FilesystemCapability`:
    const hostFs = await FilesystemCapability.create([{ id: "workspace", path: dir }]);
    const companionTools = createCompanionTools({
      health: async () => ({
        protocolVersion: 1,
        hostVersion: "0.3.0",
        capabilities: { filesystem: 1 },
      }),
      call: async (method, params) => {
        expect(method).toBe("filesystem.read");
        return hostFs.read(params);
      },
    });
    const companionFsRead = companionTools.find((t) => t.definition.name === "filesystem_read");
    if (!companionFsRead) throw new Error("missing filesystem_read");

    let companionOffset = 0;
    const companionChunks: string[] = [];
    let companionPages = 0;
    while (true) {
      companionPages += 1;
      const res = await companionFsRead.execute(
        ToolCallSchema.parse({
          id: createId("tool"),
          runId: createId("run"),
          name: "filesystem_read",
          arguments: {
            rootId: "workspace",
            path: "corpus.txt",
            encoding: "utf8",
            offset: companionOffset,
            maxChars: 75_000,
          },
          capability: companionFsRead.definition.capability,
          definitionDigest: await toolDefinitionDigest(companionFsRead.definition),
          status: "dispatched",
          idempotencyKey: `cmp-${companionPages}`,
          createdAt: 1,
          updatedAt: 1,
        }),
        { site: "https://example.test", approvalGranted: true },
      );
      const parsed = JSON.parse(res.observation) as {
        data: string;
        offset: number;
        nextOffset: number | null;
      };
      expect(parsed.offset).toBe(companionOffset);
      companionChunks.push(parsed.data);
      if (parsed.nextOffset === null) break;
      expect(parsed.nextOffset).toBeGreaterThan(companionOffset);
      companionOffset = parsed.nextOffset;
    }
    expect(companionPages).toBeGreaterThan(2);
    expect(Buffer.compare(Buffer.from(companionChunks.join(""), "utf8"), fullBytes)).toBe(0);
  });

  it("[P2-2 & P2-3] preserves paragraph boundaries across any maxChars archive size and supports elementRef + inferred element scope through ToolDispatcher", async () => {
    document.body.innerHTML = `
      <main>
        <p id="p1">Alpha</p>
        <p id="p2">BravoLongParagraphWith中文AndEmoji😀12345</p>
        <section id="card"><p>局部卡片正文内容</p></section>
      </main>
    `;
    const database = createDatabase();
    const fileSystem = new FileSystemService(database);
    const pageContent = new PageContentService(
      document,
      "doc-page-text",
      () => document.querySelector("main") ?? document.body,
    );
    const registry = registerPageTools(
      new ToolRegistry(),
      async (_target, command) => {
        if (command.type === "getPageText") {
          const parsed = GetPageTextCommandSchema.parse(command);
          return pageContent.read(parsed);
        }
        if (command.type === "resolveText") {
          const parsed = ResolveTextCommandSchema.parse(command);
          return pageContent.resolve(parsed);
        }
        throw new Error(`unexpected command ${command.type}`);
      },
      {
        navigateRun: async () => undefined,
        openRunTab: async () => ({ tabId: 1, frameId: 0, url: location.href }),
        goBack: async () => undefined,
        waitForDocument: async () => undefined,
      },
      fileSystem,
    );
    const grants = new GrantService(createSessionStorage());
    const dispatcher = new ToolDispatcher(registry, grants);
    const conversationId = createId("conversation");
    const runId = createId("run");
    const pageTarget = makeTarget(5, location.href, "doc-page-text");
    const ctx: DispatchContext = {
      mode: "autonomous",
      site: location.href,
      workspaceOrigin: location.origin,
      conversationId,
      target: pageTarget,
      surface: "agent",
      source: "user",
    };

    const callTool = async (name: string, args: Record<string, unknown>) => {
      const reg = registry.get(name);
      if (!reg) throw new Error(`missing tool ${name}`);
      const call = ToolCallSchema.parse({
        id: createId("tool"),
        runId,
        name,
        arguments: args,
        capability: reg.definition.capability,
        definitionDigest: await toolDefinitionDigest(reg.definition),
        status: "dispatched",
        idempotencyKey: crypto.randomUUID(),
        createdAt: 1,
        updatedAt: 1,
      });
      return dispatcher.dispatch(call, ctx);
    };

    // P2-2: Export identical DOM under maxChars=5, maxChars=11, and maxChars=12000:
    const directRead = await callTool("get_page_text", { maxChars: 12_000 });
    expect(directRead.ok).toBe(true);
    const directPayload = JSON.parse(
      (directRead as { ok: true; observation: string }).observation,
    ) as {
      text: string;
      snapshotRef: string;
    };
    expect(directPayload.text).toBe(
      "Alpha\n\nBravoLongParagraphWith中文AndEmoji😀12345\n\n局部卡片正文内容",
    );

    const exportedTexts: string[] = [];
    for (const maxChars of [5, 11, 12_000]) {
      const path = `captures/out-${maxChars}.txt`;
      const res = await callTool("get_page_text", {
        maxChars,
        output: { path },
      });
      expect(res.ok).toBe(true);
      const obs = JSON.parse((res as { ok: true; observation: string }).observation) as {
        blocks?: unknown;
        output: { complete: boolean };
      };
      expect(obs.output.complete).toBe(true);
      // includeBlocks defaulted to false, so visible receipt stays compact:
      expect(obs.blocks).toBeUndefined();

      const saved = (await fileSystem.execute(
        { action: "read", path },
        { workspaceId: `origin:${location.origin}:conversation:${conversationId}` },
      )) as { content: string };
      exportedTexts.push(saved.content);
    }
    expect(exportedTexts[0]).toBe(directPayload.text);
    expect(exportedTexts[1]).toBe(directPayload.text);
    expect(exportedTexts[2]).toBe(directPayload.text);

    // P2-3 (a): Omit `scope` while passing `selector` -> automatically infers `scope: "element"`:
    const selectorOnly = await callTool("get_page_text", { selector: "#card" });
    expect(selectorOnly.ok).toBe(true);
    expect(
      JSON.parse((selectorOnly as { ok: true; observation: string }).observation),
    ).toMatchObject({
      ok: true,
      text: "局部卡片正文内容",
      coverage: { scope: "element" },
    });

    // Explicit conflict (`scope: "main"` + `selector`) fails cleanly in preflight:
    const regPageText = registry.get("get_page_text");
    if (!regPageText) throw new Error("missing get_page_text");
    const conflictingCall = ToolCallSchema.parse({
      id: createId("tool"),
      runId,
      name: "get_page_text",
      arguments: { scope: "main", selector: "#card" },
      capability: regPageText.definition.capability,
      definitionDigest: await toolDefinitionDigest(regPageText.definition),
      status: "planned",
      idempotencyKey: crypto.randomUUID(),
      createdAt: 1,
      updatedAt: 1,
    });
    const conflictPreflight = await dispatcher.preflight(conflictingCall, ctx);
    expect(conflictPreflight?.ok).toBe(false);

    // P2-3 (b): Discover `elementRef` via `resolve_text` (element query), then read back via `get_page_text({ elementRef })` through ToolDispatcher:
    const resolved = await callTool("resolve_text", {
      snapshotRef: directPayload.snapshotRef,
      queries: [{ id: "q-card", element: { selector: "#card" } }],
    });
    expect(resolved.ok).toBe(true);
    const resolvedPayload = JSON.parse(
      (resolved as { ok: true; observation: string }).observation,
    ) as {
      items: Array<{ status: string; elementRef?: string }>;
    };
    const elementRef = resolvedPayload.items[0]?.elementRef;
    expect(elementRef).toMatch(/^element_/u);

    const readByElementRef = await callTool("get_page_text", { elementRef });
    expect(readByElementRef.ok).toBe(true);
    expect(
      JSON.parse((readByElementRef as { ok: true; observation: string }).observation),
    ).toMatchObject({
      ok: true,
      text: "局部卡片正文内容",
      coverage: { scope: "element" },
    });
  });

  it("[P2-4] rejects missing action-group parameters like move without index during preflight before approval or execution", async () => {
    const controller = {
      list: vi.fn(async () => []),
      open: vi.fn(),
      activate: vi.fn(async (id: number) => ({ id })),
      update: vi.fn(),
      reload: vi.fn(),
      duplicate: vi.fn(),
      move: vi.fn(async (ids: number[]) => ids.map((id) => ({ id }))),
      group: vi.fn(),
      ungroup: vi.fn(),
      discard: vi.fn(),
      close: vi.fn(),
      captureVisible: vi.fn(),
    };
    const registry = registerBrowserControlTools(new ToolRegistry(), controller as never);
    const grants = new GrantService(createSessionStorage());
    const dispatcher = new ToolDispatcher(registry, grants);
    const tool = registry.get("browser_tab_update");
    if (!tool) throw new Error("missing browser_tab_update");

    // Parameter schema explicitly documents action parameter groups:
    expect(tool.definition.description).toContain("move 需");
    expect(tool.definition.description).toContain("index");

    const makeUpdateCall = async (args: Record<string, unknown>) =>
      ToolCallSchema.parse({
        id: createId("tool"),
        runId: createId("run"),
        name: "browser_tab_update",
        arguments: args,
        capability: tool.definition.capability,
        definitionDigest: await toolDefinitionDigest(tool.definition),
        status: "planned",
        idempotencyKey: crypto.randomUUID(),
        createdAt: 1,
        updatedAt: 1,
      });

    const ctx: DispatchContext = {
      mode: "guarded",
      site: "https://tabs.example/",
      surface: "agent",
      source: "user",
    };

    // Missing `index` on `move` fails in `preflight` (and `requiresApproval` does not prompt):
    const missingIndexCall = await makeUpdateCall({ action: "move", tab_ids: [1, 2] });
    const preflightError = await dispatcher.preflight(missingIndexCall, ctx);
    expect(preflightError).toBeDefined();
    expect(preflightError?.ok).toBe(false);
    if (preflightError && !preflightError.ok) {
      expect(preflightError.error.code).toBe("INVALID_CONFIGURATION");
      expect(preflightError.error.message).toContain("index");
    }
    expect(await dispatcher.requiresApproval(missingIndexCall, ctx)).toBe(false);
    expect(controller.move).not.toHaveBeenCalled();

    // Valid alias (`move` with single `tab_id` + `index`, and `activate` with single-element `tab_ids`) still passes preflight and executes:
    const validAliasMove = await makeUpdateCall({ action: "move", tab_id: 9, index: 0 });
    expect(await dispatcher.preflight(validAliasMove, ctx)).toBeUndefined();
    const moveRes = await dispatcher.dispatch(validAliasMove, { ...ctx, mode: "autonomous" });
    expect(moveRes.ok).toBe(true);
    expect(controller.move).toHaveBeenCalledWith([9], { index: 0 });

    const validAliasActivate = await makeUpdateCall({ action: "activate", tab_ids: [4] });
    expect(await dispatcher.preflight(validAliasActivate, ctx)).toBeUndefined();
    const activateRes = await dispatcher.dispatch(validAliasActivate, {
      ...ctx,
      mode: "autonomous",
    });
    expect(activateRes.ok).toBe(true);
    expect(controller.activate).toHaveBeenCalledWith(4);
  });

  it("[P2-5] blocks console_logs(clear:true) and Companion/Server tts in read_only mode while allowing normal console log reads", async () => {
    const clearConsoleLogs = vi.fn(async () => undefined);
    const flushConsoleLogs = vi.fn(async () => undefined);
    const consoleLogsRead = vi.fn(() => [
      { level: "info" as const, text: "ready", timestamp: 1, source: "console-api" },
    ]);
    const companionSpeak = vi.fn(async () => ({ spoken: true }));
    const serverPlayAudio = vi.fn(async () => undefined);
    const serverBinary = vi.fn(async () => new Uint8Array([0x49, 0x44, 0x33]).buffer);

    const registry = new ToolRegistry();
    registerBrowserRuntimeTools(registry, {
      downloads: { download: vi.fn() },
      clearConsoleLogs,
      flushConsoleLogs,
      requestCompaction: vi.fn(),
      cdp: {
        acquire: vi.fn(async () => ({ send: vi.fn(async () => undefined), release: vi.fn() })),
        consoleLogs: consoleLogsRead,
      },
    });

    const companionTools = createCompanionTools({
      health: async () => ({ protocolVersion: 1, hostVersion: "0.3.0", capabilities: { tts: 1 } }),
      call: companionSpeak,
    });
    const companionTts = companionTools.find((t) => t.definition.name === "tts");
    if (!companionTts) throw new Error("missing companion tts");

    const serverSettings = {
      url: "http://127.0.0.1:8787/remote/assist",
      authMode: "token" as const,
      username: "",
      password: "",
      token: "tok",
    };
    const serverTools = createServerTools(
      { json: vi.fn(), binary: serverBinary },
      serverSettings,
      {
        settings: serverSettings,
        generation: 1,
        health: { ok: true, version: "0.5.0", capabilities: ["tts"] },
        tools: [
          {
            type: "function",
            xDuoFlow: { risk: "PAGE_REVERSIBLE", outputTrust: "trusted-status", timeoutMs: 30_000 },
            function: {
              name: "tts",
              description: "tts",
              parameters: {
                type: "object",
                properties: { text: { type: "string" } },
                required: ["text"],
              },
            },
          },
        ],
      },
      new Set(),
      serverPlayAudio,
    );
    const serverTts = serverTools.find((t) => t.definition.name === "tts");
    if (!serverTts) throw new Error("missing server tts");

    const grants = new GrantService(createSessionStorage());
    let activeTtsSource: "companion" | "server" = "companion";
    const dispatcher = new ToolDispatcher(registry, grants, async (name) => {
      if (name === "tts") return activeTtsSource === "companion" ? companionTts : serverTts;
      return undefined;
    });

    const runWithMode = async (
      name: string,
      args: Record<string, unknown>,
      mode: RunMode,
      registered = registry.get(name),
    ) => {
      if (!registered) throw new Error(`missing tool ${name}`);
      const call = ToolCallSchema.parse({
        id: createId("tool"),
        runId: createId("run"),
        name,
        arguments: args,
        capability: registered.definition.capability,
        definitionDigest: await toolDefinitionDigest(registered.definition),
        status: "dispatched",
        idempotencyKey: crypto.randomUUID(),
        createdAt: 1,
        updatedAt: 1,
      });
      return dispatcher.dispatch(call, {
        mode,
        site: "https://app.example/",
        target: makeTarget(7, "https://app.example/"),
        surface: "agent",
        source: "user",
      });
    };

    // 1. Normal console_logs read works in read_only mode:
    const readRes = await runWithMode("console_logs", { limit: 10 }, "read_only");
    expect(readRes.ok).toBe(true);
    expect(consoleLogsRead).toHaveBeenCalledTimes(1);

    // 2. console_logs({ clear: true }) is blocked in read_only mode and has replay: "never":
    const consoleLogsTool = registry.get("console_logs");
    if (!consoleLogsTool) throw new Error("missing console_logs");
    const clearCap = await dispatcher.classifyCapability(
      ToolCallSchema.parse({
        id: createId("tool"),
        runId: createId("run"),
        name: "console_logs",
        arguments: { clear: true },
        capability: consoleLogsTool.definition.capability,
        definitionDigest: await toolDefinitionDigest(consoleLogsTool.definition),
        status: "planned",
        idempotencyKey: "k",
        createdAt: 1,
        updatedAt: 1,
      }),
      { mode: "read_only", site: "https://app.example/" },
    );
    expect(clearCap).toMatchObject({ effect: "reversible-write", replay: "never" });

    const clearRes = await runWithMode("console_logs", { clear: true }, "read_only");
    expect(clearRes.ok).toBe(false);
    if (!clearRes.ok) expect(clearRes.error.code).toBe("PERMISSION_DENIED");
    expect(clearConsoleLogs).not.toHaveBeenCalled();

    // 3. Companion TTS is blocked in read_only mode and has replay: "never":
    activeTtsSource = "companion";
    expect(companionTts.definition.capability.replay).toBe("never");
    const companionTtsRes = await runWithMode("tts", { text: "你好" }, "read_only", companionTts);
    expect(companionTtsRes.ok).toBe(false);
    if (!companionTtsRes.ok) expect(companionTtsRes.error.code).toBe("PERMISSION_DENIED");
    expect(companionSpeak).not.toHaveBeenCalled();

    // 4. Server TTS is blocked in read_only mode and has replay: "never":
    activeTtsSource = "server";
    expect(serverTts.definition.capability.replay).toBe("never");
    const serverTtsRes = await runWithMode("tts", { text: "你好" }, "read_only", serverTts);
    expect(serverTtsRes.ok).toBe(false);
    if (!serverTtsRes.ok) expect(serverTtsRes.error.code).toBe("PERMISSION_DENIED");
    expect(serverBinary).not.toHaveBeenCalled();
    expect(serverPlayAudio).not.toHaveBeenCalled();
  });

  it("[R2 P1-1] paginates 200,000-byte Base64 Companion reads cleanly without dropping tail bytes", async () => {
    const dir = await createTempDir();
    const raw = Buffer.alloc(200_000);
    for (let i = 0; i < raw.length; i += 1) {
      raw[i] = (i * 31 + 17) & 0xff;
    }
    const expectedHash = createHash("sha256").update(raw).digest("hex");
    await writeFile(join(dir, "binary.bin"), raw);

    const hostFs = await FilesystemCapability.create([{ id: "workspace", path: dir }]);
    const tools = await loadCompanionTools(
      {
        health: async () => ({
          protocolVersion: 1,
          hostVersion: "0.1.2",
          capabilities: { filesystem: 1 },
        }),
        call: async (method, params) => {
          expect(method).toBe("filesystem.read");
          return hostFs.read(params);
        },
      },
      new Set(),
    );
    const fsRead = tools.find((t) => t.definition.name === "filesystem_read");
    if (!fsRead) throw new Error("missing filesystem_read");

    const digest = await toolDefinitionDigest(fsRead.definition);
    const decodedChunks: Buffer[] = [];
    let offset = 0;
    let pages = 0;
    while (true) {
      pages += 1;
      const res = await fsRead.execute(
        ToolCallSchema.parse({
          id: createId("tool"),
          runId: createId("run"),
          name: "filesystem_read",
          arguments: {
            rootId: "workspace",
            path: "binary.bin",
            encoding: "base64",
            offset,
            maxBytes: 200_000,
          },
          capability: fsRead.definition.capability,
          definitionDigest: digest,
          status: "dispatched",
          idempotencyKey: `b64-${pages}`,
          createdAt: 1,
          updatedAt: 1,
        }),
        { site: "https://example.test", approvalGranted: true },
      );
      const parsed = JSON.parse(res.observation) as {
        data: string;
        bytes: number;
        offset: number;
        nextOffset: number | null;
        truncated: boolean;
      };
      const chunk = Buffer.from(parsed.data, "base64");
      expect(chunk.byteLength).toBe(parsed.bytes);
      expect(parsed.offset).toBe(offset);
      decodedChunks.push(chunk);
      if (parsed.nextOffset === null) break;
      expect(parsed.nextOffset).toBe(offset + chunk.byteLength);
      offset = parsed.nextOffset;
    }
    expect(pages).toBeGreaterThanOrEqual(2);
    const combined = Buffer.concat(decodedChunks);
    expect(combined.byteLength).toBe(raw.byteLength);
    expect(createHash("sha256").update(combined).digest("hex")).toBe(expectedHash);

    // Calling without range params on a 200,000-byte binary file also paginates safely instead of reading the whole file:
    const unpagedRes = await fsRead.execute(
      ToolCallSchema.parse({
        id: createId("tool"),
        runId: createId("run"),
        name: "filesystem_read",
        arguments: { rootId: "workspace", path: "binary.bin", encoding: "base64" },
        capability: fsRead.definition.capability,
        definitionDigest: digest,
        status: "dispatched",
        idempotencyKey: "b64-unpaged",
        createdAt: 1,
        updatedAt: 1,
      }),
      { site: "https://example.test", approvalGranted: true },
    );
    const unpaged = JSON.parse(unpagedRes.observation) as {
      data: string;
      bytes: number;
      nextOffset: number | null;
      truncated: boolean;
    };
    expect(Buffer.from(unpaged.data, "base64").byteLength).toBe(unpaged.bytes);
    expect(unpaged.nextOffset).toBe(unpaged.bytes);
    expect(unpaged.truncated).toBe(true);
  });

  it("[R2 P1-2] keeps llm_process file reads and outputs bound to workspaceOrigin across cross-site navigation", async () => {
    const database = createDatabase();
    const fileSystem = new FileSystemService(database);
    const supervisor = await AgentSupervisor.open(database);
    const grants = new GrantService(createSessionStorage());
    const originA = "https://origin-a.example/article";
    const originB = "https://origin-b.example/other";

    const seenProfileSites: Array<string | undefined> = [];
    const modelService = new ModelProcessingService({
      loadProfile: async (_model, site) => {
        seenProfileSites.push(site);
        return testProfile;
      },
      createProvider: (): ModelProvider => ({
        profile: testProfile,
        async *stream(request) {
          const payload = JSON.stringify(request.messages);
          expect(payload).toContain("这是 A 站保存的原始素材");
          yield {
            type: "text",
            delta: JSON.stringify({
              items: [{ id: "item-1", value: { summary: "来自 A 站原文的摘要" } }],
            }),
          };
          yield { type: "finish", reason: "stop" };
        },
      }),
      readFileSource: async (fileRef, range, context) => {
        const workspaceId = conversationFileSystemWorkspaceId(
          context.ownerConvId,
          context.workspaceOrigin ?? context.site,
        );
        const raw = (await fileSystem.execute(
          {
            action: "read",
            fileRef,
            ...(range === undefined ? {} : { range }),
          },
          {
            workspaceId,
            ...(context.ownerConvId === undefined ? {} : { ownerConvId: context.ownerConvId }),
          },
        )) as { content: string; complete?: boolean };
        return { text: raw.content, complete: raw.complete !== false };
      },
      writeFileOutput: async (path, content, mode, expectedRevision, context) => {
        const workspaceId = conversationFileSystemWorkspaceId(
          context.ownerConvId,
          context.workspaceOrigin ?? context.site,
        );
        return fileSystem.execute(
          {
            action: "write",
            path,
            content,
            contentType: "application/json",
            mode,
            ...(expectedRevision === undefined ? {} : { expectedRevision }),
          },
          {
            workspaceId,
            ...(context.ownerConvId === undefined ? {} : { ownerConvId: context.ownerConvId }),
          },
        );
      },
    });

    const registry = new ToolRegistry();
    registerFileSystemTool(registry, fileSystem);
    registerModelProcessingTools(registry, modelService);
    const dispatcher = new ToolDispatcher(registry, grants);

    const workflow = new AgentWorkflow({
      database,
      supervisor,
      loadProviderProfile: async () => testProfile,
      tools: registry.definitions(),
      dispatchTool: (call, ctx) => dispatcher.dispatch(call, ctx),
      createProvider: (): ModelProvider => ({
        profile: testProfile,
        async *stream() {
          yield { type: "text", delta: "ok" };
          yield { type: "finish", reason: "stop" };
        },
      }),
    });

    const runOnA = await workflow.start({
      prompt: "开始 A 站会话",
      target: makeTarget(41, originA, "doc-a"),
      mode: "autonomous",
    });
    await workflow.waitForIdle(runOnA.run.id);

    // Write source file on origin A:
    const workspaceA = conversationFileSystemWorkspaceId(runOnA.conversation.id, originA);
    const written = (await fileSystem.execute(
      { action: "write", path: "source.txt", content: "这是 A 站保存的原始素材" },
      { workspaceId: workspaceA, ownerConvId: runOnA.conversation.id },
    )) as { file: { fileRef: string } };

    // Navigate the same conversation to origin B and dispatch llm_process with workspaceOrigin=A, site=B:
    const runOnB = await workflow.continueDraft(
      runOnA.run.id,
      "切到 B 站",
      makeTarget(41, originB, "doc-b"),
    );
    await workflow.waitForIdle(runOnB.run.id);

    const llmTool = registry.get("llm_process");
    if (!llmTool) throw new Error("missing llm_process");
    const llmCall = ToolCallSchema.parse({
      id: createId("tool"),
      runId: runOnB.run.id,
      name: "llm_process",
      arguments: {
        instruction: "总结输入文件",
        items: [{ id: "item-1", input: [{ fileRef: written.file.fileRef }] }],
        outputSchema: {
          type: "object",
          properties: { summary: { type: "string" } },
          required: ["summary"],
          additionalProperties: false,
        },
        output: { path: "reports/summary.json", mode: "create" },
      },
      capability: llmTool.definition.capability,
      definitionDigest: await toolDefinitionDigest(llmTool.definition),
      status: "dispatched",
      idempotencyKey: "llm-cross-origin",
      createdAt: 1,
      updatedAt: 1,
    });
    const llmResult = await dispatcher.dispatch(llmCall, {
      mode: "autonomous",
      site: originB,
      workspaceOrigin: new URL(originA).origin,
      conversationId: runOnA.conversation.id,
      target: makeTarget(41, originB, "doc-b"),
      surface: "agent",
      source: "user",
    });
    expect(llmResult.ok, JSON.stringify(llmResult)).toBe(true);
    // Provider profile lookup still received current site B:
    expect(seenProfileSites[0]).toBe(originB);
    const llmPayload = JSON.parse((llmResult as { ok: true; observation: string }).observation) as {
      status: string;
      output?: { file?: { fileRef: string; path: string; revision: string } };
    };
    expect(llmPayload.status).toBe("completed");
    const outputFileRef = llmPayload.output?.file?.fileRef;
    expect(outputFileRef).toBeTruthy();

    // File Panel reads the output back from origin A's workspace:
    const handler = createAgentMessageHandler({
      workflow: Promise.resolve(workflow as never),
      getFileSystem: () => fileSystem,
      documents: {
        get: () => ({
          tabId: 41,
          frameId: 0,
          documentId: "doc-b",
          url: originB,
          navigationEpoch: 2,
          registeredAt: 20,
        }),
      },
      extensionId: "ext-id",
    });
    const panelRead = await handler(
      {
        version: 1,
        id: RequestIdSchema.parse(createId("request")),
        method: "agent.files.read",
        params: { runId: runOnB.run.id, fileRef: outputFileRef },
      },
      {
        id: "ext-id",
        url: "chrome-extension://ext-id/sidepanel.html",
        documentId: "sidepanel-doc",
        frameId: 0,
      },
    );
    expect(panelRead.ok).toBe(true);
    if (!panelRead.ok) throw new Error(panelRead.error.message);
    expect(panelRead.value).toMatchObject({
      content: expect.stringContaining("来自 A 站原文的摘要"),
      file: { path: "reports/summary.json" },
    });
  });

  it("[R2 P2-1] never splits UTF-16 surrogate pairs (emoji) at maxChars=1/2/3 on Server or Companion", async () => {
    const dir = await createTempDir();
    const samples = ["A😀B", "😀中🚀文A😀B"];
    for (const [idx, sample] of samples.entries()) {
      const filename = `emoji-${idx}.txt`;
      await writeFile(join(dir, filename), sample, "utf8");

      const workspace = new FileWorkspace(dir, []);
      const serverSettings = {
        url: "http://127.0.0.1:8787/remote/assist",
        authMode: "token" as const,
        username: "",
        password: "",
        token: "tok",
      };
      const serverTools = createServerTools(
        {
          json: async (_s, _ep, body) => {
            const req = body as { path: string; offset?: number; length?: number };
            return workspace.read(req.path, {
              ...(req.offset === undefined ? {} : { offset: req.offset }),
              ...(req.length === undefined ? {} : { length: req.length }),
            });
          },
          binary: async () => new ArrayBuffer(0),
        },
        serverSettings,
        {
          settings: serverSettings,
          generation: 1,
          health: { ok: true, version: "0.5.0", capabilities: ["fs"] },
          tools: [
            {
              type: "function",
              xDuoFlow: { risk: "PRIVILEGED_IO", outputTrust: "server", timeoutMs: 60_000 },
              function: {
                name: "server_fs_read",
                description: "read",
                parameters: {
                  type: "object",
                  properties: { path: { type: "string" } },
                  required: ["path"],
                },
              },
            },
          ],
        },
        new Set(),
      );
      const serverFsRead = serverTools.find((t) => t.definition.name === "server_fs_read");
      if (!serverFsRead) throw new Error("missing server_fs_read");
      const serverDigest = await toolDefinitionDigest(serverFsRead.definition);

      const hostFs = await FilesystemCapability.create([{ id: "workspace", path: dir }]);
      const companionTools = createCompanionTools(
        {
          health: async () => ({
            protocolVersion: 1,
            hostVersion: "0.1.2",
            capabilities: { filesystem: 1 },
          }),
          call: async (_m, params) => hostFs.read(params),
        },
        { supportsRangeRead: true },
      );
      const companionFsRead = companionTools.find((t) => t.definition.name === "filesystem_read");
      if (!companionFsRead) throw new Error("missing filesystem_read");
      const companionDigest = await toolDefinitionDigest(companionFsRead.definition);

      for (const maxChars of [1, 2, 3]) {
        // Server loop
        let srvOffset = 0;
        const srvParts: string[] = [];
        for (let guard = 0; guard < 32; guard += 1) {
          const res = await serverFsRead.execute(
            ToolCallSchema.parse({
              id: createId("tool"),
              runId: createId("run"),
              name: "server_fs_read",
              arguments: { path: filename, offset: srvOffset, maxChars },
              capability: serverFsRead.definition.capability,
              definitionDigest: serverDigest,
              status: "dispatched",
              idempotencyKey: `srv-e-${idx}-${maxChars}-${guard}`,
              createdAt: 1,
              updatedAt: 1,
            }),
            { site: "https://example.test" },
          );
          const parsed = JSON.parse(res.observation) as {
            content: string;
            nextOffset: number | null;
          };
          expect(parsed.content.includes("\uFFFD")).toBe(false);
          expect(parsed.content.isWellFormed()).toBe(true);
          srvParts.push(parsed.content);
          if (parsed.nextOffset === null) break;
          expect(parsed.nextOffset).toBeGreaterThan(srvOffset);
          srvOffset = parsed.nextOffset;
        }
        expect(srvParts.join("")).toBe(sample);

        // Companion loop
        let cmpOffset = 0;
        const cmpParts: string[] = [];
        for (let guard = 0; guard < 32; guard += 1) {
          const res = await companionFsRead.execute(
            ToolCallSchema.parse({
              id: createId("tool"),
              runId: createId("run"),
              name: "filesystem_read",
              arguments: {
                rootId: "workspace",
                path: filename,
                encoding: "utf8",
                offset: cmpOffset,
                maxChars,
              },
              capability: companionFsRead.definition.capability,
              definitionDigest: companionDigest,
              status: "dispatched",
              idempotencyKey: `cmp-e-${idx}-${maxChars}-${guard}`,
              createdAt: 1,
              updatedAt: 1,
            }),
            { site: "https://example.test", approvalGranted: true },
          );
          const parsed = JSON.parse(res.observation) as {
            data: string;
            nextOffset: number | null;
          };
          expect(parsed.data.includes("\uFFFD")).toBe(false);
          expect(parsed.data.isWellFormed()).toBe(true);
          cmpParts.push(parsed.data);
          if (parsed.nextOffset === null) break;
          expect(parsed.nextOffset).toBeGreaterThan(cmpOffset);
          cmpOffset = parsed.nextOffset;
        }
        expect(cmpParts.join("")).toBe(sample);
      }
    }
  });

  it("[R2 P2-2] migrates legacy origin:null:conversation records to about:blank while preserving newer same-path files", async () => {
    const database = createDatabase();
    const fileSystem = new FileSystemService(database);
    const convId = createId("conversation");
    const legacyWorkspaceId = `origin:null:conversation:${convId}`;
    const newWorkspaceId = conversationFileSystemWorkspaceId(convId, "about:blank");
    expect(newWorkspaceId).toBe(`origin:about:blank:conversation:${convId}`);

    // Seed a newer same-path file under `origin:about:blank:conversation:<id>` first,
    // then seed legacy 0.97.68 records under `origin:null:conversation:<id>` so both coexist before migration:
    const newShared = (await fileSystem.execute(
      { action: "write", path: "shared.txt", content: "新版同名文件内容" },
      { workspaceId: newWorkspaceId, ownerConvId: convId },
    )) as { file: { fileRef: string; revision: string } };
    const oldOnly = (await fileSystem.execute(
      { action: "write", path: "legacy.txt", content: "来自 0.97.68 的旧文件" },
      { workspaceId: legacyWorkspaceId, ownerConvId: convId },
    )) as { file: { fileRef: string; revision: string } };
    const oldShared = (await fileSystem.execute(
      { action: "write", path: "shared.txt", content: "旧版同名文件内容" },
      { workspaceId: legacyWorkspaceId, ownerConvId: convId },
    )) as { file: { fileRef: string; revision: string } };

    // Reading legacy fileRef from the new workspace succeeds:
    await expect(
      fileSystem.execute(
        { action: "read", fileRef: oldOnly.file.fileRef },
        { workspaceId: newWorkspaceId, ownerConvId: convId },
      ),
    ).resolves.toMatchObject({ content: "来自 0.97.68 的旧文件" });

    // Reading the old version of the conflicting path by its historical fileRef still succeeds:
    await expect(
      fileSystem.execute(
        { action: "read", fileRef: oldShared.file.fileRef },
        { workspaceId: newWorkspaceId, ownerConvId: convId },
      ),
    ).resolves.toMatchObject({ content: "旧版同名文件内容" });

    // Reading the conflicting path by path returns the newer active version:
    await expect(
      fileSystem.execute(
        { action: "read", path: "shared.txt" },
        { workspaceId: newWorkspaceId, ownerConvId: convId },
      ),
    ).resolves.toMatchObject({
      content: "新版同名文件内容",
      file: { fileRef: newShared.file.fileRef },
    });

    // Listing the new workspace shows both files, and the legacy workspace is cleanly drained:
    const listed = (await fileSystem.execute(
      { action: "list", recursive: true },
      { workspaceId: newWorkspaceId, ownerConvId: convId },
    )) as { entries: Array<{ path: string }> };
    expect(listed.entries.map((e) => e.path).sort()).toEqual(["legacy.txt", "shared.txt"]);
    expect(
      await database.fileSystemEntries.where("workspaceId").equals(legacyWorkspaceId).count(),
    ).toBe(0);
  });

  it("[R2 P2-3] negotiates legacy 0.1.0 Companion protocol and paginates locally without sending strict-rejected fields", async () => {
    const legacySchema = z
      .object({
        rootId: z.string().min(1),
        path: z.string().min(1),
        encoding: z.enum(["utf8", "base64"]).default("utf8"),
      })
      .strict();

    const utf8Text = "旧宿主0.1.0兼容-A😀B-测试正文".repeat(20);
    const binaryBuf = Buffer.alloc(160_000, 0xab);
    const seenParams: unknown[] = [];

    const tools = await loadCompanionTools(
      {
        health: async () => ({
          protocolVersion: 1,
          hostVersion: "0.1.0",
          capabilities: { filesystem: 1 },
        }),
        call: async (method, params) => {
          expect(method).toBe("filesystem.read");
          seenParams.push(params);
          // Enforce exact 0.1.0 `.strict()` validation:
          const parsed = legacySchema.safeParse(params);
          if (!parsed.success) {
            throw domainError("INVALID_MESSAGE", parsed.error.message);
          }
          if (parsed.data.encoding === "base64") {
            return {
              data: binaryBuf.toString("base64"),
              encoding: "base64",
              bytes: binaryBuf.byteLength,
            };
          }
          return {
            data: utf8Text,
            encoding: "utf8",
            bytes: Buffer.byteLength(utf8Text, "utf8"),
          };
        },
      },
      new Set(),
    );
    const fsRead = tools.find((t) => t.definition.name === "filesystem_read");
    if (!fsRead) throw new Error("missing filesystem_read");
    const digest = await toolDefinitionDigest(fsRead.definition);

    // 1. UTF-8 pagination against strict 0.1.0 host:
    let offset = 0;
    const utf8Parts: string[] = [];
    while (true) {
      const res = await fsRead.execute(
        ToolCallSchema.parse({
          id: createId("tool"),
          runId: createId("run"),
          name: "filesystem_read",
          arguments: { rootId: "workspace", path: "legacy.txt", offset, maxChars: 17 },
          capability: fsRead.definition.capability,
          definitionDigest: digest,
          status: "dispatched",
          idempotencyKey: `legacy-u-${offset}`,
          createdAt: 1,
          updatedAt: 1,
        }),
        { site: "https://example.test", approvalGranted: true },
      );
      const page = JSON.parse(res.observation) as {
        data: string;
        nextOffset: number | null;
      };
      expect(page.data.isWellFormed()).toBe(true);
      utf8Parts.push(page.data);
      if (page.nextOffset === null) break;
      offset = page.nextOffset;
    }
    expect(utf8Parts.join("")).toBe(utf8Text);

    // 2. Base64 pagination against strict 0.1.0 host:
    let binOffset = 0;
    const binParts: Buffer[] = [];
    while (true) {
      const res = await fsRead.execute(
        ToolCallSchema.parse({
          id: createId("tool"),
          runId: createId("run"),
          name: "filesystem_read",
          arguments: {
            rootId: "workspace",
            path: "legacy.bin",
            encoding: "base64",
            offset: binOffset,
            maxBytes: 200_000,
          },
          capability: fsRead.definition.capability,
          definitionDigest: digest,
          status: "dispatched",
          idempotencyKey: `legacy-b-${binOffset}`,
          createdAt: 1,
          updatedAt: 1,
        }),
        { site: "https://example.test", approvalGranted: true },
      );
      const page = JSON.parse(res.observation) as {
        data: string;
        bytes: number;
        nextOffset: number | null;
      };
      const decoded = Buffer.from(page.data, "base64");
      expect(decoded.byteLength).toBe(page.bytes);
      binParts.push(decoded);
      if (page.nextOffset === null) break;
      binOffset = page.nextOffset;
    }
    expect(Buffer.compare(Buffer.concat(binParts), binaryBuf)).toBe(0);
    // Every single RPC sent to 0.1.0 omitted `offset`, `maxBytes`, and `maxChars`:
    for (const p of seenParams) {
      expect(Object.keys(p as Record<string, unknown>).sort()).toEqual([
        "encoding",
        "path",
        "rootId",
      ]);
    }
  });
});
