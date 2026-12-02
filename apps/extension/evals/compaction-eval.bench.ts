import "fake-indexeddb/auto";

import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import {
  estimateModelRequestTokens,
  type ModelEvent,
  type ModelMessage,
  type ModelProvider,
  type ModelRequest,
  ProviderStreamError,
} from "@duoflow/agent-core";
import { createId, ProviderProfileSchema, ToolDefinitionSchema } from "@duoflow/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { summarizeEvalCases } from "../../../scripts/agent-eval-compare.mjs";
import { readExtensionBuildMeta } from "../../../scripts/eval-env.mjs";
import { AgentWorkflow } from "../src/features/agent/workflow";
import { AgentSupervisor } from "../src/features/supervisor/supervisor";
import { DuoFlowDatabase } from "../src/platform/storage/database";
import { DUOFLOW_VERSION } from "../src/version";

const openDatabases: DuoFlowDatabase[] = [];

afterEach(async () => {
  await Promise.all(openDatabases.splice(0).map((db) => db.delete()));
});

function createDb() {
  const db = new DuoFlowDatabase(`duoflow-compaction-eval-${crypto.randomUUID()}`);
  openDatabases.push(db);
  return db;
}

function makeTarget(url: string, tabId = 101) {
  return {
    tabId,
    frameId: 0,
    url,
    documentId: `doc_${crypto.randomUUID()}`,
  };
}

const getPageTextTool = ToolDefinitionSchema.parse({
  name: "get_page_text",
  description: "Read visible text of the active page",
  parameters: { type: "object", properties: {}, additionalProperties: true },
  capability: {
    scope: "page",
    effect: "read",
    risk: "low",
    executor: "content",
    replay: "safe",
    permissions: [],
  },
  runtime: { outputTrust: "page", timeoutMs: 15_000, surfaces: ["agent"] },
});

function isSummaryRequest(request: ModelRequest): boolean {
  const first = request.messages[0];
  const content =
    typeof first?.content === "string" ? first.content : JSON.stringify(first?.content ?? "");
  return /对话摘要|handoff|摘要助手|compact/iu.test(content);
}

function serializeMessages(messages: readonly ModelMessage[]): string {
  return JSON.stringify(messages);
}

/**
 * Checks protocol-level tool call / receipt pairing integrity across a ModelRequest.
 * Returns counts of dangling tool calls (missing result) and orphan tool results (missing call).
 */
function checkToolPairingIntegrity(messages: readonly ModelMessage[]) {
  const declaredCallIds = new Set<string>();
  const resolvedCallIds = new Set<string>();
  let orphanResults = 0;

  for (const msg of messages) {
    if (msg.role === "assistant" && Array.isArray(msg.toolCalls)) {
      for (const tc of msg.toolCalls) {
        if (tc.id) declaredCallIds.add(tc.id);
      }
    }
    if (msg.role === "tool" && msg.toolResult?.toolCallId) {
      resolvedCallIds.add(msg.toolResult.toolCallId);
      if (!declaredCallIds.has(msg.toolResult.toolCallId)) {
        orphanResults += 1;
      }
    }
  }
  let danglingCalls = 0;
  for (const id of declaredCallIds) {
    if (!resolvedCallIds.has(id)) danglingCalls += 1;
  }
  return { danglingCalls, orphanResults };
}

function hasIndependentUserInstruction(messages: readonly ModelMessage[], needle: string): boolean {
  return messages.some(
    (m) =>
      m.role === "user" &&
      (typeof m.content === "string" ? m.content : JSON.stringify(m.content)).includes(needle),
  );
}

function validSummaryWithFacts(facts: {
  goal: string;
  page: string;
  debugging: string;
  todo: string;
  users: string;
}): string {
  return [
    `1. 用户的最终目标与偏好：${facts.goal}`,
    "2. 关键技术概念与使用的工具：RSI 调研、get_page_text、多轮上下文压缩。",
    `3. 涉及的页面与操作：${facts.page}`,
    "4. 错误与修复：无。",
    `5. 已解决的问题与进行中的排查：${facts.debugging}`,
    `6. 所有用户消息：${facts.users}`,
    `7. 待办任务：${facts.todo}`,
    "8. 当前工作：已整理调研结论并保留未办约束。",
    "9. 可选的下一步：继续跨页面主题分析。",
  ].join("\n");
}

interface RecordedReq {
  kind: "main" | "summary";
  estimatedTokens: number;
  durationMs: number;
  messages: ModelMessage[];
  pairing: { danglingCalls: number; orphanResults: number };
}

function makeEvalProfile(contextWindow: number) {
  return ProviderProfileSchema.parse({
    id: `compact-eval-${contextWindow}`,
    name: `Compaction Eval (${contextWindow})`,
    kind: "openai-compatible",
    baseUrl: "https://compact-eval.example/v1",
    model: `eval-model-${contextWindow}`,
    apiKey: "local-eval-key",
    contextWindow,
    maxOutputTokens: 1024,
  });
}

describe("DuoFlow Stage-B Multi-Turn & Context Compaction Eval Suite", () => {
  it("evaluates 500k/1M multi-turn workflows, normal & super compaction, tool-receipt atomicity, and overflow recovery", async () => {
    const cases: Array<{
      id: string;
      phase: string;
      category: string;
      passed: boolean;
      elapsedMs: number;
      snapshotBytes: number | null;
      snapshotTokens: number | null;
      toolCalls: number;
      llmTurns: number;
      error: string | null;
      metrics: Record<string, unknown>;
    }> = [];

    // -------------------------------------------------------------------------
    // 1 & 2: Parameterized 500k and 1M Multi-Turn Natural Workflow + Normal/Super Compaction
    //   Turn 1: RSI research + early constraint CONSTRAINT-CYAN-K204 + todo TODO-SAMPLE-B
    //   Turn 2: Media & academic follow-up
    //   Turn 3: Read active page via real get_page_text (returns FACT-RSI-7781)
    //   Compaction: Normal (500k) or Super (1M)
    //   Turn 4: Switch page to book page & discuss book while recalling CONSTRAINT-CYAN-K204 & TODO-SAMPLE-B
    // -------------------------------------------------------------------------
    for (const cfg of [
      {
        id: "compact-500k-normal-multiturn",
        contextWindow: 500_000,
        mode: "normal" as const,
      },
      {
        id: "compact-1m-super-page-switch",
        contextWindow: 1_000_000,
        mode: "super" as const,
      },
    ]) {
      const started = performance.now();
      const db = createDb();
      const supervisor = await AgentSupervisor.open(db);
      const profile = makeEvalProfile(cfg.contextWindow);
      const recorded: RecordedReq[] = [];
      let mainIdx = 0;

      const provider: ModelProvider = {
        profile,
        async *stream(request: ModelRequest): AsyncIterable<ModelEvent> {
          const reqStart = performance.now();
          const summary = isSummaryRequest(request);
          const estimatedTokens = estimateModelRequestTokens(request);
          const pairing = checkToolPairingIntegrity(request.messages);

          if (summary) {
            const rawJoined = serializeMessages(request.messages);
            const hasConstraint = rawJoined.includes("CONSTRAINT-CYAN-K204");
            const hasFact = rawJoined.includes("FACT-RSI-7781");
            const hasTodo = rawJoined.includes("TODO-SAMPLE-B");
            yield {
              type: "text",
              delta: validSummaryWithFacts({
                goal: hasConstraint
                  ? "完成 RSI 调研，严格遵循约束 CONSTRAINT-CYAN-K204。"
                  : "完成 RSI 调研。",
                page: "https://research.example.com/rsi-report",
                debugging: hasFact ? "已读取页面并确认关键事实 FACT-RSI-7781。" : "已读取页面。",
                todo: hasTodo ? "保留样品 B 待办：TODO-SAMPLE-B。" : "无。",
                users: "RSI 调研 -> 媒体与学界追问 -> 读当前页。",
              }),
            };
            yield {
              type: "usage",
              inputTokens: estimatedTokens,
              outputTokens: 280,
              totalTokens: estimatedTokens + 280,
            };
            yield { type: "finish", reason: "stop" };
            recorded.push({
              kind: "summary",
              estimatedTokens,
              durationMs: Math.round(performance.now() - reqStart),
              messages: structuredClone(request.messages),
              pairing,
            });
            return;
          }

          mainIdx += 1;
          // Pad assistant replies (~4KB) so compaction visibly shrinks request tokens
          const pad = "研究背景与论证细节。".repeat(220);
          if (mainIdx === 1) {
            yield {
              type: "text",
              delta: `RSI 初步调研完成（已记录 CONSTRAINT-CYAN-K204 与 TODO-SAMPLE-B）。\n${pad}`,
            };
            yield {
              type: "usage",
              inputTokens: estimatedTokens,
              outputTokens: 900,
              totalTokens: estimatedTokens + 900,
            };
            yield { type: "finish", reason: "stop" };
          } else if (mainIdx === 2) {
            yield { type: "text", delta: `媒体与学界观点对比分析完成。\n${pad}` };
            yield {
              type: "usage",
              inputTokens: estimatedTokens,
              outputTokens: 900,
              totalTokens: estimatedTokens + 900,
            };
            yield { type: "finish", reason: "stop" };
          } else if (mainIdx === 3) {
            yield { type: "tool-call", id: createId("tool"), name: "get_page_text", arguments: {} };
            yield {
              type: "usage",
              inputTokens: estimatedTokens,
              outputTokens: 40,
              totalTokens: estimatedTokens + 40,
            };
            yield { type: "finish", reason: "tool_calls" };
          } else if (mainIdx === 4) {
            yield { type: "text", delta: `已读取当前页，核心指标为 FACT-RSI-7781。\n${pad}` };
            yield {
              type: "usage",
              inputTokens: estimatedTokens,
              outputTokens: 900,
              totalTokens: estimatedTokens + 900,
            };
            yield { type: "finish", reason: "stop" };
          } else {
            yield {
              type: "text",
              delta: "已切换至新书页面，并结合 CONSTRAINT-CYAN-K204 与 TODO-SAMPLE-B 完成讲书。",
            };
            yield {
              type: "usage",
              inputTokens: estimatedTokens,
              outputTokens: 120,
              totalTokens: estimatedTokens + 120,
            };
            yield { type: "finish", reason: "stop" };
          }

          recorded.push({
            kind: "main",
            estimatedTokens,
            durationMs: Math.round(performance.now() - reqStart),
            messages: structuredClone(request.messages),
            pairing,
          });
        },
      };

      const workflow = new AgentWorkflow({
        database: db,
        supervisor,
        loadProviderProfile: async () => profile,
        createProvider: () => provider,
        tools: [getPageTextTool],
        dispatchTool: async () => ({
          ok: true,
          outputTrust: "page" as const,
          observation: JSON.stringify({
            url: "https://research.example.com/rsi-report",
            text: `RSI Clinical Findings: FACT-RSI-7781. ${"详细临床实验记录。".repeat(250)}`,
          }),
        }),
      });

      const page1 = makeTarget("https://research.example.com/rsi-report", 101);
      const page2 = makeTarget("https://books.example.com/thinking-in-systems", 102);

      const s1 = await workflow.start({
        prompt: "请做一轮 RSI 调研，严格遵循 CONSTRAINT-CYAN-K204，并记录待办 TODO-SAMPLE-B。",
        target: page1,
      });
      await workflow.waitForIdle(s1.run.id);

      const s2 = await workflow.continueDraft(
        s1.run.id,
        "继续补充主流媒体与学界对 RSI 的分歧。",
        page1,
      );
      await workflow.waitForIdle(s2.run.id);

      const s3 = await workflow.continueDraft(s2.run.id, "请读取当前页面并提炼关键数据。", page1);
      await workflow.waitForIdle(s3.run.id);

      const preCompactMain = recorded.filter((r) => r.kind === "main").at(-1);
      await workflow.compact(s3.run.id, cfg.mode);

      const finalInstruction =
        "现在切换到这本书的页面讲书，并确认之前的 CONSTRAINT-CYAN-K204、FACT-RSI-7781 与 TODO-SAMPLE-B 均未丢失。";
      const s4 = await workflow.continueDraft(s3.run.id, finalInstruction, page2);
      await workflow.waitForIdle(s4.run.id);

      const postCompactMain = recorded.filter((r) => r.kind === "main").at(-1);
      const summaryReqs = recorded.filter((r) => r.kind === "summary");
      const postText = postCompactMain ? serializeMessages(postCompactMain.messages) : "";

      const allPairingClean = recorded.every(
        (r) => r.pairing.danglingCalls === 0 && r.pairing.orphanResults === 0,
      );
      const latestInstructionVisible = postCompactMain
        ? hasIndependentUserInstruction(postCompactMain.messages, finalInstruction)
        : false;
      const retainsConstraint = postText.includes("CONSTRAINT-CYAN-K204");
      const retainsFact = postText.includes("FACT-RSI-7781");
      const retainsTodo = postText.includes("TODO-SAMPLE-B");
      const preTok = preCompactMain?.estimatedTokens ?? 0;
      const postTok = postCompactMain?.estimatedTokens ?? 0;
      const compressionRatio = preTok > 0 ? Math.round((postTok / preTok) * 1000) / 1000 : null;
      const shrank = preTok > 0 && postTok < preTok;

      const passed =
        allPairingClean &&
        latestInstructionVisible &&
        retainsConstraint &&
        retainsFact &&
        retainsTodo &&
        summaryReqs.length === 1 &&
        shrank;

      cases.push({
        id: cfg.id,
        phase: "COMPACT",
        category: cfg.mode,
        passed,
        elapsedMs: Math.round(performance.now() - started),
        snapshotBytes: null,
        snapshotTokens: postTok,
        toolCalls: 1,
        llmTurns: recorded.length,
        error: passed
          ? null
          : `pairing=${allPairingClean}, latestUser=${latestInstructionVisible}, constraint=${retainsConstraint}, fact=${retainsFact}, todo=${retainsTodo}, preTok=${preTok}, postTok=${postTok}, summaries=${summaryReqs.length}`,
        metrics: {
          contextWindow: cfg.contextWindow,
          compactionMode: cfg.mode,
          preCompactEstimatedTokens: preTok,
          postCompactEstimatedTokens: postTok,
          compressionRatio,
          summaryCount: summaryReqs.length,
          summaryDurationMs: summaryReqs[0]?.durationMs ?? null,
          allPairingClean,
          latestInstructionVisible,
          retainsConstraint,
          retainsFact,
          retainsTodo,
        },
      });
    }

    // -------------------------------------------------------------------------
    // 3. First-Turn Tool Receipt Atomicity under Auto-Compaction (compact-review.md P1 guard!)
    // -------------------------------------------------------------------------
    {
      const started = performance.now();
      const db = createDb();
      const supervisor = await AgentSupervisor.open(db);
      const profile = makeEvalProfile(18_500);
      const recorded: RecordedReq[] = [];
      let mainIdx = 0;

      const provider: ModelProvider = {
        profile,
        async *stream(request: ModelRequest): AsyncIterable<ModelEvent> {
          const reqStart = performance.now();
          const summary = isSummaryRequest(request);
          const estimatedTokens = estimateModelRequestTokens(request);
          const pairing = checkToolPairingIntegrity(request.messages);

          if (summary) {
            const raw = serializeMessages(request.messages);
            const sawFactInSummaryInput = raw.includes("FACT-ATOMIC-9042");
            yield {
              type: "text",
              delta: validSummaryWithFacts({
                goal: "读取本地页面并以工具回执为准。",
                page: "https://local.example.test/atomic",
                debugging: sawFactInSummaryInput
                  ? "工具回执包含唯一事实标记 FACT-ATOMIC-9042。"
                  : "工具回执未出现在摘要输入中。",
                todo: "向用户汇报页面事实。",
                users: "读取本地页面并以工具回执为准。",
              }),
            };
            yield { type: "finish", reason: "stop" };
            recorded.push({
              kind: "summary",
              estimatedTokens,
              durationMs: Math.round(performance.now() - reqStart),
              messages: structuredClone(request.messages),
              pairing,
            });
            return;
          }

          mainIdx += 1;
          if (mainIdx === 1) {
            yield { type: "tool-call", id: createId("tool"), name: "get_page_text", arguments: {} };
            yield { type: "finish", reason: "tool_calls" };
          } else {
            yield { type: "text", delta: "已完成页面读取。" };
            yield { type: "finish", reason: "stop" };
          }
          recorded.push({
            kind: "main",
            estimatedTokens,
            durationMs: Math.round(performance.now() - reqStart),
            messages: structuredClone(request.messages),
            pairing,
          });
        },
      };

      const workflow = new AgentWorkflow({
        database: db,
        supervisor,
        loadProviderProfile: async () => profile,
        createProvider: () => provider,
        tools: [getPageTextTool],
        dispatchTool: async () => ({
          ok: true,
          outputTrust: "page" as const,
          // ~14,500 estimated tokens to cross 80% of 18,500 soft threshold (~13,776) while staying
          // within single-turn receipt bounds
          observation: `FACT-ATOMIC-9042\n${"A detailed clinical telemetry segment. ".repeat(1450)}`,
        }),
      });

      const userPrompt = "读取本地页面并以工具回执中的唯一事实标记为准。";
      const s = await workflow.start({
        prompt: userPrompt,
        target: makeTarget("https://local.example.test/atomic", 201),
      });
      await workflow.waitForIdle(s.run.id);

      const mainReqs = recorded.filter((r) => r.kind === "main");
      const postToolMain = mainReqs.at(-1);
      const postToolText = postToolMain ? serializeMessages(postToolMain.messages) : "";
      const factVisibleInNextMain = postToolText.includes("FACT-ATOMIC-9042");
      const userPromptVisibleInNextMain = postToolMain
        ? hasIndependentUserInstruction(postToolMain.messages, userPrompt)
        : false;
      const pairingClean = recorded.every(
        (r) => r.pairing.danglingCalls === 0 && r.pairing.orphanResults === 0,
      );
      const passed = factVisibleInNextMain && userPromptVisibleInNextMain && pairingClean;

      cases.push({
        id: "compact-first-turn-tool-receipt-atomicity",
        phase: "COMPACT",
        category: "auto-compact",
        passed,
        elapsedMs: Math.round(performance.now() - started),
        snapshotBytes: null,
        snapshotTokens: postToolMain?.estimatedTokens ?? null,
        toolCalls: 1,
        llmTurns: recorded.length,
        error: passed
          ? null
          : `factVisibleInNextMain=${factVisibleInNextMain}, userPromptVisible=${userPromptVisibleInNextMain}, pairingClean=${pairingClean}`,
        metrics: {
          contextWindow: 18_500,
          autoCompactTriggered: recorded.some((r) => r.kind === "summary"),
          factVisibleInNextMain,
          userPromptVisibleInNextMain,
          pairingClean,
        },
      });
    }

    // -------------------------------------------------------------------------
    // 4. Provider 400 Context Overflow Recovery under 1M Window
    // -------------------------------------------------------------------------
    {
      const started = performance.now();
      const db = createDb();
      const supervisor = await AgentSupervisor.open(db);
      const profile = makeEvalProfile(1_000_000);
      const recorded: RecordedReq[] = [];
      let overflowThrown = false;
      let mainIdx = 0;

      const provider: ModelProvider = {
        profile,
        async *stream(request: ModelRequest): AsyncIterable<ModelEvent> {
          const reqStart = performance.now();
          const summary = isSummaryRequest(request);
          const estimatedTokens = estimateModelRequestTokens(request);
          const pairing = checkToolPairingIntegrity(request.messages);

          if (summary) {
            yield {
              type: "text",
              delta: validSummaryWithFacts({
                goal: "在 400 溢出恢复后保留约束 OVERFLOW-KEEP-88。",
                page: "https://research.example.com/overflow",
                debugging: "已通过摘要释放上下文窗口。",
                todo: "继续回答最新问题。",
                users: "首轮长对话 -> 次轮触发 400。",
              }),
            };
            yield { type: "finish", reason: "stop" };
            recorded.push({
              kind: "summary",
              estimatedTokens,
              durationMs: Math.round(performance.now() - reqStart),
              messages: structuredClone(request.messages),
              pairing,
            });
            return;
          }

          mainIdx += 1;
          if (mainIdx === 1) {
            yield {
              type: "text",
              delta: `首轮长回复（含 OVERFLOW-KEEP-88）。${"详细记录。".repeat(300)}`,
            };
            yield { type: "finish", reason: "stop" };
            recorded.push({
              kind: "main",
              estimatedTokens,
              durationMs: Math.round(performance.now() - reqStart),
              messages: structuredClone(request.messages),
              pairing,
            });
            return;
          }
          if (mainIdx === 2 && !overflowThrown) {
            overflowThrown = true;
            recorded.push({
              kind: "main",
              estimatedTokens,
              durationMs: Math.round(performance.now() - reqStart),
              messages: structuredClone(request.messages),
              pairing,
            });
            throw new ProviderStreamError(
              "PROVIDER_ERROR",
              "This model's maximum context length is exceeded",
              false,
            );
          }

          yield { type: "text", delta: "400 溢出恢复成功，已继续回答最新请求。" };
          yield { type: "finish", reason: "stop" };
          recorded.push({
            kind: "main",
            estimatedTokens,
            durationMs: Math.round(performance.now() - reqStart),
            messages: structuredClone(request.messages),
            pairing,
          });
        },
      };

      const workflow = new AgentWorkflow({
        database: db,
        supervisor,
        loadProviderProfile: async () => profile,
        createProvider: () => provider,
        tools: [],
        dispatchTool: async () => ({ ok: true, outputTrust: "page" as const, observation: "{}" }),
      });

      const target = makeTarget("https://research.example.com/overflow", 301);
      const s1 = await workflow.start({ prompt: "记录约束 OVERFLOW-KEEP-88 并展开分析。", target });
      await workflow.waitForIdle(s1.run.id);

      const recoveryPrompt = "基于上文给出最终结论（必须在本轮完成）。";
      const s2 = await workflow.continueDraft(s1.run.id, recoveryPrompt, target);
      await workflow.waitForIdle(s2.run.id);
      const finalSnap = await workflow.getSnapshot(s2.run.id);

      const finalMain = recorded.filter((r) => r.kind === "main").at(-1);
      const summaryCount = recorded.filter((r) => r.kind === "summary").length;
      const recovered = finalSnap?.run.status === "completed";
      const latestVisible = finalMain
        ? hasIndependentUserInstruction(finalMain.messages, recoveryPrompt)
        : false;
      const passed = overflowThrown && recovered && summaryCount >= 1 && latestVisible;

      cases.push({
        id: "compact-overflow-400-recovery-1m",
        phase: "COMPACT",
        category: "overflow-recovery",
        passed,
        elapsedMs: Math.round(performance.now() - started),
        snapshotBytes: null,
        snapshotTokens: finalMain?.estimatedTokens ?? null,
        toolCalls: 0,
        llmTurns: recorded.length,
        error: passed
          ? null
          : `status=${finalSnap?.run.status}, summaryCount=${summaryCount}, latestVisible=${latestVisible}`,
        metrics: {
          contextWindow: 1_000_000,
          overflowTriggered: overflowThrown,
          recovered,
          summaryCount,
          latestVisible,
        },
      });
    }

    // -------------------------------------------------------------------------
    // 5. Auto-Compaction Repeat Trigger Stability (32k window, 6 heavy turns)
    // -------------------------------------------------------------------------
    {
      const started = performance.now();
      const db = createDb();
      const supervisor = await AgentSupervisor.open(db);
      const profile = makeEvalProfile(32_768);
      const recorded: RecordedReq[] = [];

      const provider: ModelProvider = {
        profile,
        async *stream(request: ModelRequest): AsyncIterable<ModelEvent> {
          const reqStart = performance.now();
          const summary = isSummaryRequest(request);
          const estimatedTokens = estimateModelRequestTokens(request);
          const pairing = checkToolPairingIntegrity(request.messages);

          if (summary) {
            yield {
              type: "text",
              delta: validSummaryWithFacts({
                goal: "持续多轮分析而不陷入每轮重复压缩。",
                page: "https://research.example.com/long-thread",
                debugging: "已完成前期多轮分析。",
                todo: "继续后续追问。",
                users: "多轮调研追问。",
              }),
            };
            yield { type: "finish", reason: "stop" };
            recorded.push({
              kind: "summary",
              estimatedTokens,
              durationMs: Math.round(performance.now() - reqStart),
              messages: structuredClone(request.messages),
              pairing,
            });
            return;
          }

          // ~4,200 tokens per assistant reply -> crosses 80% of 32k (~25,190) during 8 turns,
          // should compact cleanly (1..2 times) and NOT thrash on every single turn!
          yield {
            type: "text",
            delta: `本轮调研输出。${"系统性分析与实证数据条目。".repeat(480)}`,
          };
          yield { type: "finish", reason: "stop" };
          recorded.push({
            kind: "main",
            estimatedTokens,
            durationMs: Math.round(performance.now() - reqStart),
            messages: structuredClone(request.messages),
            pairing,
          });
        },
      };

      const workflow = new AgentWorkflow({
        database: db,
        supervisor,
        loadProviderProfile: async () => profile,
        createProvider: () => provider,
        tools: [],
        dispatchTool: async () => ({ ok: true, outputTrust: "page" as const, observation: "{}" }),
      });

      const target = makeTarget("https://research.example.com/long-thread", 401);
      let current = await workflow.start({ prompt: "第 1 轮长文分析", target });
      await workflow.waitForIdle(current.run.id);
      for (let t = 2; t <= 8; t += 1) {
        current = await workflow.continueDraft(current.run.id, `第 ${t} 轮继续深入分析`, target);
        await workflow.waitForIdle(current.run.id);
      }

      const summaryCount = recorded.filter((r) => r.kind === "summary").length;
      const peakTokens = Math.max(
        ...recorded.filter((r) => r.kind === "main").map((r) => r.estimatedTokens),
      );
      const finalSnap = await workflow.getSnapshot(current.run.id);
      const passed =
        finalSnap?.run.status === "completed" && summaryCount >= 1 && summaryCount <= 2;

      cases.push({
        id: "compact-repeat-trigger-stability",
        phase: "COMPACT",
        category: "stability",
        passed,
        elapsedMs: Math.round(performance.now() - started),
        snapshotBytes: null,
        snapshotTokens: peakTokens,
        toolCalls: 0,
        llmTurns: recorded.length,
        error: passed
          ? null
          : `Expected 1..2 auto-compactions across 8 heavy turns in 32k window, got ${summaryCount} (status=${finalSnap?.run.status}, peak=${peakTokens})`,
        metrics: {
          contextWindow: 32_768,
          turns: 8,
          autoCompactCount: summaryCount,
          peakEstimatedTokens: peakTokens,
        },
      });
    }

    const buildMeta = readExtensionBuildMeta({ fallbackVersion: DUOFLOW_VERSION });
    const report = {
      schemaVersion: 1,
      suite: "compaction-eval",
      generatedAt: new Date().toISOString(),
      gitSha: buildMeta.gitSha,
      buildId: buildMeta.buildId,
      extensionVersion: buildMeta.extensionVersion,
      model: null,
      summary: summarizeEvalCases(cases),
      cases,
    };

    const outputPath = resolve(
      process.env.DUOFLOW_COMPACTION_EVAL_OUTPUT ?? "test-results/compaction-eval-latest.json",
    );
    await mkdir(dirname(outputPath), { recursive: true });
    await writeFile(outputPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");

    console.log("\n=== DuoFlow Stage-B Multi-Turn & Context Compaction Eval ===");
    console.log(
      `Version: ${report.extensionVersion} (build=${report.buildId ?? "dev"}) | Pass: ${report.summary.passed}/${report.summary.total} -> ${outputPath}`,
    );
    for (const c of cases) {
      console.log(
        `  [${c.passed ? "PASS" : "FAIL"}] ${c.id} (${c.category}) ${c.elapsedMs}ms — ${JSON.stringify(c.metrics)}${c.error ? ` | ${c.error}` : ""}`,
      );
    }

    expect(cases).toHaveLength(5);
    if (process.env.DUOFLOW_BENCH_STRICT === "1") {
      expect(report.summary.failed).toBe(0);
    }
  });
});
