import { type MemoryEntry, MemoryIdSchema } from "@duoflow/contracts";
import { describe, expect, it } from "vitest";
import {
  applyProcedureFeedback,
  decideSemanticUpsert,
  fuseRankedCandidates,
  hasConflictingValueOrNegation,
  hydrateMemoryContext,
  planProceduralConsolidation,
  searchLexicalBm25,
  tokenizeText,
} from "./index";

const testIds = new Map<string, ReturnType<typeof MemoryIdSchema.parse>>();
let testIdSeq = 0;
function memId(raw: string) {
  const existing = testIds.get(raw);
  if (existing) return existing;
  testIdSeq += 1;
  const suffix = String(testIdSeq).padStart(12, "0");
  const parsed = MemoryIdSchema.parse(`memory_00000000-0000-4000-8000-${suffix}`);
  testIds.set(raw, parsed);
  return parsed;
}

function makeMemory(
  overrides: Omit<Partial<MemoryEntry>, "id" | "supersededBy"> & {
    id: string;
    content: string;
    supersededBy?: string;
  },
): MemoryEntry {
  const { id, supersededBy, ...rest } = overrides;
  return {
    scope: "global",
    provenance: "test",
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
    active: true,
    revision: 1,
    ...rest,
    id: memId(id),
    ...(supersededBy ? { supersededBy: memId(supersededBy) } : {}),
  } as MemoryEntry;
}

describe("@duoflow/memory-core", () => {
  it("tokenizes mixed Chinese/English queries while preserving numbers and versions", () => {
    const tokens = tokenizeText("前端使用 Svelte，每周四发布 v0.99.60 生产环境");
    expect(tokens).toContain("svelte");
    expect(tokens).toContain("v0.99.60");
    expect(tokens).toContain("前端");
    expect(tokens).toContain("周四");
    expect(tokens).toContain("发布");
  });

  it("ranks exact AND matches and newer updates higher in BM25 lexical search", () => {
    const now = 1_700_000_000_000;
    const hits = searchLexicalBm25(
      [
        {
          id: "old",
          text: "生产发布日定在每周二下午三点",
          timestamp: now - 30 * 86_400_000,
        },
        {
          id: "new",
          text: "生产发布日改到每周四下午三点",
          timestamp: now - 1_000,
        },
        {
          id: "partial",
          text: "下午茶在每周四举办",
          timestamp: now,
        },
      ],
      "生产发布日哪天",
      { now },
    );
    expect(hits[0]?.id).toBe("new");
    expect(hits.map((h) => h.id)).toContain("old");
  });

  it("detects numeric, version, and Chinese/English negation conflicts for bi-temporal overwrite", () => {
    expect(hasConflictingValueOrNegation("5K 最好成绩是 27:12", "5K 最好成绩提升到 25:50")).toBe(
      true,
    );
    expect(
      hasConflictingValueOrNegation("We deploy on Tuesdays", "We no longer deploy on Tuesdays"),
    ).toBe(true);
    expect(hasConflictingValueOrNegation("默认包管理器是 npm", "默认包管理器改为 pnpm")).toBe(true);
    expect(
      hasConflictingValueOrNegation("默认使用 pnpm 管理依赖", "项目里使用 pnpm 管理依赖"),
    ).toBe(false);

    const existing = [
      { id: "memory_1", entityId: "user.deploy_day", content: "生产环境每周二发布" },
      { id: "memory_2", content: "测试超时阈值设置为 30 秒" },
    ];
    expect(
      decideSemanticUpsert(existing, {
        entityId: "user.deploy_day",
        content: "生产环境改为每周四发布",
      }),
    ).toEqual({
      action: "supersede",
      matchedId: "memory_1",
      reason: "entity_update",
    });

    expect(
      decideSemanticUpsert(existing, {
        content: "测试超时阈值设置为 60 秒",
      }),
    ).toEqual({
      action: "supersede",
      matchedId: "memory_2",
      reason: "value_or_negation_conflict",
    });

    expect(
      decideSemanticUpsert(existing, {
        entityId: "user.deploy_day",
        content: "生产环境每周二发布",
      }),
    ).toEqual({
      action: "reinforce",
      matchedId: "memory_1",
    });
  });

  it("fuses channels with weighted RRF and suppresses cross-layer near-duplicates", () => {
    const fused = fuseRankedCandidates(
      new Map([
        [
          "semantic",
          [
            {
              id: "sem_1",
              channel: "semantic",
              content: "用户偏好使用 TypeScript 和 pnpm 进行前端开发",
              score: 5,
              confidence: 0.95,
            },
          ],
        ],
        [
          "message_lexical",
          [
            {
              id: "raw_1",
              channel: "message_lexical",
              content: "user: 用户偏好使用 TypeScript 和 pnpm 进行前端开发",
              score: 8,
              confidence: 0.9,
            },
          ],
        ],
      ]),
    );
    expect(fused).toHaveLength(1);
    expect(fused[0]?.id).toBe("sem_1");
  });

  it("auto-hydrates cards, bi-temporal active facts, dosage procedures, adjacent raw evidence, and abstention status", () => {
    const now = 1_700_000_000_000;
    const memories: MemoryEntry[] = [
      makeMemory({
        id: "memory_card_1",
        kind: "card",
        title: "用户画像",
        content: "全栈工程师，偏好中文简洁回答，主力技术栈 TypeScript + pnpm。",
        updatedAt: now,
      }),
      makeMemory({
        id: "memory_old_fact",
        kind: "semantic",
        entityId: "release.day",
        content: "生产发布日是每周二",
        active: false,
        validUntil: now - 1000,
        supersededBy: "memory_new_fact",
        updatedAt: now - 5000,
      }),
      makeMemory({
        id: "memory_new_fact",
        kind: "semantic",
        entityId: "release.day",
        content: "生产发布日改为每周四",
        active: true,
        validFrom: now - 1000,
        updatedAt: now - 1000,
      }),
      makeMemory({
        id: "memory_proc_core",
        kind: "procedural",
        scope: "site",
        site: "github.com",
        evidencePolarity: "success",
        supportCount: 4,
        procedureStatus: "active",
        content: "在 GitHub 提交 PR 前先检查 CI 状态与变更文件列表",
        updatedAt: now,
      }),
    ];

    const hydrated = hydrateMemoryContext({
      query: "我们现在每周哪天做生产发布？",
      site: "github.com",
      memories,
      rawMessages: [
        {
          id: "message_1",
          conversationId: "conversation_past",
          role: "user",
          content: "更新一下，生产发布日从周二改到每周四了",
          createdAt: now - 2000,
        },
        {
          id: "message_2",
          conversationId: "conversation_past",
          role: "assistant",
          content: "好的，已记住每周四发布生产环境。",
          createdAt: now - 1900,
        },
      ],
      excludeConversationId: "conversation_current",
      now,
    });

    expect(hydrated.cards).toHaveLength(1);
    expect(hydrated.facts.map((f) => f.id)).toEqual([memId("memory_new_fact")]);
    expect(hydrated.procedures.map((p) => p.id)).toEqual([memId("memory_proc_core")]);
    expect(hydrated.rawEvidence).toHaveLength(1);
    // Adjacent reply expansion includes both user + assistant turn
    expect(hydrated.rawEvidence[0]?.excerpt).toContain("User:");
    expect(hydrated.rawEvidence[0]?.excerpt).toContain("Assistant:");
    expect(hydrated.status.sufficiency).toBe("sufficient");
    expect(hydrated.status.shouldAbstain).toBe(false);

    // Unrelated query with suppress mode should trigger abstention
    const unrelated = hydrateMemoryContext({
      query: "量子纠缠超导磁体液氦冷却温度是多少",
      site: "example.com",
      memories: memories.filter((m) => m.kind !== "card"),
      abstentionMode: "suppress",
      now,
    });
    expect(unrelated.status.shouldAbstain).toBe(true);
    expect(unrelated.status.sufficiency).toBe("none");
    expect(unrelated.facts).toHaveLength(0);
  });

  it("enforces support-conserving lossless procedural consolidation and feedback retirement", () => {
    const now = 1_700_000_000_000;
    const entries: MemoryEntry[] = [
      makeMemory({
        id: "memory_p1",
        kind: "procedural",
        scope: "site",
        site: "app.example.com",
        evidencePolarity: "failure",
        supportCount: 2,
        confidence: 0.78,
        procedureStatus: "active",
        sourceTraceIds: ["run_1", "run_2"],
        sourceTasks: ["导出报表"],
        content: "等待导出弹窗渲染完成后再点击下载按钮，不要在加载动画期间直接点击",
        updatedAt: now - 2000,
      }),
      makeMemory({
        id: "memory_p2",
        kind: "procedural",
        scope: "site",
        site: "app.example.com",
        evidencePolarity: "success",
        supportCount: 1,
        confidence: 0.85,
        procedureStatus: "active",
        sourceTraceIds: ["run_3"],
        sourceTasks: ["下载周报"],
        content: "等待导出弹窗渲染完成后再点击下载按钮，避免在加载动画期间点击",
        updatedAt: now - 1000,
      }),
      makeMemory({
        id: "memory_p3",
        kind: "procedural",
        scope: "site",
        site: "app.example.com",
        evidencePolarity: "success",
        supportCount: 1,
        confidence: 0.8,
        procedureStatus: "active",
        sourceTraceIds: ["run_4"],
        content: "切换日期筛选器后需点击查询按钮才会刷新表格",
        updatedAt: now,
      }),
    ];

    const plan = planProceduralConsolidation(entries, { now });
    expect(plan.conserved).toBe(true);
    expect(plan.totalSupportBefore).toBe(4);
    expect(plan.totalSupportAfter).toBe(4);
    expect(plan.mergedClusters).toBe(1);
    expect(plan.afterCount).toBe(2); // p1+p2 merged, singleton p3 preserved!

    const cluster = plan.updates[0];
    expect(cluster?.canonical.supportCount).toBe(3);
    expect(cluster?.canonical.evidencePolarity).toBe("both");
    expect(cluster?.canonical.sourceTraceIds).toEqual(["run_1", "run_2", "run_3"]);
    expect(cluster?.absorbed[0]?.procedureStatus).toBe("superseded");
    expect(cluster?.absorbed[0]?.supersededBy).toBe(cluster?.canonical.id);

    // Feedback governance: repeated downvote auto-retires, restore brings back
    const down1 = applyProcedureFeedback(entries[2]!, "downvote", now + 10);
    expect(down1.procedureStatus).toBe("active");
    const down2 = applyProcedureFeedback(down1, "downvote", now + 20);
    expect(down2.procedureStatus).toBe("retired");
    expect(down2.active).toBe(false);

    const restored = applyProcedureFeedback(down2, "restore", now + 30);
    expect(restored.procedureStatus).toBe("active");
    expect(restored.active).toBe(true);
  });
});
