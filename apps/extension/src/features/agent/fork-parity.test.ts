import "fake-indexeddb/auto";

import { webcrypto } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import type { ModelEvent, ModelProvider } from "@web-assist/agent-core";
import { CanonicalMessageSchema, createId, ProviderProfileSchema } from "@web-assist/contracts";
import { IDBFactory } from "fake-indexeddb";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WebAssistDatabase } from "../../platform/storage/database";
import { ConversationRepository } from "../../platform/storage/repositories";
import { AgentSupervisor } from "../supervisor/supervisor";
import { FileSystemService } from "./file-system";
import { AgentWorkflow } from "./workflow";

const upstreamSource = await readFile(
  resolve(
    import.meta.dirname,
    "../../../../../../web-assist-server/userscript/tampermonkey.web-assist.js",
  ),
  "utf8",
);
const upstreamStartupMarker = "\n  // ---------- J. 启动 ----------";

interface UpstreamForkApi {
  init(): Promise<void>;
  seed(id: string, messages: Array<Record<string, unknown>>): Promise<void>;
  fork(messageId: string): Promise<string | null>;
  conversations(): Record<
    string,
    {
      messages: Array<{
        role?: string;
        toolCalls?: Array<{ id?: string; arguments?: string }>;
      }>;
    }
  >;
  fileSystem(): {
    execute(
      input: Record<string, unknown>,
      context: { workspaceId: string },
    ): Promise<Record<string, unknown>>;
    write(
      input: {
        path: string;
        content: string;
        mode?: "replace";
        expectedRevision?: string;
      },
      context: { workspaceId: string },
    ): Promise<{
      file: { fileRef: string; path: string; revision: string; contentType: string };
    }>;
  };
  read(fileRef: string, workspaceId: string): Promise<{ content: string }>;
  readPath(path: string, workspaceId: string): Promise<{ content: string }>;
  close(): Promise<void>;
}

interface UpstreamOracleWindow {
  __forkParity?: UpstreamForkApi;
  TextEncoder: typeof TextEncoder;
  TextDecoder: typeof TextDecoder;
  structuredClone: typeof structuredClone;
  indexedDB: IDBFactory;
  GM_getValue: (key: string, fallback?: unknown) => unknown;
  GM_setValue: (key: string, value: unknown) => void;
  GM_deleteValue: (key: string) => void;
  GM_listValues: () => string[];
  GM_xmlhttpRequest: () => { abort(): void };
  requestAnimationFrame: (callback: FrameRequestCallback) => number;
  cancelAnimationFrame: (handle: number) => void;
  setTimeout: (callback: () => void, delay?: number) => number;
  clearTimeout: (handle: number) => void;
  HTMLElement: { prototype: { scrollIntoView: () => void } };
  eval: (source: string) => void;
  close: () => void;
}

const { JSDOM } = createRequire(import.meta.url)("jsdom") as {
  JSDOM: new (
    html: string,
    options: { url: string; runScripts: "outside-only"; pretendToBeVisual: boolean },
  ) => { window: UpstreamOracleWindow };
};

function createUpstreamForkHarness(): { api: UpstreamForkApi; close: () => Promise<void> } {
  const marker = upstreamSource.indexOf(upstreamStartupMarker);
  if (marker < 0) throw new Error("上游分支测试启动标记不存在");
  const storage = new Map<string, unknown>();
  const dom = new JSDOM("<!doctype html><html><head></head><body></body></html>", {
    url: "https://fork.test/page",
    runScripts: "outside-only",
    pretendToBeVisual: true,
  });
  const window = dom.window;
  Object.assign(window, {
    TextEncoder,
    TextDecoder,
    structuredClone,
    indexedDB: new IDBFactory(),
    GM_getValue: (key: string, fallback?: unknown) =>
      structuredClone(storage.has(key) ? storage.get(key) : fallback),
    GM_setValue: (key: string, value: unknown) => storage.set(key, structuredClone(value)),
    GM_deleteValue: (key: string) => storage.delete(key),
    GM_listValues: () => [...storage.keys()],
    GM_xmlhttpRequest: () => ({ abort() {} }),
    requestAnimationFrame: (callback: FrameRequestCallback) =>
      window.setTimeout(() => callback(Date.now()), 0),
    cancelAnimationFrame: (handle: number) => window.clearTimeout(handle),
  });
  Object.defineProperty(window, "crypto", { value: webcrypto });
  window.HTMLElement.prototype.scrollIntoView = () => {};
  window.eval(`${upstreamSource.slice(0, marker)}
    GLOBAL.__forkParity = {
      init: async () => { loadSettings(); await initializeConversationStorage(); await initializeAgentArchive(); },
      seed: async (id, messages) => {
        const conversation = { id, title: "父会话", createdAt: 1, updatedAt: 1, messages };
        await conversationRepository.put(conversation);
        convData.conversations[id] = conversation;
        activeConvId = id;
        convData.currentId = id;
      },
      fork: async (messageId) => forkAtAssistant(convData.conversations[activeConvId]?.messages.find((message) => message.id === messageId)),
      conversations: () => structuredClone(convData.conversations),
      fileSystem: () => getAgentFileSystem(),
      read: (fileRef, workspaceId) => getAgentFileSystem().read({ fileRef }, { workspaceId, ownerConvId: workspaceId, generation: runtimeFileSystemGeneration() }),
      readPath: (path, workspaceId) => getAgentFileSystem().read({ path }, { workspaceId, ownerConvId: workspaceId, generation: runtimeFileSystemGeneration() }),
      close: async () => { conversationCoordinator?.close?.(); conversationRepository?.close?.(); },
    };
  })();`);
  const api = window.__forkParity;
  if (!api) throw new Error("上游分支测试 API 未初始化");
  return {
    api,
    close: async () => {
      await api.close();
      window.close();
    },
  };
}

const databases: WebAssistDatabase[] = [];

function createDatabase(): WebAssistDatabase {
  const database = new WebAssistDatabase(`fork-parity-${crypto.randomUUID()}`);
  databases.push(database);
  return database;
}

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(databases.splice(0).map((database) => database.delete()));
});

const profile = ProviderProfileSchema.parse({
  id: "primary",
  name: "Primary",
  kind: "openai-compatible",
  baseUrl: "https://provider.example/v1",
  model: "agent-model",
  apiKey: "secret",
});

function provider(): ModelProvider {
  const events: ModelEvent[] = [
    { type: "text", delta: "已完成分支基线" },
    { type: "finish", reason: "stop" },
  ];
  return {
    profile,
    async *stream(_request, signal) {
      if (signal.aborted) throw new DOMException("aborted", "AbortError");
      yield* events;
    },
  };
}

function target() {
  return {
    tabId: 7,
    windowId: 2,
    frameId: 0,
    documentId: "fork-parity-document",
    url: "https://fork.test/page",
    navigationEpoch: 1,
  };
}

async function runExtensionFork(versioned: boolean) {
  const database = createDatabase();
  const supervisor = await AgentSupervisor.open(database);
  const workflow = new AgentWorkflow({
    database,
    supervisor,
    loadProviderProfile: async () => profile,
    createProvider: () => provider(),
    tools: [],
    dispatchTool: vi.fn(),
  });
  const fileSystem = new FileSystemService(database);
  const started = await workflow.start({ prompt: "基线分支会话", target: target() });
  await workflow.waitForIdle(started.run.id);
  const sourceWorkspaceId = `origin:https://fork.test:conversation:${started.conversation.id}`;
  const original = (await fileSystem.execute(
    { action: "write", path: "notes/report.txt", content: "分支初始正文" },
    { workspaceId: sourceWorkspaceId },
  )) as { file: { fileRef: string; path: string; revision: string; contentType: string } };
  const historicalRef = original.file.fileRef;
  if (versioned) {
    await fileSystem.execute(
      {
        action: "write",
        path: original.file.path,
        content: "分支当前正文",
        mode: "replace",
        expectedRevision: original.file.revision,
      },
      { workspaceId: sourceWorkspaceId },
    );
  }

  const snapshot = await workflow.getSnapshot(started.run.id);
  if (!snapshot) throw new Error("扩展源会话快照缺失");
  const userMessage = snapshot.messages.find(({ role }) => role === "user");
  const assistantMessage = snapshot.messages.filter(({ role }) => role === "assistant").at(-1);
  if (!userMessage || !assistantMessage) throw new Error("扩展分支对话消息缺失");
  const callId = "fork-parity-read-call";
  const readResult = {
    ok: true,
    fileRef: historicalRef,
    file: original.file,
    content: "分支初始正文",
  };
  const callMessage = CanonicalMessageSchema.parse({
    ...assistantMessage,
    toolCalls: [
      {
        id: callId,
        name: "file_system",
        arguments: { action: "read", fileRef: historicalRef },
        status: "committed",
      },
    ],
    createdAt: snapshot.conversation.updatedAt + 1,
    updatedAt: snapshot.conversation.updatedAt + 1,
  });
  const toolMessage = CanonicalMessageSchema.parse({
    id: createId("message"),
    conversationId: snapshot.conversation.id,
    role: "tool",
    content: JSON.stringify(readResult),
    toolResult: {
      toolCallId: callId,
      name: "file_system",
      result: JSON.stringify(readResult),
      outputTrust: "page",
      status: "completed",
    },
    createdAt: snapshot.conversation.updatedAt + 2,
    updatedAt: snapshot.conversation.updatedAt + 2,
  });
  const forkPoint = CanonicalMessageSchema.parse({
    id: createId("message"),
    conversationId: snapshot.conversation.id,
    role: "assistant",
    content: "分支点",
    createdAt: snapshot.conversation.updatedAt + 3,
    updatedAt: snapshot.conversation.updatedAt + 3,
  });
  const messages = [userMessage, callMessage, toolMessage, forkPoint];
  await new ConversationRepository(database).save(
    {
      ...snapshot.conversation,
      messageIds: messages.map(({ id }) => id),
      revision: snapshot.conversation.revision + 3,
      updatedAt: snapshot.conversation.updatedAt + 3,
    },
    messages,
  );

  const forked = await workflow.forkConversation(started.run.id, forkPoint.id, target());
  const branchWorkspaceId = `origin:https://fork.test:conversation:${forked.conversation.id}`;
  const branchCall = forked.messages
    .flatMap(({ toolCalls }) => toolCalls ?? [])
    .find(({ id }) => id === callId);
  const branchRef = String(branchCall?.arguments.fileRef ?? "");
  if (!branchRef) throw new Error("扩展分支没有重映射工具引用");
  const branchRead = await fileSystem.execute(
    { action: "read", fileRef: branchRef },
    { workspaceId: branchWorkspaceId },
  );
  const branchPathRead = await fileSystem.execute(
    { action: "read", path: "notes/report.txt" },
    { workspaceId: branchWorkspaceId },
  );
  return {
    branchContent: (branchRead as { content: string }).content,
    branchPathContent: (branchPathRead as { content: string }).content,
    fileRefRemapped: branchRef !== historicalRef,
    parentContent: (
      (await fileSystem.execute(
        { action: "read", fileRef: historicalRef },
        { workspaceId: sourceWorkspaceId },
      )) as { content: string }
    ).content,
  };
}

async function runUpstreamFork(versioned: boolean) {
  const harness = createUpstreamForkHarness();
  try {
    const { api } = harness;
    await api.init();
    const parentId = "fork-parity-parent";
    const fileSystem = api.fileSystem();
    const original = await fileSystem.write(
      { path: "notes/report.txt", content: "分支初始正文" },
      { workspaceId: parentId },
    );
    if (versioned) {
      await fileSystem.write(
        {
          path: "notes/report.txt",
          content: "分支当前正文",
          mode: "replace",
          expectedRevision: original.file.revision,
        },
        { workspaceId: parentId },
      );
    }
    const toolResult = {
      ok: true,
      fileRef: original.file.fileRef,
      file: original.file,
      content: "分支初始正文",
    };
    await api.seed(parentId, [
      {
        id: "fork-parity-user",
        role: "user",
        content: "基线分支会话",
      },
      {
        id: "fork-parity-call",
        role: "assistant",
        content: "已读取报告",
        toolCalls: [
          {
            id: "fork-parity-read-call",
            name: "file_system",
            arguments: JSON.stringify({ action: "read", fileRef: original.file.fileRef }),
            result: JSON.stringify(toolResult),
          },
        ],
      },
      { id: "fork-parity-assistant", role: "assistant", content: "分支点", toolCalls: [] },
    ]);
    const branchId = await api.fork("fork-parity-assistant");
    if (!branchId) throw new Error("上游未能创建分支会话");
    const branch = api.conversations()[branchId];
    if (!branch) throw new Error("上游分支会话未持久化");
    const branchCall = branch.messages
      .flatMap(({ toolCalls }) => toolCalls ?? [])
      .find(({ id }) => id === "fork-parity-read-call");
    const args = JSON.parse(String(branchCall?.arguments ?? "{}")) as { fileRef?: string };
    const branchRef = args.fileRef;
    if (!branchRef) throw new Error("上游分支没有重映射工具引用");
    return {
      branchContent: (await api.read(branchRef, branchId)).content,
      branchPathContent: (await api.readPath("notes/report.txt", branchId)).content,
      fileRefRemapped: branchRef !== original.file.fileRef,
      parentContent: (await api.read(original.file.fileRef, parentId)).content,
    };
  } finally {
    await harness.close();
  }
}

describe("upstream and MV3 fork behavior oracle", () => {
  it("matches common FileSystem operations against the current upstream", async () => {
    const harness = createUpstreamForkHarness();
    const database = createDatabase();
    const upstreamWorkspaceId = "filesystem-parity-upstream";
    const extensionWorkspaceId = "filesystem-parity-extension";
    const extensionFileSystem = new FileSystemService(database);

    try {
      await harness.api.init();
      const upstreamFileSystem = harness.api.fileSystem();
      const upstreamContext = { workspaceId: upstreamWorkspaceId };
      const extensionContext = { workspaceId: extensionWorkspaceId };
      const run = async (input: Parameters<FileSystemService["execute"]>[0]) => {
        const [upstream, extension] = await Promise.all([
          upstreamFileSystem.execute(input as unknown as Record<string, unknown>, upstreamContext),
          extensionFileSystem.execute(input, extensionContext),
        ]);
        return { upstream, extension: extension as Record<string, unknown> };
      };
      const fileSummary = (value: unknown) => {
        const file = value as Record<string, unknown>;
        return {
          path: file.path,
          contentType: file.contentType,
          encoding: file.encoding,
          bytes: file.bytes,
          contentHash: file.contentHash,
        };
      };

      const created = await run({
        action: "write",
        path: "notes/report.md",
        content: "alpha\nbeta gamma\n",
      });
      expect(fileSummary(created.upstream.file as Record<string, unknown>)).toEqual(
        fileSummary(created.extension.file),
      );

      const ranged = await run({
        action: "read",
        path: "notes/report.md",
        range: { startLine: 2 },
      });
      const readSummary = (value: Record<string, unknown>) => ({
        content: value.content,
        range: value.range,
        complete: value.complete,
      });
      expect(readSummary(ranged.upstream)).toEqual(readSummary(ranged.extension));

      const upstreamCreatedFile = created.upstream.file as Record<string, unknown>;
      const extensionCreatedFile = created.extension.file as Record<string, unknown>;
      const appended = await Promise.all([
        upstreamFileSystem.execute(
          {
            action: "append",
            path: "notes/report.md",
            content: "delta beta",
            expectedRevision: upstreamCreatedFile.revision,
          },
          upstreamContext,
        ),
        extensionFileSystem.execute(
          {
            action: "append",
            path: "notes/report.md",
            content: "delta beta",
            expectedRevision: extensionCreatedFile.revision as string,
          },
          extensionContext,
        ),
      ]);
      expect(fileSummary((appended[0] as Record<string, unknown>).file)).toEqual(
        fileSummary((appended[1] as Record<string, unknown>).file),
      );

      const [upstreamList, extensionList] = await Promise.all([
        upstreamFileSystem.execute({ action: "list", path: "notes" }, upstreamContext),
        extensionFileSystem.execute({ action: "list", path: "notes" }, extensionContext),
      ]);
      const listSummary = (value: Record<string, unknown>) => ({
        count: (value.entries as unknown[]).length,
        entries: (value.entries as Array<Record<string, unknown>>).map((file) => ({
          type: file.type,
          path: file.path,
          ...(file.type === "directory"
            ? {}
            : {
                contentType: file.contentType,
                encoding: file.encoding,
                bytes: file.bytes,
              }),
        })),
      });
      expect(listSummary(upstreamList)).toEqual(
        listSummary(extensionList as Record<string, unknown>),
      );

      const [upstreamSearch, extensionSearch] = await Promise.all([
        upstreamFileSystem.execute(
          { action: "search", path: "notes", query: "beta" },
          upstreamContext,
        ),
        extensionFileSystem.execute(
          { action: "search", path: "notes", query: "beta" },
          extensionContext,
        ),
      ]);
      const searchSummary = (value: Record<string, unknown>) => ({
        complete: value.complete,
        matches: (value.matches as Array<Record<string, unknown>>).map(
          ({ path, line, offset, preview }) => ({ path, line, offset, preview }),
        ),
      });
      expect(searchSummary(upstreamSearch)).toEqual(
        searchSummary(extensionSearch as Record<string, unknown>),
      );

      await expect(
        upstreamFileSystem.execute(
          {
            action: "append",
            path: "notes/report.md",
            content: "stale",
            expectedRevision: upstreamCreatedFile.revision,
          },
          upstreamContext,
        ),
      ).rejects.toMatchObject({ code: "file_conflict" });
      await expect(
        extensionFileSystem.execute(
          {
            action: "append",
            path: "notes/report.md",
            content: "stale",
            expectedRevision: extensionCreatedFile.revision as string,
          },
          extensionContext,
        ),
      ).rejects.toMatchObject({ code: "file_conflict" });
    } finally {
      await harness.close();
    }
  });

  it("matches paged FileSystem listing and search across both runtimes", async () => {
    const harness = createUpstreamForkHarness();
    const database = createDatabase();
    const upstreamWorkspaceId = "filesystem-pages-upstream";
    const extensionWorkspaceId = "filesystem-pages-extension";
    const upstreamFileSystem = harness.api.fileSystem();
    const extensionFileSystem = new FileSystemService(database);
    const upstreamContext = { workspaceId: upstreamWorkspaceId };
    const extensionContext = { workspaceId: extensionWorkspaceId };
    const upstreamExecute = (input: Record<string, unknown>) =>
      upstreamFileSystem.execute(input, upstreamContext);
    const extensionExecute = (input: Record<string, unknown>) =>
      extensionFileSystem.execute(
        input as Parameters<FileSystemService["execute"]>[0],
        extensionContext,
      );
    const collectPages = async (
      execute: (input: Record<string, unknown>) => Promise<unknown>,
      input: Record<string, unknown>,
      summarize: (page: Record<string, unknown>) => unknown,
    ) => {
      const pages: unknown[] = [];
      let cursor: string | undefined;
      for (let index = 0; index < 100; index += 1) {
        const page = (await execute({ ...input, ...(cursor ? { cursor } : {}) })) as Record<
          string,
          unknown
        >;
        pages.push(summarize(page));
        if (typeof page.nextCursor !== "string") return pages;
        cursor = page.nextCursor;
      }
      throw new Error("FileSystem pagination exceeded the test page limit");
    };

    try {
      await harness.api.init();
      const contents = Array.from(
        { length: 32 },
        (_, index) =>
          `entry-${String(index).padStart(2, "0")} ${index % 2 === 0 ? "NEEDLE" : "other"}`,
      ).join("\n");
      const files = [
        { path: "notes/a.txt", content: contents },
        { path: "notes/b.txt", content: "NEEDLE at the beginning\nother\nNEEDLE at the end" },
        { path: "notes/c.txt", content: "no match here" },
        { path: "notes/sub/deep.txt", content: "NEEDLE in a nested file" },
      ];
      for (const file of files) {
        const input = { action: "write", ...file };
        await Promise.all([upstreamExecute(input), extensionExecute(input)]);
      }

      const listSummary = (page: Record<string, unknown>) => ({
        total: page.total,
        hasNextPage: typeof page.nextCursor === "string",
        entries: (page.entries as Array<Record<string, unknown>>).map((entry) => ({
          type: entry.type,
          path: entry.path,
          ...(entry.type === "directory"
            ? {}
            : {
                contentType: entry.contentType,
                encoding: entry.encoding,
                bytes: entry.bytes,
              }),
        })),
      });
      const [upstreamList, extensionList] = await Promise.all([
        collectPages(upstreamExecute, { action: "list", path: "notes", limit: 1 }, listSummary),
        collectPages(extensionExecute, { action: "list", path: "notes", limit: 1 }, listSummary),
      ]);
      const withoutTotal = (pages: unknown[]) =>
        pages.map((page) => {
          const common = { ...(page as Record<string, unknown>) };
          delete common.total;
          return common;
        });
      expect(withoutTotal(extensionList)).toEqual(withoutTotal(upstreamList));
      expect(extensionList.map((page) => (page as { total?: number }).total)).toEqual([4, 4, 4, 4]);
      expect(upstreamList.map((page) => (page as { total?: number }).total)).toEqual([
        undefined,
        undefined,
        undefined,
        undefined,
      ]);

      const [upstreamRecursiveList, extensionRecursiveList] = await Promise.all([
        collectPages(
          upstreamExecute,
          { action: "list", path: "notes", limit: 2, recursive: true },
          listSummary,
        ),
        collectPages(
          extensionExecute,
          { action: "list", path: "notes", limit: 2, recursive: true },
          listSummary,
        ),
      ]);
      expect(withoutTotal(extensionRecursiveList)).toEqual(withoutTotal(upstreamRecursiveList));

      const upstreamSearchDetails: Array<{ scannedBytes: number; previews: string[] }> = [];
      const extensionSearchDetails: Array<{ scannedBytes: number; previews: string[] }> = [];
      const searchSummary =
        (details: Array<{ scannedBytes: number; previews: string[] }>) =>
        (page: Record<string, unknown>) => {
          const matches = page.matches as Array<Record<string, unknown>>;
          details.push({
            scannedBytes: Number(page.scannedBytes) || 0,
            previews: matches.map(({ preview }) => String(preview ?? "")),
          });
          return {
            complete: page.complete,
            hasNextPage: typeof page.nextCursor === "string",
            matches: matches.map(({ path, offset, line }) => ({ path, offset, line })),
          };
        };
      const searchInput = {
        action: "search",
        path: "notes",
        query: "needle",
        limit: 2,
        maxBytes: 128,
      };
      const [upstreamSearch, extensionSearch] = await Promise.all([
        collectPages(upstreamExecute, searchInput, searchSummary(upstreamSearchDetails)),
        collectPages(extensionExecute, searchInput, searchSummary(extensionSearchDetails)),
      ]);
      expect(extensionSearch).toEqual(upstreamSearch);
      expect(
        extensionSearchDetails
          .flatMap(({ scannedBytes }) => scannedBytes)
          .some((value) => value > 0),
      ).toBe(true);
      expect(
        extensionSearchDetails
          .flatMap(({ previews }) => previews)
          .every((preview) => preview.toLocaleLowerCase().includes("needle")),
      ).toBe(true);
    } finally {
      await harness.close();
    }
  });

  it("matches observable branch behavior for a referenced file", async () => {
    const [upstream, extension] = await Promise.all([
      runUpstreamFork(false),
      runExtensionFork(false),
    ]);

    expect(extension).toEqual(upstream);
    expect(extension).toEqual({
      branchContent: "分支初始正文",
      branchPathContent: "分支初始正文",
      fileRefRemapped: true,
      parentContent: "分支初始正文",
    });
  });

  it("preserves immutable file history as a documented native upgrade", async () => {
    const [upstream, extension] = await Promise.all([
      runUpstreamFork(true),
      runExtensionFork(true),
    ]);

    expect(upstream).toEqual({
      branchContent: "分支当前正文",
      branchPathContent: "分支当前正文",
      fileRefRemapped: true,
      parentContent: "分支当前正文",
    });
    expect(extension).toEqual({
      branchContent: "分支初始正文",
      branchPathContent: "分支当前正文",
      fileRefRemapped: true,
      parentContent: "分支初始正文",
    });
  });
});
