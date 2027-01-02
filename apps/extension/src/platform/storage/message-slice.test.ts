import "fake-indexeddb/auto";

import {
  CanonicalMessageSchema,
  ConversationIdSchema,
  ConversationSchema,
  createId,
  MessageIdSchema,
  SettingsSnapshotSchema,
} from "@duoflow/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RemoteControlCoordinator } from "../../features/remote-control/coordinator";
import { RuntimeEventBus } from "../../features/runtime/event-bus";
import { DocumentRegistry } from "../../features/supervisor/document-registry";
import { DuoFlowDatabase } from "./database";
import { ConversationRepository, RemoteControlTaskRepository } from "./repositories";
import { clearTextBlobCache, EXTERNAL_TEXT_THRESHOLD_BYTES } from "./text-blobs";

const databases: DuoFlowDatabase[] = [];

function createTestDatabase(): DuoFlowDatabase {
  const db = new DuoFlowDatabase(`duoflow-slice-${crypto.randomUUID()}`);
  databases.push(db);
  return db;
}

afterEach(async () => {
  clearTextBlobCache();
  await Promise.all(
    databases.splice(0).map(async (db) => {
      db.close();
      await db.delete();
    }),
  );
});

describe("ConversationRepository O(limit) loadMessageSlice & getMessageDetail + RPC", () => {
  it("reads only the requested O(limit) slice via bulkGet and skips heavy tool blobs in summary mode", async () => {
    const db = createTestDatabase();
    const repo = new ConversationRepository(db);
    const convId = ConversationIdSchema.parse(createId("conversation"));
    const total = 180;
    const heavyToolText = "TOOL_PAYLOAD_CHUNK_0123456789\n".repeat(700);
    expect(heavyToolText.length).toBeGreaterThan(EXTERNAL_TEXT_THRESHOLD_BYTES);

    const messages = Array.from({ length: total }, (_, idx) => {
      const id = MessageIdSchema.parse(createId("message"));
      if (idx === 170) {
        return CanonicalMessageSchema.parse({
          id,
          conversationId: convId,
          role: "assistant",
          content: `assistant-with-tool-${idx}`,
          toolCalls: [{ id: "call_heavy", name: "read_file", arguments: { path: "/huge.log" } }],
          createdAt: idx + 1,
          updatedAt: idx + 1,
        });
      }
      if (idx === 171) {
        return CanonicalMessageSchema.parse({
          id,
          conversationId: convId,
          role: "tool",
          content: heavyToolText,
          toolResult: {
            toolCallId: "call_heavy",
            name: "read_file",
            result: heavyToolText,
            outputTrust: "page",
          },
          createdAt: idx + 1,
          updatedAt: idx + 1,
        });
      }
      if (idx === 90) {
        return CanonicalMessageSchema.parse({
          id,
          conversationId: convId,
          role: "system",
          content: "Compaction summary checkpoint",
          contextSummary: {
            throughMessageId: MessageIdSchema.parse(createId("message")),
            originalMessageCount: 90,
            estimatedTokens: 82_000,
            sourceTokens: 120_000,
            summaryTokens: 1_500,
            mode: "normal",
          },
          createdAt: idx + 1,
          updatedAt: idx + 1,
        });
      }
      if (idx === 120) {
        return CanonicalMessageSchema.parse({
          id,
          conversationId: convId,
          role: "assistant",
          content: "Failed turn",
          status: "error",
          createdAt: idx + 1,
          updatedAt: idx + 1,
        });
      }
      return CanonicalMessageSchema.parse({
        id,
        conversationId: convId,
        role: idx % 2 === 0 ? "user" : "assistant",
        content: `message-body-${idx}`,
        createdAt: idx + 1,
        updatedAt: idx + 1,
      });
    });

    await repo.save(
      ConversationSchema.parse({
        id: convId,
        title: "Ultra-long 180",
        messageIds: messages.map((m) => m.id),
        activeStartSeq: 90,
        createdAt: 1,
        updatedAt: total,
        revision: 7,
      }),
      messages,
    );

    clearTextBlobCache();
    const bulkGetSpy = vi.spyOn(db.messages, "bulkGet");
    const blobGetSpy = vi.spyOn(db.textBlobs, "bulkGet");

    // 1. Tail slice (limit=20) should read ONLY 20 IDs, NOT all 180, and skip tool blob decompression
    const tail = await repo.loadMessageSlice(convId, {
      limit: 20,
      hydrateBlobs: true,
      hydrateToolBlobs: false,
    });
    expect(tail).toBeDefined();
    expect(tail?.totalMessages).toBe(total);
    expect(tail?.startIndex).toBe(160);
    expect(tail?.endIndex).toBe(180);
    expect(tail?.hasMore).toBe(true);
    expect(tail?.hasNewer).toBe(false);
    expect(tail?.items.length).toBe(20);
    expect(bulkGetSpy).toHaveBeenCalledTimes(1);
    expect(((bulkGetSpy.mock.calls[0]?.[0] as unknown[] | undefined) ?? []).length).toBe(20);
    expect(blobGetSpy).not.toHaveBeenCalled();

    // 2. afterIndex incremental catch-up reads only the requested tail window
    bulkGetSpy.mockClear();
    const after = await repo.loadMessageSlice(convId, {
      afterIndex: 175,
      limit: 20,
      hydrateBlobs: true,
      hydrateToolBlobs: false,
    });
    expect(after?.startIndex).toBe(175);
    expect(after?.endIndex).toBe(180);
    expect(after?.items.map((it) => it.index)).toEqual([175, 176, 177, 178, 179]);
    expect(((bulkGetSpy.mock.calls[0]?.[0] as unknown[] | undefined) ?? []).length).toBe(5);

    // 3. aroundIndex jump centers window around target index
    const around = await repo.loadMessageSlice(convId, {
      aroundIndex: 90,
      limit: 20,
      hydrateBlobs: true,
      hydrateToolBlobs: false,
    });
    expect(around?.startIndex).toBe(84);
    expect(around?.endIndex).toBe(104);
    expect(around?.hasMore).toBe(true);
    expect(around?.hasNewer).toBe(true);
    expect(around?.items.some((it) => it.index === 90 && Boolean(it.message.contextSummary))).toBe(
      true,
    );

    // 4. Filter: errors & compactions
    const errorsOnly = await repo.loadMessageSlice(convId, {
      limit: 20,
      filter: "errors",
      hydrateBlobs: false,
    });
    expect(errorsOnly?.items.map((it) => it.index)).toEqual([120]);

    const compactionsOnly = await repo.loadMessageSlice(convId, {
      limit: 20,
      filter: "compactions",
      hydrateBlobs: false,
    });
    expect(compactionsOnly?.items.map((it) => it.index)).toEqual([90]);

    // 5. O(1) getMessageDetail hydrates the target assistant message AND its paired externalized tool result
    const assistantId = messages[170]?.id;
    expect(assistantId).toBeDefined();
    if (!assistantId) return;
    const detail = await repo.getMessageDetail(convId, assistantId);
    expect(detail?.index).toBe(170);
    expect(detail?.message.id).toBe(assistantId);
    expect(detail?.toolResults.length).toBe(1);
    expect(detail?.toolResults[0]?.toolResult?.result).toBe(heavyToolText);
    expect(blobGetSpy).toHaveBeenCalled();
  });

  it("handles conversations.get summary/cursors/filters and conversations.message.get via coordinator RPC", async () => {
    const db = createTestDatabase();
    const repo = new ConversationRepository(db);
    const convId = ConversationIdSchema.parse(createId("conversation"));
    const longAssistantText = `PREFIX_${"A".repeat(4_500)}_SUFFIX`;
    const heavyToolResult = "RESULT_LINE_XYZ\n".repeat(1_200);

    const m0 = CanonicalMessageSchema.parse({
      id: MessageIdSchema.parse(createId("message")),
      conversationId: convId,
      role: "user",
      content: "First question",
      createdAt: 100,
      updatedAt: 100,
    });
    const m1 = CanonicalMessageSchema.parse({
      id: MessageIdSchema.parse(createId("message")),
      conversationId: convId,
      role: "assistant",
      content: longAssistantText,
      reasoning: "R".repeat(1_200),
      toolCalls: [{ id: "tc_1", name: "fetch_logs", arguments: { n: 100 } }],
      createdAt: 200,
      updatedAt: 200,
    });
    const m2 = CanonicalMessageSchema.parse({
      id: MessageIdSchema.parse(createId("message")),
      conversationId: convId,
      role: "tool",
      content: heavyToolResult,
      toolResult: {
        toolCallId: "tc_1",
        name: "fetch_logs",
        result: heavyToolResult,
        outputTrust: "page",
      },
      createdAt: 201,
      updatedAt: 201,
    });
    const m3 = CanonicalMessageSchema.parse({
      id: MessageIdSchema.parse(createId("message")),
      conversationId: convId,
      role: "system",
      content: "Epoch compaction summary",
      contextSummary: {
        throughMessageId: m2.id,
        originalMessageCount: 3,
        estimatedTokens: 45_000,
        sourceTokens: 90_000,
        summaryTokens: 900,
        mode: "normal",
      },
      createdAt: 300,
      updatedAt: 300,
    });

    await repo.save(
      ConversationSchema.parse({
        id: convId,
        title: "RPC Summary Test",
        messageIds: [m0.id, m1.id, m2.id, m3.id],
        activeStartSeq: 3,
        createdAt: 100,
        updatedAt: 300,
        revision: 4,
      }),
      [m0, m1, m2, m3],
    );

    const coordinator = new RemoteControlCoordinator({
      database: db,
      documents: new DocumentRegistry(),
      extensionId: "ext-slice",
      clientIdStorage: { get: async () => ({}), set: async () => undefined },
      loadSettings: async () => SettingsSnapshotSchema.parse({ providers: { profiles: [] } }),
      remoteTasks: new RemoteControlTaskRepository(db),
      runtimeEvents: new RuntimeEventBus(db),
      supervisor: Promise.resolve({
        getRun: async () => undefined,
        transition: async () => ({}) as never,
        subscribeSnapshots: () => () => undefined,
      }),
      loadWorkflow: async () => ({}) as never,
      tabs: {
        create: async () => ({ id: 1 }),
        remove: async () => undefined,
        get: async () => ({ title: "" }),
        queryActive: async () => [],
      },
      createConversationRepository: () => repo,
    });

    const invoke = (
      coordinator as unknown as {
        handleClientRpc(
          method: "conversations.get" | "conversations.message.get",
          params: Record<string, unknown>,
        ): Promise<Record<string, unknown>>;
      }
    ).handleClientRpc.bind(coordinator);

    // 1. Summary mode truncates long text & tool payloads, attaches summaryMeta & contextSummary
    const summaryRes = await invoke("conversations.get", {
      convId,
      mode: "summary",
      limit: 40,
    });
    expect(summaryRes.mode).toBe("summary");
    expect(summaryRes.totalMessages).toBe(4);
    expect(summaryRes.startIndex).toBe(0);
    expect(summaryRes.endIndex).toBe(4);
    expect((summaryRes.conversation as { revision: number; activeStartSeq: number }).revision).toBe(
      4,
    );
    expect(
      (summaryRes.conversation as { revision: number; activeStartSeq: number }).activeStartSeq,
    ).toBe(4);

    const summaryMsgs = summaryRes.messages as Array<Record<string, unknown>>;
    const sumAssistant = summaryMsgs.find((m) => m.id === m1.id);
    expect(sumAssistant?.contentTruncated).toBe(true);
    expect(String(sumAssistant?.content ?? "").length).toBeLessThan(longAssistantText.length);
    expect(
      (sumAssistant?.summaryMeta as { toolCallCount?: number } | undefined)?.toolCallCount,
    ).toBe(1);
    const sumCompaction = summaryMsgs.find((m) => m.id === m3.id);
    expect(
      (sumCompaction?.contextSummary as { originalMessageCount?: number } | undefined)
        ?.originalMessageCount,
    ).toBe(3);

    // 2. conversations.message.get returns full hydrated message + paired toolResults
    const detailRes = await invoke("conversations.message.get", {
      convId,
      messageId: m1.id,
    });
    const detailMsg = detailRes.message as Record<string, unknown>;
    expect(detailMsg.id).toBe(m1.id);
    expect(detailMsg.content).toBe(longAssistantText);
    expect(Boolean(detailMsg.contentTruncated)).toBe(false);
    const toolResults = detailRes.toolResults as Array<{
      toolResult?: { toolCallId?: string; result?: string };
    }>;
    expect(toolResults.length).toBe(1);
    expect(toolResults[0]?.toolResult?.toolCallId).toBe("tc_1");
    expect(String(toolResults[0]?.toolResult?.result ?? "")).toContain("RESULT_LINE_XYZ");
  });

  it("enforces strict <= 512 KiB JSON UTF-8 ceiling on adversarial conversations.message.get payloads (quotes, 2.2M toolResult, huge toolCalls, emoji)", async () => {
    const db = createTestDatabase();
    const repo = new ConversationRepository(db);
    const convId = ConversationIdSchema.parse(createId("conversation"));

    const mQuotes = CanonicalMessageSchema.parse({
      id: MessageIdSchema.parse(createId("message")),
      conversationId: convId,
      role: "assistant",
      content: '"'.repeat(600_000),
      reasoning: "\\".repeat(120_000),
      toolCalls: [
        {
          id: "tc_huge",
          name: "dump_dom",
          arguments: { blob: "😀".repeat(180_000), note: '"'.repeat(80_000) },
        },
      ],
      createdAt: 100,
      updatedAt: 100,
    });
    const mPairedTool = CanonicalMessageSchema.parse({
      id: MessageIdSchema.parse(createId("message")),
      conversationId: convId,
      role: "tool",
      content: '"'.repeat(400_000),
      toolResult: {
        toolCallId: "tc_huge",
        name: "dump_dom",
        result: '"'.repeat(400_000),
        outputTrust: "page",
      },
      createdAt: 101,
      updatedAt: 101,
    });
    const mStandaloneTool = CanonicalMessageSchema.parse({
      id: MessageIdSchema.parse(createId("message")),
      conversationId: convId,
      role: "tool",
      content: "中文内容😀".repeat(120_000),
      toolResult: {
        toolCallId: "tc_solo",
        name: "read_giant",
        result: "X".repeat(2_200_000),
        outputTrust: "page",
      },
      createdAt: 200,
      updatedAt: 200,
    });

    await repo.save(
      ConversationSchema.parse({
        id: convId,
        title: "Adversarial Payload Test",
        messageIds: [mQuotes.id, mPairedTool.id, mStandaloneTool.id],
        createdAt: 100,
        updatedAt: 200,
        revision: 3,
      }),
      [mQuotes, mPairedTool, mStandaloneTool],
    );

    const coordinator = new RemoteControlCoordinator({
      database: db,
      documents: new DocumentRegistry(),
      extensionId: "ext-slice-budget",
      clientIdStorage: { get: async () => ({}), set: async () => undefined },
      loadSettings: async () => SettingsSnapshotSchema.parse({ providers: { profiles: [] } }),
      remoteTasks: new RemoteControlTaskRepository(db),
      runtimeEvents: new RuntimeEventBus(db),
      supervisor: Promise.resolve({
        getRun: async () => undefined,
        transition: async () => ({}) as never,
        subscribeSnapshots: () => () => undefined,
      }),
      loadWorkflow: async () => ({}) as never,
      tabs: {
        create: async () => ({ id: 1 }),
        remove: async () => undefined,
        get: async () => ({ title: "" }),
        queryActive: async () => [],
      },
      createConversationRepository: () => repo,
    });

    const invoke = (
      coordinator as unknown as {
        handleClientRpc(
          method: "conversations.message.get",
          params: Record<string, unknown>,
        ): Promise<Record<string, unknown>>;
      }
    ).handleClientRpc.bind(coordinator);

    const quotesRes = await invoke("conversations.message.get", {
      convId,
      messageId: mQuotes.id,
    });
    const quotesBytes = Buffer.byteLength(JSON.stringify(quotesRes), "utf8");
    expect(quotesBytes).toBeLessThanOrEqual(512 * 1024);
    expect(quotesRes.truncated).toBe(true);

    const soloRes = await invoke("conversations.message.get", {
      convId,
      messageId: mStandaloneTool.id,
    });
    const soloBytes = Buffer.byteLength(JSON.stringify(soloRes), "utf8");
    expect(soloBytes).toBeLessThanOrEqual(512 * 1024);
    expect(soloRes.truncated).toBe(true);
    // Ensure UTF-16 surrogate pairs are never split on truncation boundary
    const soloContent = String((soloRes.message as { content?: string }).content ?? "");
    expect(soloContent.isWellFormed()).toBe(true);

    // P2: Oversized metadata (530k-char toolCallId) still obeys hard <= 512 KiB JSON ceiling!
    const mGiantMeta = CanonicalMessageSchema.parse({
      id: MessageIdSchema.parse(createId("message")),
      conversationId: convId,
      role: "tool",
      content: "ok",
      toolResult: {
        toolCallId: "T".repeat(530_000),
        name: "huge_id_tool",
        result: "small",
        outputTrust: "page",
      },
      createdAt: 300,
      updatedAt: 300,
    });
    await repo.save(
      ConversationSchema.parse({
        id: convId,
        title: "Adversarial Metadata Test",
        messageIds: [mQuotes.id, mPairedTool.id, mStandaloneTool.id, mGiantMeta.id],
        createdAt: 100,
        updatedAt: 300,
        revision: 4,
      }),
      [mQuotes, mPairedTool, mStandaloneTool, mGiantMeta],
    );
    const metaRes = await invoke("conversations.message.get", {
      convId,
      messageId: mGiantMeta.id,
    });
    expect(Buffer.byteLength(JSON.stringify(metaRes), "utf8")).toBeLessThanOrEqual(512 * 1024);
    expect(metaRes.truncated).toBe(true);
  });

  it("P1-D: preserves aroundIndex target inside 192 KiB RPC budget across 40 long 3600-char Chinese messages", async () => {
    const db = createTestDatabase();
    const repo = new ConversationRepository(db);
    const convId = ConversationIdSchema.parse(createId("conversation"));
    const longZh = "中".repeat(3_600);
    const messages = Array.from({ length: 160 }, (_, idx) =>
      CanonicalMessageSchema.parse({
        id: MessageIdSchema.parse(createId("message")),
        conversationId: convId,
        role: idx % 2 === 0 ? "user" : "assistant",
        content: `IDX_${idx}_${longZh}`,
        createdAt: idx + 1,
        updatedAt: idx + 1,
      }),
    );
    await repo.save(
      ConversationSchema.parse({
        id: convId,
        title: "Long Chinese Jump Test",
        messageIds: messages.map((m) => m.id),
        createdAt: 1,
        updatedAt: 160,
        revision: 10,
      }),
      messages,
    );

    const coordinator = new RemoteControlCoordinator({
      database: db,
      documents: new DocumentRegistry(),
      extensionId: "ext-slice-around",
      clientIdStorage: { get: async () => ({}), set: async () => undefined },
      loadSettings: async () => SettingsSnapshotSchema.parse({ providers: { profiles: [] } }),
      remoteTasks: new RemoteControlTaskRepository(db),
      runtimeEvents: new RuntimeEventBus(db),
      supervisor: Promise.resolve({
        getRun: async () => undefined,
        transition: async () => ({}) as never,
        subscribeSnapshots: () => () => undefined,
      }),
      loadWorkflow: async () => ({}) as never,
      tabs: {
        create: async () => ({ id: 1 }),
        remove: async () => undefined,
        get: async () => ({ title: "" }),
        queryActive: async () => [],
      },
      createConversationRepository: () => repo,
    });

    const invoke = (
      coordinator as unknown as {
        handleClientRpc(
          method: "conversations.get",
          params: Record<string, unknown>,
        ): Promise<Record<string, unknown>>;
      }
    ).handleClientRpc.bind(coordinator);

    const res = await invoke("conversations.get", {
      convId,
      mode: "summary",
      aroundIndex: 100,
      limit: 40,
    });
    const returned = res.messages as Array<{ index: number; content: string }>;
    expect(returned.some((m) => m.index === 100)).toBe(true);
    expect(res.hasMore).toBe(true);
    expect(res.hasNewer).toBe(true);
    expect(res.startIndex as number).toBeLessThanOrEqual(100);
    expect(res.endIndex as number).toBeGreaterThan(100);
  });
});
