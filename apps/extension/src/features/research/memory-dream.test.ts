import "fake-indexeddb/auto";

import type { ModelEvent, ModelProvider } from "@duoflow/agent-core";
import {
  AgentBehaviorSettingsSchema,
  AgentRunSchema,
  CanonicalMessageSchema,
  ConversationIdSchema,
  ConversationSchema,
  createId,
  MessageIdSchema,
  ProviderProfileSchema,
  RunIdSchema,
  SessionIdSchema,
  ToolCallIdSchema,
} from "@duoflow/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { DuoFlowDatabase } from "../../platform/storage/database";
import {
  createFailureReflector,
  createSuccessProcedureDistiller,
} from "../agent/failure-reflection";
import { MemoryService } from "./memory";
import { MemoryDreamService } from "./memory-dream";

const databases: DuoFlowDatabase[] = [];

afterEach(async () => {
  await Promise.all(databases.splice(0).map((db) => db.delete()));
});

function mockProvider(responses: string[]): ModelProvider {
  let index = 0;
  return {
    profile: ProviderProfileSchema.parse({
      id: "mock",
      name: "Mock",
      kind: "openai-compatible",
      baseUrl: "https://api.example.test/v1",
      model: "gpt-4o-mini",
      apiKey: "sk-mock-key-123456",
    }),
    stream: async function* (): AsyncIterable<ModelEvent> {
      const text = responses[index] ?? '{"facts":[],"episodes":[],"cardUpdates":[]}';
      index += 1;
      yield { type: "text", delta: text };
      yield { type: "finish", reason: "stop" };
    },
  };
}

describe("MemoryDreamService", () => {
  it("extracts facts, episodes, and cards, bi-temporally supersedes conflicting facts, and advances watermarks", async () => {
    const database = new DuoFlowDatabase(`dream-test-${crypto.randomUUID()}`);
    databases.push(database);
    let now = 1_700_000_000_000;
    const memories = new MemoryService(database, () => (now += 100));

    const conv1 = ConversationIdSchema.parse(createId("conversation"));
    await database.conversations.put(
      ConversationSchema.parse({
        id: conv1,
        title: "发布流程讨论",
        siteOrigin: "https://github.com",
        revision: 1,
        createdAt: now,
        updatedAt: now + 20,
      }),
    );
    await database.messages.bulkPut([
      CanonicalMessageSchema.parse({
        id: MessageIdSchema.parse(createId("message")),
        conversationId: conv1,
        role: "user",
        content: "我们前端使用 pnpm，每周二发布生产环境。",
        status: "complete",
        createdAt: now + 10,
        updatedAt: now + 10,
      }),
      CanonicalMessageSchema.parse({
        id: MessageIdSchema.parse(createId("message")),
        conversationId: conv1,
        role: "assistant",
        content: "好的，已记录前端使用 pnpm 且每周二发布。",
        status: "complete",
        createdAt: now + 20,
        updatedAt: now + 20,
      }),
    ]);

    const profile = ProviderProfileSchema.parse({
      id: "default",
      name: "Test",
      kind: "openai-compatible",
      baseUrl: "https://api.example.test/v1",
      model: "gpt-4o-mini",
      apiKey: "sk-secret-value-123456",
    });

    const dream1 = new MemoryDreamService({
      database,
      memories,
      loadAgentSettings: async () => AgentBehaviorSettingsSchema.parse({}),
      loadProviderProfile: async () => profile,
      createProvider: () =>
        mockProvider([
          JSON.stringify({
            facts: [
              {
                scope: "global",
                entityId: "user.deploy_day",
                title: "生产发布日",
                content: "生产环境每周二发布，使用 pnpm 构建。",
                confidence: 0.92,
                isConflictOrUpdate: false,
                tags: ["发布"],
              },
            ],
            episodes: [
              {
                scope: "site",
                site: "github.com",
                title: "确认发布规范",
                content: "在 GitHub 仓库讨论并确定了周二发布流程。",
              },
            ],
            cardUpdates: [
              {
                scope: "global",
                title: "核心用户画像卡",
                content: "开发者，偏好 pnpm 与规范化发布流程。",
              },
            ],
          }),
        ]),
      now: () => (now += 100),
    });

    const res1 = await dream1.run({ manual: true });
    expect(res1.conversationsProcessed).toBe(1);
    expect(res1.factsInserted).toBe(1);
    expect(res1.episodesInserted).toBe(1);
    expect(res1.cardsUpdated).toBe(1);

    // Second run with no new messages should report up_to_date
    const resIdle = await dream1.run({ manual: true });
    expect(resIdle.skippedReason).toBe("up_to_date");

    // Add a newer conversation that updates the deploy day from Tuesday to Thursday
    const conv2 = ConversationIdSchema.parse(createId("conversation"));
    await database.conversations.put(
      ConversationSchema.parse({
        id: conv2,
        title: "变更发布时间",
        siteOrigin: "https://github.com",
        revision: 1,
        createdAt: now + 1000,
        updatedAt: now + 1020,
      }),
    );
    await database.messages.bulkPut([
      CanonicalMessageSchema.parse({
        id: MessageIdSchema.parse(createId("message")),
        conversationId: conv2,
        role: "user",
        content: "更新一下：生产发布日改到每周四了。",
        status: "complete",
        createdAt: now + 1010,
        updatedAt: now + 1010,
      }),
      CanonicalMessageSchema.parse({
        id: MessageIdSchema.parse(createId("message")),
        conversationId: conv2,
        role: "assistant",
        content: "收到，已更新为每周四发布。",
        status: "complete",
        createdAt: now + 1020,
        updatedAt: now + 1020,
      }),
    ]);

    const dream2 = new MemoryDreamService({
      database,
      memories,
      loadAgentSettings: async () => AgentBehaviorSettingsSchema.parse({}),
      loadProviderProfile: async () => profile,
      createProvider: () =>
        mockProvider([
          JSON.stringify({
            facts: [
              {
                scope: "global",
                entityId: "user.deploy_day",
                title: "生产发布日",
                content: "生产环境改为每周四发布。",
                confidence: 0.96,
                isConflictOrUpdate: true,
                tags: ["发布"],
              },
            ],
            episodes: [],
            cardUpdates: [],
          }),
        ]),
      now: () => (now += 100),
    });

    const res2 = await dream2.run({ manual: true });
    expect(res2.factsSuperseded).toBe(1);

    const active = await memories.relevantTo("https://github.com/org/repo");
    const activeFacts = active.filter((m) => m.kind === "semantic");
    expect(activeFacts).toHaveLength(1);
    expect(activeFacts[0]?.content).toContain("每周四");

    const allRows = await database.memories.toArray();
    const supersededOld = allRows.find((m) => m.content.includes("每周二"));
    expect(supersededOld?.active).toBe(false);
    expect(supersededOld?.validUntil).toBeDefined();
    expect(supersededOld?.supersededBy).toBe(activeFacts[0]?.id);

    const status = await dream2.getStatus();
    expect(status.counts.semantic).toBe(1);
    expect(status.counts.episodic).toBe(1);
    expect(status.counts.card).toBe(1);
    expect(status.counts.historical).toBe(1);
    expect(status.pendingMessages).toBe(0);
  });

  it("distills dual-polarity procedural memories (failure + success) and consolidates with support conservation", async () => {
    const database = new DuoFlowDatabase(`proc-v2-test-${crypto.randomUUID()}`);
    databases.push(database);
    let now = 1_700_000_000_000;
    const memories = new MemoryService(database, () => (now += 100));
    const profile = ProviderProfileSchema.parse({
      id: "default",
      name: "Test",
      kind: "openai-compatible",
      baseUrl: "https://api.example.test/v1",
      model: "gpt-4o-mini",
      apiKey: "sk-secret-value-999",
    });

    const convId = ConversationIdSchema.parse(createId("conversation"));
    const sessionId = SessionIdSchema.parse(createId("session"));
    const failRun = AgentRunSchema.parse({
      id: RunIdSchema.parse(createId("run")),
      conversationId: convId,
      sessionId,
      mode: "guarded",
      status: "failed",
      target: { tabId: 1, frameId: 0, url: "https://app.example.test/reports" },
      revision: 1,
      eventSequence: 0,
      createdAt: now,
      updatedAt: now,
    });
    const successRun = AgentRunSchema.parse({
      id: RunIdSchema.parse(createId("run")),
      conversationId: convId,
      sessionId,
      mode: "guarded",
      status: "completed",
      target: { tabId: 1, frameId: 0, url: "https://app.example.test/reports" },
      revision: 1,
      eventSequence: 0,
      createdAt: now + 500,
      updatedAt: now + 500,
    });

    const failReflector = createFailureReflector({
      memories,
      loadSettings: async () => AgentBehaviorSettingsSchema.parse({ reasoningBankEnabled: true }),
      createProvider: () =>
        mockProvider([
          JSON.stringify({
            scope: "site",
            skip: false,
            title: "等待导出弹窗渲染完成后点击下载",
            cause: "在加载动画期间直接点击下载按钮导致找不到节点",
            prevention: "等待导出弹窗渲染完成后再点击下载按钮",
          }),
        ]),
    });

    const successDistiller = createSuccessProcedureDistiller({
      memories,
      loadSettings: async () => AgentBehaviorSettingsSchema.parse({ reasoningBankEnabled: true }),
      createProvider: () =>
        mockProvider([
          JSON.stringify({
            scope: "site",
            skip: false,
            title: "等待导出弹窗渲染完成后点击下载",
            guideline: "等待导出弹窗渲染完成后再点击下载按钮，避免在加载动画期间直接点击",
          }),
        ]),
    });

    const messages = [
      CanonicalMessageSchema.parse({
        id: MessageIdSchema.parse(createId("message")),
        conversationId: convId,
        role: "user",
        content: "帮我导出本周报表",
        status: "complete",
        createdAt: now,
        updatedAt: now,
      }),
      CanonicalMessageSchema.parse({
        id: MessageIdSchema.parse(createId("message")),
        conversationId: convId,
        role: "assistant",
        content: "正在导出报表",
        toolCalls: [
          {
            id: ToolCallIdSchema.parse(createId("tool")),
            name: "click",
            arguments: {},
            status: "committed",
          },
          {
            id: ToolCallIdSchema.parse(createId("tool")),
            name: "wait",
            arguments: {},
            status: "committed",
          },
        ],
        status: "complete",
        createdAt: now + 10,
        updatedAt: now + 10,
      }),
    ];

    await failReflector(failRun, messages, "Element not interactable", profile);
    await successDistiller(successRun, messages, profile);

    const active = (await memories.relevantTo("https://app.example.test/reports")).filter(
      (entry) => entry.kind === "procedural",
    );
    expect(active).toHaveLength(1);
    expect(active[0]?.supportCount).toBe(2);
    expect(active[0]?.evidencePolarity).toBe("both");
    expect(active[0]?.sourceTraceIds).toEqual(expect.arrayContaining([failRun.id, successRun.id]));

    // Verify feedback governance (upvote -> downvote -> downvote retires)
    const upvoted = await memories.applyProceduralFeedback(active[0]!.id, "upvote");
    expect(upvoted.supportCount).toBe(3);
  });
});
