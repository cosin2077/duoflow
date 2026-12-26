import "fake-indexeddb/auto";

import { type ModelProvider, projectModelContext } from "@duoflow/agent-core";
import {
  AgentRunSchema,
  type CanonicalMessage,
  CanonicalMessageSchema,
  ConversationIdSchema,
  ConversationSchema,
  createId,
  MessageIdSchema,
  ProviderProfileSchema,
  RunIdSchema,
  SessionIdSchema,
  SettingsSnapshotSchema,
  ToolCallIdSchema,
  ToolCallSchema,
} from "@duoflow/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { UserInputService } from "../../features/agent/user-input";
import { AgentWorkflow } from "../../features/agent/workflow";
import { AgentSupervisor } from "../../features/supervisor/supervisor";
import { buildTrajectoryReport } from "../../features/trajectory/analysis";
import { TrajectoryRecorder } from "../../features/trajectory/recorder";
import { buildServerTrajectoryPayload } from "../../features/trajectory/server-upload";
import { DuoFlowDatabase } from "./database";
import {
  ConversationLeaseRepository,
  ConversationRepository,
  ToolCallRepository,
} from "./repositories";
import { inspectStorageFootprint } from "./retention";
import {
  clearTextBlobCache,
  EXTERNAL_TEXT_THRESHOLD_BYTES,
  gcUnreferencedTextBlobs,
  pruneColdTextBlobs,
  type StoredMessageRecord,
  type StoredToolCallRecord,
} from "./text-blobs";

const databases: DuoFlowDatabase[] = [];

function createTestDatabase(): DuoFlowDatabase {
  const db = new DuoFlowDatabase(`duoflow-client-perf-${crypto.randomUUID()}`);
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

describe("client storage pipeline & zero-expansion trajectory export", () => {
  it("externalizes >=16KB text to content-addressed gzip textBlobs, deduplicates across messages & toolCalls, and hydrates transparently", async () => {
    const db = createTestDatabase();
    const conversations = new ConversationRepository(db);
    const toolCalls = new ToolCallRepository(db);
    const conversationId = ConversationIdSchema.parse(createId("conversation"));
    const runId = RunIdSchema.parse(createId("run"));

    await conversations.save(
      ConversationSchema.parse({
        id: conversationId,
        title: "Blob Dedup Test",
        messageIds: [],
        createdAt: 1,
        updatedAt: 1,
        revision: 1,
      }),
      [],
    );

    const heavyPayload = "AUDIT_RECORD_LINE_0123456789_ABCDEFGHIJKLMNOPQRSTUVWXYZ\n".repeat(900);
    expect(heavyPayload.length).toBeGreaterThan(EXTERNAL_TEXT_THRESHOLD_BYTES);

    const toolMessage = CanonicalMessageSchema.parse({
      id: MessageIdSchema.parse(createId("message")),
      conversationId,
      role: "tool",
      content: heavyPayload,
      toolResult: {
        toolCallId: "call_1",
        name: "read_doc",
        result: heavyPayload,
        outputTrust: "page",
      },
      createdAt: 10,
      updatedAt: 10,
    });
    await conversations.upsertMessage(conversationId, toolMessage, { updatedAt: 10 });

    const toolCall = ToolCallSchema.parse({
      id: ToolCallIdSchema.parse(createId("tool")),
      runId,
      name: "read_doc",
      arguments: { id: "doc-1" },
      idempotencyKey: "call_1",
      status: "committed",
      capability: {
        scope: "page",
        effect: "read",
        risk: "low",
        executor: "content",
        replay: "safe",
        permissions: [],
      },
      definitionDigest: "a".repeat(64),
      observation: heavyPayload,
      createdAt: 10,
      updatedAt: 10,
    });
    await toolCalls.save(toolCall);

    // Raw rows stay tiny (preview only), and all 3 identical 50KB strings share 1 gzip blob.
    const rawMsg = (await db.messages.get(toolMessage.id)) as StoredMessageRecord;
    const rawTc = (await db.toolCalls.get(toolCall.id)) as StoredToolCallRecord;
    expect(rawMsg.content.length).toBeLessThan(300);
    expect(rawMsg._contentBlob?.sha256).toBeTruthy();
    expect(rawMsg._toolResultBlob?.sha256).toBe(rawMsg._contentBlob?.sha256);
    expect(rawTc._observationBlob?.sha256).toBe(rawMsg._contentBlob?.sha256);
    expect(await db.textBlobs.count()).toBe(1);

    // Cold read (after clearing LRU cache) hydrates exact original text from IndexedDB gzip Blob.
    clearTextBlobCache();
    const aggregate = await conversations.get(conversationId);
    expect(aggregate?.messages[0]?.content).toBe(heavyPayload);
    expect(aggregate?.messages[0]?.toolResult?.result).toBe(heavyPayload);
    const loadedToolCall = await toolCalls.get(toolCall.id);
    expect(loadedToolCall?.observation).toBe(heavyPayload);

    // Fast UI preview mode skips blob decompression.
    clearTextBlobCache();
    const previewOnly = await conversations.get(conversationId, { hydrateBlobs: false });
    expect(previewOnly?.messages[0]?.content.length).toBeLessThan(400);
    expect(previewOnly?.messages[0]?.content).toContain("完整内容");
  });

  it("supports 1,000+ message incremental appends, active-window index reads, cursor pagination, and cold-blob slimming", async () => {
    const db = createTestDatabase();
    const conversations = new ConversationRepository(db);
    const conversationId = ConversationIdSchema.parse(createId("conversation"));

    await conversations.save(
      ConversationSchema.parse({
        id: conversationId,
        title: "1000-Message Scale Test",
        messageIds: [],
        createdAt: 1,
        updatedAt: 1,
        revision: 1,
      }),
      [],
    );

    const totalMessages = 1_000;
    const coldHeavyText = "COLD_HISTORICAL_TOOL_OBSERVATION_BLOCK_DATA_9876543210\n".repeat(400);
    const hotHeavyText = "HOT_ACTIVE_WINDOW_TOOL_OBSERVATION_BLOCK_DATA_1234567890\n".repeat(400);

    // Seed 950 older messages (with a heavy cold blob at #10) via save() to simulate long history,
    // then append a compaction summary at #951 and 49 hot messages via upsertMessage().
    const seedMessages: CanonicalMessage[] = [];
    for (let i = 1; i <= 950; i += 1) {
      seedMessages.push(
        CanonicalMessageSchema.parse({
          id: MessageIdSchema.parse(createId("message")),
          conversationId,
          role: i % 2 === 1 ? "user" : "assistant",
          content: i === 10 ? coldHeavyText : `Historical message #${i}`,
          createdAt: i * 10,
          updatedAt: i * 10,
        }),
      );
    }
    await conversations.save(
      ConversationSchema.parse({
        id: conversationId,
        title: "1000-Message Scale Test",
        messageIds: seedMessages.map((m) => m.id),
        createdAt: 1,
        updatedAt: 9500,
        revision: 2,
      }),
      seedMessages,
    );

    const summaryMsg = CanonicalMessageSchema.parse({
      id: MessageIdSchema.parse(createId("message")),
      conversationId,
      role: "system",
      content: "1. 用户的最终目标与偏好：保留历史摘要。",
      contextSummary: {
        mode: "normal",
        throughMessageId: seedMessages[seedMessages.length - 1]!.id,
        originalMessageCount: 950,
        estimatedTokens: 120_000,
      },
      createdAt: 9510,
      updatedAt: 9510,
    });
    const afterSummary = await conversations.upsertMessage(conversationId, summaryMsg, {
      updatedAt: 9510,
    });
    expect(afterSummary.activeStartSeq).toBe(951);

    for (let i = 952; i <= totalMessages; i += 1) {
      const msg = CanonicalMessageSchema.parse({
        id: MessageIdSchema.parse(createId("message")),
        conversationId,
        role: i % 2 === 0 ? "user" : "assistant",
        content: i === 980 ? hotHeavyText : `Active window message #${i}`,
        createdAt: i * 10,
        updatedAt: i * 10,
      });
      await conversations.upsertMessage(conversationId, msg, { updatedAt: i * 10 });
    }

    // Metadata patch without reading messages.
    const patched = await conversations.patchConversation(conversationId, (conv) => ({
      ...conv,
      stats: { turns: 500, totalTokens: 5_000_000 },
      updatedAt: 10_010,
    }));
    expect(patched?.stats?.turns).toBe(500);

    // Active-window read includes throughMessageId (seq 950) + summary (seq 951) + hot messages (952..1000)
    // so `projectModelContext` produces bit-for-bit identical model context without reading cold history.
    const activeWindow = await conversations.loadActiveWindow(conversationId);
    expect(activeWindow?.windowed).toBe(true);
    expect(activeWindow?.activeStartSeq).toBe(950);
    expect(activeWindow?.totalMessageCount).toBe(1_000);
    expect(activeWindow?.messages).toHaveLength(51);
    expect(activeWindow?.messages[0]?.id).toBe(seedMessages[seedMessages.length - 1]!.id);
    expect(activeWindow?.messages[1]?.id).toBe(summaryMsg.id);
    const fullTranscript = await conversations.get(conversationId);
    expect(
      projectModelContext(activeWindow!.messages, {
        contextWindow: 128_000,
        completeHistory: true,
      }),
    ).toEqual(
      projectModelContext(fullTranscript!.messages, {
        contextWindow: 128_000,
        completeHistory: true,
      }),
    );

    // Reverse cursor pagination walks cleanly backwards through history.
    const page1 = await conversations.loadMessagePage(conversationId, {
      limit: 30,
      hydrateBlobs: false,
    });
    expect(page1.messages).toHaveLength(30);
    expect(page1.hasMore).toBe(true);
    expect(page1.oldestSeq).toBe(971);
    expect(page1.newestSeq).toBe(1_000);

    const page2 = await conversations.loadMessagePage(conversationId, {
      beforeSeq: page1.oldestSeq!,
      limit: 30,
      hydrateBlobs: false,
    });
    expect(page2.messages).toHaveLength(30);
    expect(page2.newestSeq).toBe(970);
    expect(page2.oldestSeq).toBe(941);

    // Footprint inspection + cold-blob slimming reclaims ONLY the cold blob before activeStartSeq,
    // preserving the hot blob and compaction summary intact.
    const footprintBefore = await inspectStorageFootprint(db);
    expect(footprintBefore.messagesCount).toBe(1_000);
    expect(footprintBefore.textBlobsCount).toBe(2);

    const pruned = await pruneColdTextBlobs(db, { keepRecentMessages: 40 });
    expect(pruned.prunedBlobRefs).toBe(1);
    expect(pruned.removedBlobs).toBe(1);
    expect(await db.textBlobs.count()).toBe(1);

    clearTextBlobCache();
    const hotAfterPrune = await conversations.loadActiveWindow(conversationId);
    const hotMsg = hotAfterPrune?.messages.find((m) => m.createdAt === 980 * 10);
    expect(hotMsg?.content).toBe(hotHeavyText);

    const coldMsg = (await conversations.get(conversationId))?.messages[9];
    expect(coldMsg?.content).toContain("原始长文本已瘦身清理");

    // Manual GC is idempotent when remaining blob is still referenced.
    const gcAgain = await gcUnreferencedTextBlobs(db);
    expect(gcAgain.removedBlobs).toBe(0);
  });

  it("exports complete zero-expansion trajectory snapshots (latest-only) with full memoized contextStats", async () => {
    const db = createTestDatabase();
    const profile = ProviderProfileSchema.parse({
      id: "perf-prof",
      name: "Perf",
      kind: "openai-compatible",
      baseUrl: "https://mock.local/v1",
      model: "mock-model",
      apiKey: "secret-key",
    });
    const settings = SettingsSnapshotSchema.parse({
      providers: { activeProfileId: profile.id, profiles: [profile] },
      agent: {
        trajectoryEnabled: true,
        trajectoryScope: "global",
        trajectoryMaxMiB: 128,
        llmRequestRecordingEnabled: true,
      },
    });
    const recorder = new TrajectoryRecorder(db, settings);
    const conversationId = ConversationIdSchema.parse(createId("conversation"));
    const runId = RunIdSchema.parse(createId("run"));

    recorder.startRun({
      run: AgentRunSchema.parse({
        id: runId,
        sessionId: SessionIdSchema.parse(createId("session")),
        conversationId,
        mode: "autonomous",
        status: "running",
        providerProfileId: profile.id,
        providerModel: profile.model,
        revision: 1,
        eventSequence: 0,
        createdAt: 1,
        updatedAt: 1,
        target: { tabId: 1, frameId: 0, url: "https://example.com/app", documentId: "doc_1" },
      }),
      messages: [],
      partialStart: false,
    });

    const historyMessages: Array<{ role: string; content: string }> = [
      { role: "system", content: "You are a helpful browser assistant." },
    ];
    const largeChunk = "OBSERVATION_METRIC_ROW_DATA_0123456789_PAYLOAD_LINE\n".repeat(400);
    for (let step = 1; step <= 12; step += 1) {
      historyMessages.push({ role: "user", content: `Step ${step} query` });
      historyMessages.push({ role: "tool", content: `[Step ${step}]\n${largeChunk}` });
      recorder.record(runId, "model.http_request", {
        requestId: `req_${step}`,
        model: profile.model,
        url: "https://mock.local/v1/chat/completions",
        method: "POST",
        body: {
          model: profile.model,
          messages: historyMessages.map((msg) => ({ ...msg })),
          tools: [{ type: "function", function: { name: "read_doc", parameters: {} } }],
        },
      });
      recorder.record(runId, "model.response", {
        requestId: `req_${step}`,
        model: profile.model,
        text: `Done step ${step}`,
        usage: { inputTokens: step * 1000, outputTokens: 50, cacheReadTokens: (step - 1) * 900 },
        finishReason: "stop",
        truncated: false,
      });
    }
    recorder.endRun(runId, { status: "completed", reason: "completed" });
    await recorder.flush();

    const traces = await db.trajectoryTraces.toArray();
    expect(traces).toHaveLength(1);

    const snapshot = await recorder.snapshot(traces[0]!.id, {
      expandRequestBodies: "latest-only",
    });
    expect(snapshot.manifest.integrity).toEqual({
      complete: true,
      failureReasons: [],
      truncated: false,
    });

    // Earlier HTTP requests remain compact input_refs_v1; ONLY the last one was expanded to string.
    const httpEvents = snapshot.events.filter((e) => e.type === "model.http_request");
    expect(httpEvents).toHaveLength(12);
    const firstBody = (httpEvents[0]?.data as { body?: unknown })?.body;
    const lastBody = (httpEvents[11]?.data as { body?: unknown })?.body;
    expect(typeof firstBody).toBe("object");
    expect(typeof lastBody).toBe("string");

    // Memoized report still extracts exact contextStats for ALL 12 calls + latestRequestPayload!
    const report = buildTrajectoryReport(snapshot);
    expect(report.runs).toHaveLength(1);
    expect(report.runs[0]?.calls).toHaveLength(12);
    expect(report.runs[0]?.calls[0]?.contextStats?.messageCount).toBe(3);
    expect(report.runs[0]?.calls[11]?.contextStats?.messageCount).toBe(25);
    expect(report.latestRequestPayload?.requestId).toBe("req_12");

    // Server payload builds cleanly with priority preservation.
    const serverPayload = buildServerTrajectoryPayload({
      snapshot,
      event: {
        runId,
        traceId: traces[0]!.traceId,
        traceRecordId: traces[0]!.id,
        conversationId,
        origin: "https://example.com",
        status: "completed",
      },
      settings,
    });
    expect(serverPayload?.latestRequestPayload?.requestId).toBe("req_12");

    // Exact parity between latest-only memoized analysis and full expansion (including totalRequestChars).
    const fullSnapshot = await recorder.snapshot(traces[0]!.id, { expandRequestBodies: "all" });
    const fullReport = buildTrajectoryReport(fullSnapshot);
    expect(report.runs[0]?.calls.map((c) => c.contextStats)).toEqual(
      fullReport.runs[0]?.calls.map((c) => c.contextStats),
    );
  });

  it("prevents data loss under concurrent GC, detects 1-char tail edits & metadata diffs, preserves mixed/reordered pages, and blocks cross-conversation overwrites", async () => {
    const db = createTestDatabase();
    const conversations = new ConversationRepository(db);
    const toolCalls = new ToolCallRepository(db);
    const convA = ConversationIdSchema.parse(createId("conversation"));
    const convB = ConversationIdSchema.parse(createId("conversation"));

    // 1. Atomic blob+ref persistence: concurrent GC must NEVER delete in-flight blobs.
    await conversations.save(
      ConversationSchema.parse({
        id: convA,
        title: "Atomic GC",
        messageIds: [],
        createdAt: 1,
        updatedAt: 1,
        revision: 1,
      }),
      [],
    );
    const heavyA = `${"A".repeat(20_000)}X`;
    const heavyMsg = CanonicalMessageSchema.parse({
      id: MessageIdSchema.parse(createId("message")),
      conversationId: convA,
      role: "assistant",
      content: heavyA,
      createdAt: 10,
      updatedAt: 10,
    });
    const runId = RunIdSchema.parse(createId("run"));
    const heavyTc = ToolCallSchema.parse({
      id: ToolCallIdSchema.parse(createId("tool")),
      runId,
      name: "read_page",
      arguments: {},
      idempotencyKey: "k1",
      status: "committed",
      capability: {
        scope: "page",
        effect: "read",
        risk: "low",
        executor: "content",
        replay: "safe",
        permissions: [],
      },
      definitionDigest: "b".repeat(64),
      observation: `${"B".repeat(20_000)}Z`,
      createdAt: 10,
      updatedAt: 10,
    });
    await Promise.all([
      conversations.upsertMessage(convA, heavyMsg, { updatedAt: 10 }),
      toolCalls.save(heavyTc),
      gcUnreferencedTextBlobs(db),
      gcUnreferencedTextBlobs(db),
    ]);
    clearTextBlobCache();
    expect((await conversations.get(convA))?.messages[0]?.content).toBe(heavyA);
    expect((await toolCalls.get(heavyTc.id))?.observation).toBe(heavyTc.observation);

    // 2. Exact diffing: editing char #20001 X -> Y with UNCHANGED updatedAt MUST persist.
    const editedHeavyA = `${"A".repeat(20_000)}Y`;
    const curA = (await conversations.get(convA))!;
    await conversations.save(
      ConversationSchema.parse({ ...curA.conversation, revision: curA.conversation.revision + 1 }),
      [{ ...heavyMsg, content: editedHeavyA }],
    );
    clearTextBlobCache();
    expect((await conversations.get(convA))?.messages[0]?.content.at(-1)).toBe("Y");

    // 3. Metadata-only edit with UNCHANGED updatedAt MUST persist.
    const curA2 = (await conversations.get(convA))!;
    await conversations.save(
      ConversationSchema.parse({
        ...curA2.conversation,
        revision: curA2.conversation.revision + 1,
      }),
      [
        {
          ...curA2.messages[0]!,
          runOutcome: "success",
        },
      ],
    );
    expect((await conversations.get(convA))?.messages[0]?.runOutcome).toBe("success");

    // 4. Uncompacted conversation MUST NOT be pruned by pruneColdTextBlobs.
    const prunedUncompacted = await pruneColdTextBlobs(db, { keepRecentMessages: 0 });
    expect(prunedUncompacted.prunedBlobRefs).toBe(0);
    clearTextBlobCache();
    expect((await conversations.get(convA))?.messages[0]?.content.length).toBe(20_001);

    // 5. Cross-conversation ID overwrite MUST be rejected on upsertMessage and save.
    await conversations.save(
      ConversationSchema.parse({
        id: convB,
        title: "Conv B",
        messageIds: [],
        createdAt: 1,
        updatedAt: 1,
        revision: 1,
      }),
      [],
    );
    await expect(
      conversations.upsertMessage(convB, { ...heavyMsg, conversationId: convB, content: "hijack" }),
    ).rejects.toThrow("another conversation");
    await expect(
      conversations.save(
        ConversationSchema.parse({
          id: convB,
          title: "Conv B",
          messageIds: [heavyMsg.id],
          createdAt: 1,
          updatedAt: 2,
          revision: 2,
        }),
        [{ ...heavyMsg, conversationId: convB, content: "hijack" }],
      ),
    ).rejects.toThrow("another conversation");
    expect((await conversations.get(convA))?.messages[0]?.content.at(-1)).toBe("Y");

    // 6. Mixed seq (legacy without seq) + reordered save([b, a, c]) preserve canonical order.
    const mA = CanonicalMessageSchema.parse({
      id: MessageIdSchema.parse(createId("message")),
      conversationId: convB,
      role: "user",
      content: "a",
      createdAt: 1,
      updatedAt: 1,
    });
    const mB = CanonicalMessageSchema.parse({
      id: MessageIdSchema.parse(createId("message")),
      conversationId: convB,
      role: "assistant",
      content: "b",
      createdAt: 2,
      updatedAt: 2,
    });
    const mC = CanonicalMessageSchema.parse({
      id: MessageIdSchema.parse(createId("message")),
      conversationId: convB,
      role: "user",
      content: "c",
      createdAt: 3,
      updatedAt: 3,
    });
    await db.messages.put(mA); // legacy bare row without seq
    await db.conversations.put(
      ConversationSchema.parse({
        id: convB,
        title: "Mixed",
        messageIds: [mA.id],
        createdAt: 1,
        updatedAt: 1,
        revision: 1,
      }),
    );
    await conversations.upsertMessage(convB, mB, { updatedAt: 2 });
    await conversations.upsertMessage(convB, mC, { updatedAt: 3 });
    const mixedPage = await conversations.loadMessagePage(convB, { limit: 10 });
    expect(mixedPage.messages.map((m) => m.content)).toEqual(["a", "b", "c"]);
    expect(mixedPage.hasMore).toBe(false);

    const beforeReorder = (await conversations.get(convB))!;
    await conversations.save(
      ConversationSchema.parse({
        ...beforeReorder.conversation,
        messageIds: [mB.id, mA.id, mC.id],
        revision: beforeReorder.conversation.revision + 1,
      }),
      [mB, mA, mC],
    );
    const reorderedPage = await conversations.loadMessagePage(convB, { limit: 10 });
    expect(reorderedPage.messages.map((m) => m.content)).toEqual(["b", "a", "c"]);
  });

  it("preserves single-source-of-truth revision CAS for upsertStreamingMessage, handles UserInputService on v2 messages, and protects anchor/system/tail on pruneColdTextBlobs", async () => {
    const db = createTestDatabase();
    const conversations = new ConversationRepository(db);
    const convId = ConversationIdSchema.parse(createId("conversation"));

    // 1. Streaming CAS + direct writer consistency (covers rev.mts & stale.mts).
    const streamMsg = CanonicalMessageSchema.parse({
      id: MessageIdSchema.parse(createId("message")),
      conversationId: convId,
      role: "assistant",
      status: "streaming",
      content: "start",
      createdAt: 1,
      updatedAt: 2,
    });
    await conversations.save(
      ConversationSchema.parse({
        id: convId,
        title: "initial",
        messageIds: [streamMsg.id],
        createdAt: 1,
        updatedAt: 2,
        revision: 1,
      }),
      [streamMsg],
    );
    const staleSnap = (await conversations.get(convId))!;
    await conversations.upsertStreamingMessage(
      convId,
      { ...streamMsg, content: "new", updatedAt: 10 },
      10,
    );
    await expect(
      conversations.save(
        ConversationSchema.parse({ ...staleSnap.conversation, title: "rename", revision: 2 }),
        staleSnap.messages,
        { expectedRevision: 1 },
      ),
    ).rejects.toThrow("revision conflict");
    const rawHeader = (await db.conversations.get(convId))!;
    expect(rawHeader.revision).toBe(2);
    await db.conversations.put({
      ...rawHeader,
      title: "changed",
      revision: rawHeader.revision + 1,
    });
    const afterDirect = await conversations.upsertStreamingMessage(
      convId,
      { ...streamMsg, content: "next", updatedAt: 15 },
      15,
    );
    expect(afterDirect.title).toBe("changed");
    expect(afterDirect.revision).toBe(4);

    // 2. UserInputService.create + mutate on v2 messages with seq/_v.
    const uiConvId = ConversationIdSchema.parse(createId("conversation"));
    const uiRunId = RunIdSchema.parse(createId("run"));
    const userMsg = CanonicalMessageSchema.parse({
      id: MessageIdSchema.parse(createId("message")),
      conversationId: uiConvId,
      role: "user",
      content: "fill form",
      createdAt: 1,
      updatedAt: 1,
    });
    await conversations.save(
      ConversationSchema.parse({
        id: uiConvId,
        title: "UI",
        messageIds: [userMsg.id],
        createdAt: 1,
        updatedAt: 1,
        revision: 1,
      }),
      [userMsg],
    );
    await db.runs.put(
      AgentRunSchema.parse({
        id: uiRunId,
        sessionId: SessionIdSchema.parse(createId("session")),
        conversationId: uiConvId,
        mode: "autonomous",
        status: "running",
        source: "user",
        contextScope: "unbound",
        revision: 1,
        eventSequence: 0,
        createdAt: 1,
        updatedAt: 1,
      }),
    );
    const leases = new ConversationLeaseRepository(db, () => 100);
    const acquiredLease = await leases.acquire(uiConvId, "owner-1", "running", 60_000);
    expect(acquiredLease.acquired).toBe(true);
    const authority = acquiredLease.acquired
      ? { owner: acquiredLease.lease.owner, token: acquiredLease.lease.token }
      : undefined;
    expect(authority).toBeTruthy();
    const uiService = new UserInputService(db, () => 100);
    const call = ToolCallSchema.parse({
      id: ToolCallIdSchema.parse(createId("tool")),
      runId: uiRunId,
      name: "ask_user",
      arguments: {
        title: "Confirm",
        fields: [{ id: "name", label: "Name", type: "text", required: true }],
      },
      idempotencyKey: "ui-1",
      status: "dispatched",
      capability: {
        scope: "local",
        effect: "read",
        risk: "low",
        executor: "background",
        replay: "safe",
        permissions: [],
      },
      definitionDigest: "c".repeat(64),
      createdAt: 100,
      updatedAt: 100,
    });
    await uiService.create(call, {
      surface: "agent",
      source: "user",
      conversationId: uiConvId,
      taskCycleId: userMsg.id,
      verifyWriteLease: () => leases.verify(uiConvId, authority!),
    } as never);
    await db.runs.update(uiRunId, { status: "completed" });
    const uiConv = (await conversations.get(uiConvId))!;
    const uiMsg = uiConv.messages.find((m) => m.userInput !== undefined)!;
    const rawUiRow = (await db.messages.get(uiMsg.id)) as StoredMessageRecord;
    expect(rawUiRow.seq).toBe(2);
    expect(rawUiRow._v).toBe(2);
    const mutated = await uiService.mutate(
      uiMsg.id,
      0,
      { type: "submit", values: { name: "Alice" }, provided: [] },
      undefined,
      authority!,
    );
    expect(mutated.userInput?.status).toBe("submitted");
    expect(mutated.userInput?.values.name).toBe("Alice");

    // 3. pruneColdTextBlobs & loadActiveWindow protect system, anchorUserId, and post-through tail.
    const sumConvId = ConversationIdSchema.parse(createId("conversation"));
    const heavyAnchor = "U".repeat(20_000);
    const heavyCold = "O".repeat(20_000);
    const heavyTail = "T".repeat(20_000);
    const mSys = CanonicalMessageSchema.parse({
      id: MessageIdSchema.parse(createId("message")),
      conversationId: sumConvId,
      role: "system",
      content: "persisted system instruction",
      createdAt: 1,
      updatedAt: 1,
    });
    const mAnchor = CanonicalMessageSchema.parse({
      id: MessageIdSchema.parse(createId("message")),
      conversationId: sumConvId,
      role: "user",
      content: heavyAnchor,
      createdAt: 2,
      updatedAt: 2,
    });
    const mCold = CanonicalMessageSchema.parse({
      id: MessageIdSchema.parse(createId("message")),
      conversationId: sumConvId,
      role: "assistant",
      content: heavyCold,
      createdAt: 3,
      updatedAt: 3,
    });
    const mTail = CanonicalMessageSchema.parse({
      id: MessageIdSchema.parse(createId("message")),
      conversationId: sumConvId,
      role: "assistant",
      content: heavyTail,
      createdAt: 4,
      updatedAt: 4,
    });
    const mSummary = CanonicalMessageSchema.parse({
      id: MessageIdSchema.parse(createId("message")),
      conversationId: sumConvId,
      role: "system",
      content: "Summary",
      contextSummary: {
        mode: "normal",
        throughMessageId: mCold.id,
        anchorUserId: mAnchor.id,
        originalMessageCount: 2,
        estimatedTokens: 1000,
      },
      createdAt: 5,
      updatedAt: 5,
    });
    await conversations.save(
      ConversationSchema.parse({
        id: sumConvId,
        title: "Summary safety",
        messageIds: [mSys.id, mAnchor.id, mCold.id, mTail.id, mSummary.id],
        createdAt: 1,
        updatedAt: 5,
        revision: 1,
      }),
      [mSys, mAnchor, mCold, mTail, mSummary],
    );
    await pruneColdTextBlobs(db, { keepRecentMessages: 0 });
    clearTextBlobCache();
    const afterPrune = (await conversations.loadActiveWindow(sumConvId))!;
    expect(afterPrune.messages.find((m) => m.id === mAnchor.id)?.content).toBe(heavyAnchor);
    expect(afterPrune.messages.find((m) => m.id === mTail.id)?.content).toBe(heavyTail);
    expect(afterPrune.messages.find((m) => m.id === mSys.id)?.content).toBe(
      "persisted system instruction",
    );
  });

  it("recovers trajectory payloads after remove(), cross-instance delete, and transaction rollback, and keeps exact analysis parity across protocols", async () => {
    const db = createTestDatabase();
    const profile = ProviderProfileSchema.parse({
      id: "traj-prof",
      name: "Traj",
      kind: "openai-compatible",
      baseUrl: "https://mock.local/v1",
      model: "mock-model",
      apiKey: "secret-key",
    });
    const settings = SettingsSnapshotSchema.parse({
      providers: { activeProfileId: profile.id, profiles: [profile] },
      agent: {
        trajectoryEnabled: true,
        trajectoryScope: "global",
        trajectoryMaxMiB: 128,
        llmRequestRecordingEnabled: true,
      },
    });
    const recorder = new TrajectoryRecorder(db, settings);
    const convId = ConversationIdSchema.parse(createId("conversation"));
    const sharedLargeText = "SHARED_PAYLOAD_DATA_BLOCK_0123456789\n".repeat(120);

    const startAndRecord = async (runId: ReturnType<typeof RunIdSchema.parse>) => {
      recorder.startRun({
        run: AgentRunSchema.parse({
          id: runId,
          sessionId: SessionIdSchema.parse(createId("session")),
          conversationId: convId,
          mode: "autonomous",
          status: "running",
          providerProfileId: profile.id,
          providerModel: profile.model,
          revision: 1,
          eventSequence: 0,
          createdAt: 1,
          updatedAt: 1,
          target: { tabId: 1, frameId: 0, url: "https://example.com/app", documentId: "doc_1" },
        }),
        messages: [],
        partialStart: false,
      });
      recorder.record(runId, "model.http_request", {
        requestId: `req_${runId}`,
        model: profile.model,
        url: "https://mock.local/v1/chat/completions",
        method: "POST",
        body: {
          model: profile.model,
          messages: [{ role: "user", content: sharedLargeText }],
          tools: [{ type: "function", function: { name: "ping", parameters: {} } }],
        },
      });
      recorder.endRun(runId, { status: "completed", reason: "completed" });
      await recorder.flush();
    };

    // 1. Record -> remove() -> reuse SAME conversationId with identical payload: must NOT skip missing payload!
    const run1 = RunIdSchema.parse(createId("run"));
    await startAndRecord(run1);
    const trace1 = (await db.trajectoryTraces.toArray())[0]!;
    await db.trajectoryTraces.update(trace1.id, { activeRuns: [] });
    expect(await recorder.remove(trace1.id)).toBe(true);

    const run2 = RunIdSchema.parse(createId("run"));
    await startAndRecord(run2);
    const trace2 = (await db.trajectoryTraces.toArray())[0]!;
    const snapAfterRemove = await recorder.snapshot(trace2.id, { expandRequestBodies: "all" });
    expect(snapAfterRemove.manifest.integrity.complete).toBe(true);

    // 2. Cross-instance external deletion of trajectoryPayloads -> next event must re-insert missing payload!
    await db.trajectoryPayloads.where("traceRecordId").equals(trace2.id).delete();
    const run3 = RunIdSchema.parse(createId("run"));
    await startAndRecord(run3);
    const snapAfterCrossDelete = await recorder.snapshot(trace2.id, { expandRequestBodies: "all" });
    expect(snapAfterCrossDelete.manifest.integrity.complete).toBe(true);

    // 2b. Transaction rollback after bulkPut(payloads): retry / subsequent event must NOT skip rolled-back payload!
    const rollbackConvId = ConversationIdSchema.parse(createId("conversation"));
    const rollbackRun = RunIdSchema.parse(createId("run"));
    recorder.startRun({
      run: AgentRunSchema.parse({
        id: rollbackRun,
        sessionId: SessionIdSchema.parse(createId("session")),
        conversationId: rollbackConvId,
        mode: "autonomous",
        status: "running",
        providerProfileId: profile.id,
        providerModel: profile.model,
        revision: 1,
        eventSequence: 0,
        createdAt: 1,
        updatedAt: 1,
        target: { tabId: 1, frameId: 0, url: "https://example.com/rollback", documentId: "doc_rb" },
      }),
      messages: [],
      partialStart: false,
    });
    const origEventsPut = db.trajectoryEvents.put.bind(db.trajectoryEvents);
    let failOnce = true;
    db.trajectoryEvents.put = ((...args: Parameters<typeof origEventsPut>) => {
      if (failOnce) {
        failOnce = false;
        const err = new Error("Simulated post-payload tx failure");
        err.name = "AbortError";
        throw err;
      }
      return origEventsPut(...args);
    }) as typeof db.trajectoryEvents.put;
    try {
      recorder.record(rollbackRun, "model.http_request", {
        requestId: "req_rollback_1",
        model: profile.model,
        url: "https://mock.local/v1/chat/completions",
        method: "POST",
        body: {
          model: profile.model,
          messages: [{ role: "user", content: sharedLargeText }],
        },
      });
      recorder.endRun(rollbackRun, { status: "completed", reason: "completed" });
      await recorder.flush();
    } finally {
      db.trajectoryEvents.put = origEventsPut;
    }
    const rollbackTrace = (await db.trajectoryTraces.toArray()).find(
      (t) => t.conversationId === rollbackConvId,
    )!;
    const snapAfterRollback = await recorder.snapshot(rollbackTrace.id, {
      expandRequestBodies: "all",
    });
    expect(snapAfterRollback.manifest.integrity.complete).toBe(true);

    // 3. Multi-protocol exact contextStats parity (OpenAI Responses `input` + Gemini `contents` + Anthropic `system`/`tools`).
    const multiConvId = ConversationIdSchema.parse(createId("conversation"));
    const multiRun = RunIdSchema.parse(createId("run"));
    recorder.startRun({
      run: AgentRunSchema.parse({
        id: multiRun,
        sessionId: SessionIdSchema.parse(createId("session")),
        conversationId: multiConvId,
        mode: "autonomous",
        status: "running",
        providerProfileId: profile.id,
        providerModel: profile.model,
        revision: 1,
        eventSequence: 0,
        createdAt: 1,
        updatedAt: 1,
        target: { tabId: 1, frameId: 0, url: "https://example.com/multi", documentId: "doc_2" },
      }),
      messages: [],
      partialStart: false,
    });
    recorder.record(multiRun, "model.http_request", {
      requestId: "req_responses",
      model: "gpt-5",
      url: "https://mock.local/v1/responses",
      method: "POST",
      body: {
        model: "gpt-5",
        instructions: "Be concise.",
        input: [
          { role: "user", content: "Hello" },
          { type: "function_call", name: "lookup", arguments: "{}" },
          { type: "function_call_output", output: "result" },
        ],
        tools: [{ type: "function", name: "lookup", parameters: {} }],
      },
    });
    recorder.record(multiRun, "model.http_request", {
      requestId: "req_anthropic",
      model: "claude-sonnet",
      url: "https://mock.local/v1/messages",
      method: "POST",
      body: {
        model: "claude-sonnet",
        system: [{ type: "text", text: "System rules" }],
        messages: [
          { role: "user", content: "Hi" },
          { role: "user", content: [{ type: "tool_result", content: "ok" }] },
        ],
        tools: [{ name: "search", input_schema: { type: "object" } }],
      },
    });
    recorder.record(multiRun, "model.http_request", {
      requestId: "req_gemini",
      model: "gemini-2.5",
      url: "https://mock.local/v1beta/models/gemini:streamGenerateContent",
      method: "POST",
      body: {
        systemInstruction: { parts: [{ text: "Gemini system" }] },
        contents: [
          { role: "user", parts: [{ text: "Query" }] },
          {
            role: "user",
            parts: [{ functionResponse: { name: "fetch", response: { ok: true } } }],
          },
        ],
        tools: [{ functionDeclarations: [{ name: "fetch", parameters: {} }] }],
      },
    });
    recorder.endRun(multiRun, { status: "completed", reason: "completed" });
    await recorder.flush();

    const multiTrace = (await db.trajectoryTraces.toArray()).find(
      (t) => t.conversationId === multiConvId,
    )!;
    const latestOnlyMulti = await recorder.snapshot(multiTrace.id, {
      expandRequestBodies: "latest-only",
    });
    const allMulti = await recorder.snapshot(multiTrace.id, { expandRequestBodies: "all" });
    const latestReport = buildTrajectoryReport(latestOnlyMulti);
    const allReport = buildTrajectoryReport(allMulti);
    expect(latestReport.runs[0]?.calls.map((c) => c.contextStats)).toEqual(
      allReport.runs[0]?.calls.map((c) => c.contextStats),
    );
  });

  it("throttles long-conversation streaming writes together with notifyTranscriptUpdated while always persisting initial, post-window, and terminal assistant states", async () => {
    const db = createTestDatabase();
    const conversations = new ConversationRepository(db);
    let clockMs = 10_000;
    const nowSpy = vi.spyOn(Date, "now").mockImplementation(() => clockMs);
    const supervisor = await AgentSupervisor.open(db);
    const notifySpy = vi.spyOn(supervisor, "notifyTranscriptUpdated");

    try {
      const profile = ProviderProfileSchema.parse({
        id: "throttle-prof",
        name: "Throttle",
        kind: "openai-compatible",
        baseUrl: "https://mock.local/v1",
        model: "mock-model",
        apiKey: "secret-key",
      });
      const convId = ConversationIdSchema.parse(createId("conversation"));
      const seedRunId = RunIdSchema.parse(createId("run"));

      // Seed 600 messages (599 history + 1 compaction summary -> throttleMs = 300ms).
      const seedMessages: CanonicalMessage[] = [];
      for (let i = 1; i <= 599; i += 1) {
        seedMessages.push(
          CanonicalMessageSchema.parse({
            id: MessageIdSchema.parse(createId("message")),
            conversationId: convId,
            role: i % 2 === 1 ? "user" : "assistant",
            content: `History #${i}`,
            createdAt: i,
            updatedAt: i,
          }),
        );
      }
      const summary = CanonicalMessageSchema.parse({
        id: MessageIdSchema.parse(createId("message")),
        conversationId: convId,
        role: "system",
        content: "Compact summary",
        contextSummary: {
          mode: "normal",
          throughMessageId: seedMessages[seedMessages.length - 1]!.id,
          originalMessageCount: 599,
          estimatedTokens: 20_000,
        },
        createdAt: 600,
        updatedAt: 600,
      });
      seedMessages.push(summary);
      await conversations.save(
        ConversationSchema.parse({
          id: convId,
          title: "Throttle Test",
          titleSource: "manual",
          currentRunId: seedRunId,
          messageIds: seedMessages.map((m) => m.id),
          createdAt: 1,
          updatedAt: 600,
          revision: 1,
        }),
        seedMessages,
      );
      await db.runs.put(
        AgentRunSchema.parse({
          id: seedRunId,
          sessionId: SessionIdSchema.parse(createId("session")),
          conversationId: convId,
          mode: "autonomous",
          status: "completed",
          source: "user",
          contextScope: "unbound",
          providerProfileId: profile.id,
          providerModel: profile.model,
          revision: 1,
          eventSequence: 0,
          createdAt: 1,
          updatedAt: 600,
        }),
      );

      let notifyCountAfterChunk1 = 0;
      let notifyCountAfterChunk2 = 0;
      let dbContentAfterChunk2 = "";
      let notifyCountAfterChunk3 = 0;
      let dbContentAfterChunk3 = "";

      const provider: ModelProvider = {
        profile,
        async *stream() {
          // Chunk 1 (t = 10_000): brand-new streaming bubble -> persists & notifies immediately.
          yield { type: "text" as const, delta: "part-1" };
          await new Promise((r) => setTimeout(r, 0));
          notifyCountAfterChunk1 = notifySpy.mock.calls.length;

          // Chunk 2 (t = 10_150: +150ms > 120ms agent throttle, < 300ms DB throttle):
          // skipped by DB throttle AND notifyTranscriptUpdated must NOT fire!
          clockMs = 10_150;
          yield { type: "text" as const, delta: " part-2" };
          await new Promise((r) => setTimeout(r, 0));
          notifyCountAfterChunk2 = notifySpy.mock.calls.length;
          dbContentAfterChunk2 =
            (await conversations.loadMessagePage(convId, { limit: 1 })).messages[0]?.content ?? "";

          // Chunk 3 (t = 10_500: +500ms >= 300ms DB throttle): persists & notifies!
          clockMs = 10_500;
          yield { type: "text" as const, delta: " part-3" };
          await new Promise((r) => setTimeout(r, 0));
          notifyCountAfterChunk3 = notifySpy.mock.calls.length;
          dbContentAfterChunk3 =
            (await conversations.loadMessagePage(convId, { limit: 1 })).messages[0]?.content ?? "";

          // Terminal (t = 10_550: +50ms < 300ms): final complete assistant ALWAYS persists!
          clockMs = 10_550;
          yield { type: "text" as const, delta: " final" };
          yield { type: "finish" as const, reason: "stop" };
        },
      };

      const progress: string[] = [];
      const workflow = new AgentWorkflow({
        database: db,
        supervisor,
        onAssistantProgress: (_id, message) => progress.push(message.content),
        loadProviderProfile: async () => profile,
        createProvider: () => provider,
        tools: [],
        dispatchTool: vi.fn(),
        now: () => clockMs,
      });

      const reads = vi.spyOn(ConversationRepository.prototype, "get");
      const continued = await workflow.continueDraftFromUser(seedRunId, "Continue", undefined);
      await workflow.waitForIdle(continued.run.id);

      expect(reads.mock.calls.filter(([id]) => id === convId).length).toBeLessThanOrEqual(2);
      reads.mockRestore();
      const compact = await workflow.getCanonicalSnapshot(continued.run.id, false, true);
      const full = await workflow.getCanonicalSnapshot(continued.run.id);
      expect(full?.messages).toHaveLength(602);
      expect(compact?.messages.length).toBeLessThan(10);
      expect(compact?.messages.at(-1)).toEqual(full?.messages.at(-1));
      expect(compact?.conversation.messageIds).toEqual(full?.conversation.messageIds);
      expect(progress).toEqual(["part-1", "part-1 part-2", "part-1 part-2 part-3"]);
      expect(notifyCountAfterChunk1).toBe(1);
      expect(notifyCountAfterChunk2).toBe(1);
      expect(dbContentAfterChunk2).toBe("part-1");
      expect(notifyCountAfterChunk3).toBe(2);
      expect(dbContentAfterChunk3).toBe("part-1 part-2 part-3");

      const tail = await conversations.loadMessagePage(convId, { limit: 1 });
      expect(tail.messages[0]?.status).toBe("complete");
      expect(tail.messages[0]?.content).toBe("part-1 part-2 part-3 final");

      // Also verify buildConversationRequestPreview uses loadActiveWindow on the compacted conversation.
      const loadWindowSpy = vi.spyOn(ConversationRepository.prototype, "loadActiveWindow");
      const preview = await workflow.buildConversationRequestPreview(convId);
      expect(loadWindowSpy).toHaveBeenCalledWith(convId);
      expect(preview.messageCount).toBeGreaterThan(0);
      loadWindowSpy.mockRestore();
    } finally {
      nowSpy.mockRestore();
    }
  });
});
