import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import {
  estimateTextTokens,
  type ModelEvent,
  type ModelProvider,
  type ModelRequest,
  projectModelContext,
  runAgent,
} from "@duoflow/agent-core";
import {
  type CanonicalMessage,
  CanonicalMessageSchema,
  createId,
  ToolDefinitionSchema,
} from "@duoflow/contracts";
import { describe, expect, it } from "vitest";
import { summarizeEvalCases } from "../../../scripts/agent-eval-compare.mjs";
import { readExtensionBuildMeta } from "../../../scripts/eval-env.mjs";
import { createDomSnapshot } from "../src/content/dom-snapshot";
import { createModelMessagePreparer } from "../src/features/agent/providers";
import { browserControlToolNames, CORE_DIRECT_TOOL_NAMES } from "../src/features/agent/tools";
import { DUOFLOW_VERSION } from "../src/version";

function makeMessage(
  conversationId: CanonicalMessage["conversationId"],
  overrides: Partial<CanonicalMessage> & { role: CanonicalMessage["role"]; content: string },
): CanonicalMessage {
  const now = Date.now();
  return CanonicalMessageSchema.parse({
    id: createId("message"),
    conversationId,
    createdAt: now,
    updatedAt: now,
    status: "complete",
    toolCallIds: [],
    artifactIds: [],
    modelArtifactIds: [],
    ...overrides,
  });
}

function sharedPrefixLength(a: string[], b: string[]): number {
  let n = 0;
  while (n < a.length && n < b.length && a[n] === b[n]) n += 1;
  return n;
}

describe("DuoFlow Agent-Core Quantitative Micro-Benchmark (Tier 2)", () => {
  it("runs all micro-benchmarks and writes structured JSON scorecard", async () => {
    const cases: Array<{
      id: string;
      phase: string;
      category: string;
      passed: boolean;
      elapsedMs: number;
      snapshotBytes?: number;
      snapshotTokens?: number;
      toolCalls?: number;
      llmTurns?: number;
      error?: string | null;
      metrics: Record<string, unknown>;
    }> = [];

    // -----------------------------------------------------------------------
    // 1. Prompt Cache Prefix Stability under multi-screenshot browser sessions
    // -----------------------------------------------------------------------
    {
      const started = performance.now();
      const convId = createId("conversation");
      const pngBlob = new Blob([new Uint8Array(1200).fill(7)], { type: "image/png" });
      const artifactMap = new Map<
        string,
        { id: string; kind: "screenshot"; mimeType: string; size: number; blob: Blob }
      >();
      const preparer = createModelMessagePreparer({
        getArtifact: async (id) => artifactMap.get(id),
      });

      const history: CanonicalMessage[] = [
        makeMessage(convId, { role: "system", content: "System instructions for browser agent." }),
        makeMessage(convId, { role: "user", content: "Complete a 10-step browser research task." }),
      ];

      let prevSerialized: string[] | null = null;
      let totalTransitions = 0;
      let stablePrefixTransitions = 0;
      let totalPrefixTokens = 0;
      let cachedPrefixTokens = 0;
      const screenshotTurns = new Set([2, 5, 8, 11, 14, 17]);

      for (let turn = 1; turn <= 18; turn += 1) {
        const callId = createId("tool");
        const isShot = screenshotTurns.has(turn);
        history.push(
          makeMessage(convId, {
            role: "assistant",
            content: "",
            toolCalls: [
              {
                id: callId,
                name: isShot ? "take_screenshot" : "click_element",
                arguments: { idx: turn },
              },
            ],
            toolCallIds: [callId],
          }),
        );
        const modelArtifactIds: CanonicalMessage["modelArtifactIds"] = [];
        if (isShot) {
          const artId = createId("artifact");
          artifactMap.set(artId, {
            id: artId,
            kind: "screenshot",
            mimeType: "image/png",
            size: pngBlob.size,
            blob: pngBlob,
          });
          modelArtifactIds.push(artId);
        }
        history.push(
          makeMessage(convId, {
            role: "tool",
            content: isShot
              ? `Screenshot saved for turn ${turn}`
              : `{"clicked":true,"turn":${turn}}`,
            toolCallIds: [callId],
            modelArtifactIds,
            toolResult: {
              toolCallId: callId,
              name: isShot ? "take_screenshot" : "click_element",
              result: isShot ? `Screenshot saved for turn ${turn}` : `{"clicked":true}`,
              outputTrust: "page",
              status: "completed",
            },
          }),
        );

        const projected = projectModelContext(history, {
          contextWindow: 128_000,
          budgetRatio: 0.8,
        });
        const prepared = await preparer(projected, { signal: new AbortController().signal });
        const serialized = prepared.map((m) => JSON.stringify(m));
        if (prevSerialized !== null) {
          totalTransitions += 1;
          const shared = sharedPrefixLength(prevSerialized, serialized);
          const prevTokenCost = prevSerialized.reduce((s, item) => s + estimateTextTokens(item), 0);
          const sharedTokenCost = prevSerialized
            .slice(0, shared)
            .reduce((s, item) => s + estimateTextTokens(item), 0);
          totalPrefixTokens += prevTokenCost;
          cachedPrefixTokens += sharedTokenCost;
          if (shared === prevSerialized.length) stablePrefixTransitions += 1;
        }
        prevSerialized = serialized;
      }

      const prefixTokenHitRate =
        totalPrefixTokens > 0
          ? Math.round((cachedPrefixTokens / totalPrefixTokens) * 10000) / 10000
          : 1;
      const fullPrefixStabilityRate =
        totalTransitions > 0
          ? Math.round((stablePrefixTransitions / totalTransitions) * 10000) / 10000
          : 1;

      cases.push({
        id: "prompt-cache-screenshot-stability",
        phase: "P0",
        category: "prompt-cache",
        // Target: append-only KV prefix — >= 95% token-weighted reuse & >= 90% full-prefix stability across 18 turns with 6 screenshots
        passed: prefixTokenHitRate >= 0.95 && fullPrefixStabilityRate >= 0.9,
        elapsedMs: Math.round(performance.now() - started),
        error:
          prefixTokenHitRate >= 0.95 && fullPrefixStabilityRate >= 0.9
            ? null
            : `Prompt cache unstable: tokenReuse=${(prefixTokenHitRate * 100).toFixed(1)}% (target >=95%), fullPrefixStability=${(fullPrefixStabilityRate * 100).toFixed(1)}% (${stablePrefixTransitions}/${totalTransitions}, target >=90%)`,
        metrics: {
          prefixTokenHitRate,
          fullPrefixStabilityRate,
          stablePrefixTransitions,
          totalTransitions,
        },
      });
    }

    // -----------------------------------------------------------------------
    // 2. Direct Tool Surface Overhead & Registry Consistency Check
    // -----------------------------------------------------------------------
    {
      const started = performance.now();
      const directToolCount = CORE_DIRECT_TOOL_NAMES.size;
      // Known registered browserControl tools vs CORE_DIRECT_TOOL_NAMES typos
      const mismatchedBrowserControlNames = [...browserControlToolNames].filter(
        (name) => name !== "browser_capture_visible" && !CORE_DIRECT_TOOL_NAMES.has(name),
      );
      const staleCoreAliases = ["browser_tab_create", "browser_tab_close"].filter((name) =>
        CORE_DIRECT_TOOL_NAMES.has(name),
      );
      // Estimate schema token overhead (avg ~135 tokens per JSON-schema tool definition)
      const estimatedToolSchemaTokens = directToolCount * 135;

      cases.push({
        id: "tool-schema-surface-and-consistency",
        phase: "P0",
        category: "tools",
        // Aligned with tool-partition.test.ts upper bound (<= 38 direct core tools)
        passed:
          mismatchedBrowserControlNames.length === 0 &&
          staleCoreAliases.length === 0 &&
          directToolCount <= 38,
        elapsedMs: Math.round(performance.now() - started),
        error:
          staleCoreAliases.length > 0
            ? `Mismatched tool names in CORE_DIRECT_TOOL_NAMES: ${staleCoreAliases.join(", ")} (directToolCount=${directToolCount})`
            : directToolCount > 38
              ? `Direct tool surface too wide: ${directToolCount} tools (~${estimatedToolSchemaTokens} schema tokens/turn)`
              : null,
        metrics: {
          directToolCount,
          estimatedToolSchemaTokens,
          mismatchedBrowserControlNames,
          staleCoreAliases,
        },
      });
    }

    // -----------------------------------------------------------------------
    // 3. Snapshot Token Density, Bottom Modal Recall & Hidden File Input Recall
    // -----------------------------------------------------------------------
    {
      const started = performance.now();
      const prevTitle = document.title;
      const prevBody = document.body.innerHTML;
      const links = Array.from(
        { length: 320 },
        (_, i) => `<a href="https://example.com/item/${i + 1}">Catalog Product Link #${i + 1}</a>`,
      ).join("\n");
      let snapshot: ReturnType<typeof createDomSnapshot>["snapshot"];
      try {
        document.title = "Bench";
        document.body.innerHTML = `
          <nav>${links}</nav>
          <form>
            <label for="hidden-file">Attach Receipt</label>
            <input id="hidden-file" name="receipt" type="file" accept=".pdf,.txt" style="display:none" />
            <select name="country">
              ${Array.from({ length: 25 }, (_, i) => `<option value="c${i}">Country Option ${i + 1}</option>`).join("")}
            </select>
          </form>
          <div role="dialog" aria-label="Checkout Confirm">
            <button id="portal-confirm">Confirm Portal Order</button>
          </div>
        `;

        snapshot = createDomSnapshot(document, "doc_bench_1", 1).snapshot;
      } finally {
        document.title = prevTitle;
        document.body.innerHTML = prevBody;
      }
      // Mirror page-tools.ts wire projection: when reading-order outline is present,
      // `nodes` is omitted from the model-facing observation so density reflects actual model payload.
      const modelPayload =
        typeof snapshot.outline === "string" && snapshot.outline.length > 0
          ? (() => {
              const { nodes: _omitted, ...compact } = snapshot;
              return { ...compact, nodeCount: snapshot.nodes.length };
            })()
          : snapshot;
      const serialized = JSON.stringify(modelPayload);
      const bytes = new TextEncoder().encode(serialized).byteLength;
      const tokens = estimateTextTokens(serialized);
      const bytesPerNode =
        snapshot.nodes.length > 0 ? Math.round(bytes / snapshot.nodes.length) : 0;
      const outlineText = snapshot.outline ?? "";
      const hasBottomModalButton =
        snapshot.nodes.some((n) => n.name.includes("Confirm Portal Order")) &&
        (!outlineText || outlineText.includes("Confirm Portal Order"));
      const hasHiddenFileInput =
        snapshot.nodes.some((n) => n.tag === "input" && n.type === "file") &&
        (!outlineText || outlineText.includes("(file)"));

      cases.push({
        id: "snapshot-density-and-recall",
        phase: "P0",
        category: "perception",
        passed: hasBottomModalButton && hasHiddenFileInput && bytesPerNode <= 75,
        elapsedMs: Math.round(performance.now() - started),
        snapshotBytes: bytes,
        snapshotTokens: tokens,
        error:
          !hasBottomModalButton || !hasHiddenFileInput || bytesPerNode > 75
            ? `hasBottomModalButton=${hasBottomModalButton}, hasHiddenFileInput=${hasHiddenFileInput}, bytesPerNode=${bytesPerNode}`
            : null,
        metrics: {
          nodeCount: snapshot.nodes.length,
          truncated: snapshot.truncated,
          bytesPerNode,
          hasBottomModalButton,
          hasHiddenFileInput,
          usesOutlineWireProjection: Boolean(outlineText),
        },
      });
    }

    // -----------------------------------------------------------------------
    // 4. No-Op Successful Loop Guard Efficiency (runAgent)
    // -----------------------------------------------------------------------
    {
      const started = performance.now();
      const convId = createId("conversation");
      const runId = createId("run");
      let turnIndex = 0;

      const clickDef = ToolDefinitionSchema.parse({
        name: "click_element",
        description: "Click element",
        parameters: { type: "object", properties: { idx: { type: "integer" } }, required: ["idx"] },
        capability: {
          scope: "page",
          effect: "reversible-write",
          risk: "medium",
          executor: "content",
          replay: "reconcile",
          permissions: [],
        },
        runtime: { outputTrust: "page", timeoutMs: 5000, surfaces: ["agent"] },
      });
      const snapDef = ToolDefinitionSchema.parse({
        name: "page_snapshot",
        description: "Snapshot page",
        parameters: { type: "object", properties: {} },
        capability: {
          scope: "page",
          effect: "read",
          risk: "low",
          executor: "content",
          replay: "safe",
          permissions: [],
        },
        runtime: { outputTrust: "page", timeoutMs: 5000, surfaces: ["agent"] },
      });

      const loopingProvider: ModelProvider = {
        profile: {
          id: "bench-loop-provider",
          name: "Bench Loop Provider",
          kind: "openai-compatible",
          baseUrl: "https://bench.example/v1",
          model: "bench-model",
          translationModel: "",
          visionModel: "",
          contextWindow: 128_000,
          maxTurns: 12,
        },
        async *stream(_request: ModelRequest): AsyncIterable<ModelEvent> {
          turnIndex += 1;
          const useClick = turnIndex % 2 === 1;
          yield {
            type: "tool-call",
            id: `loop_${turnIndex}`,
            name: useClick ? "click_element" : "page_snapshot",
            arguments: useClick ? { idx: 1 } : {},
          };
          yield { type: "finish", reason: "tool_calls" };
        },
      };

      const initialMessages: CanonicalMessage[] = [
        makeMessage(convId, { role: "system", content: "You are a browser agent." }),
        makeMessage(convId, { role: "user", content: "Click button 1 until the page changes." }),
      ];

      const result = await runAgent({
        runId,
        provider: loopingProvider,
        messages: initialMessages,
        tools: [clickDef, snapDef],
        maxTurns: 12,
        maxToolCalls: 20,
        signal: new AbortController().signal,
        checkpoint: async () => undefined,
        dispatcher: {
          dispatch: async (call) => ({
            ok: true,
            observation:
              call.name === "click_element"
                ? '{"clicked":true,"verified":"trusted-input-submitted","effect":"none"}'
                : '{"url":"https://example.com","revision":1,"nodes":[{"index":1,"role":"button","name":"Stuck"}]}',
          }),
        },
      });

      // Target: detect identical successful no-op loop and halt explicitly within <= 6 turns
      // (must NOT pass via unrelated crash or generic failure!)
      const explicitLoopGuard =
        result.turns <= 6 &&
        result.status !== "turn-limit" &&
        result.status !== "empty-response" &&
        /loop|no-op|noop|repeat|stuck|空转|重复/iu.test(
          `${result.status} ${result.incompleteReason ?? ""}`,
        );
      cases.push({
        id: "noop-loop-guard-efficiency",
        phase: "P2",
        category: "loop-guard",
        passed: explicitLoopGuard,
        elapsedMs: Math.round(performance.now() - started),
        llmTurns: result.turns,
        toolCalls: result.toolCalls,
        error: explicitLoopGuard
          ? null
          : `No-op loop ran ${result.turns} turns without explicit loop-guard halt (status=${result.status}, reason=${result.incompleteReason ?? "none"})`,
        metrics: {
          turnsBeforeHalt: result.turns,
          status: result.status,
          incompleteReason: result.incompleteReason ?? null,
        },
      });

      // 5. Reverse Positive Guard: progressing multi-step sequence must NOT be halted prematurely
      const progStarted = performance.now();
      let progTurn = 0;
      const progressingProvider: ModelProvider = {
        profile: loopingProvider.profile,
        async *stream(_request: ModelRequest): AsyncIterable<ModelEvent> {
          progTurn += 1;
          if (progTurn <= 6) {
            const useClick = progTurn % 2 === 1;
            yield {
              type: "tool-call",
              id: `prog_${progTurn}`,
              name: useClick ? "click_element" : "page_snapshot",
              arguments: useClick ? { idx: progTurn } : {},
            };
            yield { type: "finish", reason: "tool_calls" };
            return;
          }
          yield { type: "text", delta: "All 6 progressing steps completed." };
          yield { type: "finish", reason: "stop" };
        },
      };
      const progResult = await runAgent({
        runId: createId("run"),
        provider: progressingProvider,
        messages: [
          makeMessage(convId, { role: "system", content: "You are a browser agent." }),
          makeMessage(convId, { role: "user", content: "Advance through 6 wizard steps." }),
        ],
        tools: [clickDef, snapDef],
        maxTurns: 12,
        maxToolCalls: 20,
        signal: new AbortController().signal,
        checkpoint: async () => undefined,
        dispatcher: {
          dispatch: async (call) => ({
            ok: true,
            observation: JSON.stringify({
              tool: call.name,
              revision: progTurn,
              stepCompleted: progTurn,
            }),
          }),
        },
      });
      const progressedCleanly = progResult.status === "completed" && progResult.turns === 7;
      cases.push({
        id: "progressing-loop-not-falsely-halted",
        phase: "P2",
        category: "loop-guard",
        passed: progressedCleanly,
        elapsedMs: Math.round(performance.now() - progStarted),
        llmTurns: progResult.turns,
        toolCalls: progResult.toolCalls,
        error: progressedCleanly
          ? null
          : `Progressing run halted prematurely: status=${progResult.status}, turns=${progResult.turns}`,
        metrics: {
          turns: progResult.turns,
          status: progResult.status,
          incompleteReason: progResult.incompleteReason ?? null,
        },
      });
    }

    const syntheticPrefixMetric = cases.find((c) => c.id === "prompt-cache-screenshot-stability")
      ?.metrics.prefixTokenHitRate;
    const toolSchemaMetric = cases.find((c) => c.id === "tool-schema-surface-and-consistency")
      ?.metrics.estimatedToolSchemaTokens;
    const noOpTurnsMetric = cases.find((c) => c.id === "noop-loop-guard-efficiency")?.metrics
      .turnsBeforeHalt;

    const buildMeta = readExtensionBuildMeta({ fallbackVersion: DUOFLOW_VERSION });
    const report = {
      schemaVersion: 1,
      suite: "agent-core-micro",
      generatedAt: new Date().toISOString(),
      gitSha: buildMeta.gitSha,
      buildId: buildMeta.buildId,
      extensionVersion: DUOFLOW_VERSION,
      model: null,
      summary: summarizeEvalCases(cases, {
        syntheticPrefixHitRate:
          typeof syntheticPrefixMetric === "number" ? syntheticPrefixMetric : null,
        toolSchemaTokens: typeof toolSchemaMetric === "number" ? toolSchemaMetric : null,
        noOpLoopTurns: typeof noOpTurnsMetric === "number" ? noOpTurnsMetric : null,
      }),
      cases,
    };

    const outputPath = resolve(
      process.env.DUOFLOW_EVAL_MICRO_OUTPUT ?? "test-results/agent-micro-latest.json",
    );
    await mkdir(dirname(outputPath), { recursive: true });
    await writeFile(outputPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");

    console.log("\n=== DuoFlow Tier-2 Agent-Core Micro-Benchmark ===");
    console.log(`Version: ${report.extensionVersion} (${report.gitSha}) -> ${outputPath}`);
    for (const c of cases) {
      console.log(
        `  [${c.passed ? "PASS" : "FAIL"}] ${c.id} (${c.phase}) — ${JSON.stringify(c.metrics)}${c.error ? ` | ${c.error}` : ""}`,
      );
    }

    expect(cases.length).toBe(5);
    if (process.env.DUOFLOW_BENCH_STRICT === "1") {
      expect(report.summary.failed).toBe(0);
    }
  });
});
