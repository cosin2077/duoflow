import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import {
  type ModelEvent,
  type ModelProvider,
  type ModelRequest,
  OpenAiCompatibleProvider,
  runAgent,
} from "@duoflow/agent-core";
import {
  type CanonicalMessage,
  CanonicalMessageSchema,
  createId,
  ToolDefinitionSchema,
} from "@duoflow/contracts";
import { describe, expect, it } from "vitest";
import { loadLocalEvalEnv, readExtensionBuildMeta } from "../../../scripts/eval-env.mjs";
import {
  countRepeatedNoOpPairs,
  loadTrajectory,
  redactTrajectoryText,
  redactTrajectoryValue,
} from "../../../scripts/trajectory-eval-adapter.mjs";
import { createRecordedWorldCache } from "../../../scripts/trajectory-replay-offline.mjs";
import { createModelMessagePreparer } from "../src/features/agent/providers";
import { CORE_DIRECT_TOOL_NAMES } from "../src/features/agent/tools";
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
    ...overrides,
  });
}

function buildDuoFlowToolDefinitions(extraNames: readonly string[]) {
  const names = new Set([...CORE_DIRECT_TOOL_NAMES, ...extraNames]);
  return [...names].map((name) =>
    ToolDefinitionSchema.parse({
      name,
      description: `DuoFlow tool '${name}' in Recorded-World Offline Replay`,
      parameters: { type: "object", properties: {}, additionalProperties: true },
      capability: {
        scope: "page",
        effect:
          name.startsWith("page_") || name.startsWith("get_") || name.startsWith("take_")
            ? "read"
            : "reversible-write",
        risk: "low",
        executor: "content",
        replay: "reconcile",
        permissions: [],
      },
      runtime: { outputTrust: "page", timeoutMs: 10_000, surfaces: ["agent"] },
    }),
  );
}

describe("DuoFlow Tier-4 Real-runAgent Offline Recorded-World Replay", () => {
  it("runs production trajectory through real runAgent + createModelMessagePreparer + strict world cache", async () => {
    loadLocalEvalEnv();
    const inputPath = resolve(
      process.env.DUOFLOW_TRAJECTORY_INPUT ??
        "../../docs/evals/sample-trajectories/sample-prod-report.json",
    );
    const outputPath = resolve(
      process.env.DUOFLOW_TRAJECTORY_OUTPUT ?? "test-results/trajectory-offline-candidate.json",
    );
    const dryRun =
      process.env.DUOFLOW_TRAJECTORY_DRY_RUN === "1" ||
      !process.env.DUOFLOW_EVAL_BASE_URL ||
      !process.env.DUOFLOW_EVAL_MODEL ||
      !process.env.DUOFLOW_EVAL_API_KEY;

    const baseline = await loadTrajectory(inputPath);
    const world = createRecordedWorldCache(baseline.toolEvents);
    const tools = buildDuoFlowToolDefinitions(baseline.toolEvents.map((e) => e.name));
    const convId = createId("conversation");
    const preparer = createModelMessagePreparer({
      getArtifact: async () => undefined,
    });

    // Pre-redact all pinned userTurns BEFORE any model request
    const sanitizedUserTurns = baseline.userTurns.map((u) => ({
      ...u,
      content: redactTrajectoryText(u.content),
    }));

    let dryCursor = 0;
    const provider: ModelProvider = dryRun
      ? {
          profile: {
            id: "offline-dry-run",
            name: "Offline Dry-Run",
            kind: "openai-compatible",
            baseUrl: "https://dryrun.example/v1",
            model: "dry-run",
            translationModel: "",
            visionModel: "",
            contextWindow: 128_000,
            maxTurns: 16,
          },
          async *stream(_request: ModelRequest): AsyncIterable<ModelEvent> {
            if (dryCursor < baseline.toolEvents.length) {
              const ev = baseline.toolEvents[dryCursor++];
              if (ev) {
                yield {
                  type: "tool-call",
                  id: createId("tool"),
                  name: ev.name,
                  arguments:
                    ev.arguments && typeof ev.arguments === "object" && !Array.isArray(ev.arguments)
                      ? (redactTrajectoryValue(ev.arguments) as Record<string, unknown>)
                      : {},
                };
                yield { type: "finish", reason: "tool_calls" };
                return;
              }
            }
            const finalContent = redactTrajectoryText(
              baseline.assistantTurns.at(-1)?.content ?? "Offline runAgent replay completed.",
            );
            yield { type: "text", delta: finalContent };
            yield { type: "finish", reason: "stop" };
          },
        }
      : new OpenAiCompatibleProvider({
          id: "offline-real-provider",
          name: "Offline Real Provider",
          kind: "openai-compatible",
          baseUrl: process.env.DUOFLOW_EVAL_BASE_URL,
          model: process.env.DUOFLOW_EVAL_MODEL,
          apiKey: process.env.DUOFLOW_EVAL_API_KEY,
          translationModel: "",
          visionModel: "",
          contextWindow: 128_000,
          maxTurns: 16,
        });

    const transcript: CanonicalMessage[] = [
      makeMessage(convId, {
        role: "system",
        content: [
          "You are DuoFlow browser assistant operating in a Recorded-World Offline Evaluation.",
          `Target origin: ${redactTrajectoryText(baseline.origin ?? "unknown")}.`,
          "If a tool returns UNRECORDED_PATH, do NOT claim success; stop and explain the unrecorded path.",
        ].join("\n"),
      }),
    ];

    const recordedToolEvents: Array<{
      callId: string;
      name: string;
      arguments: unknown;
      result: string;
      status: string;
      durationMs: number;
      errors: string[];
      matchType: string;
      unevaluable: boolean;
    }> = [];
    const assistantTurns: Array<{
      index: number;
      content: string;
      reasoning: string;
      toolCalls: Array<{ id: string | null; name: string; arguments: unknown }>;
      createdAt: number;
    }> = [];

    let totalTurns = 0;
    let inputTokens = 0;
    let outputTokens = 0;
    let cacheReadTokens = 0;
    let hasUsage = false;
    let hasCache = false;
    let lastStatus = "unknown";
    const startedAt = performance.now();

    for (const userTurn of sanitizedUserTurns) {
      transcript.push(makeMessage(convId, { role: "user", content: userTurn.content }));
      const result = await runAgent({
        runId: createId("run"),
        provider,
        messages: transcript,
        tools,
        maxTurns: 12,
        maxToolCalls: 24,
        prepareMessages: async (msgs, ctx) => preparer(msgs, ctx),
        signal: new AbortController().signal,
        checkpoint: async (cp) => {
          if (cp.type === "assistant") {
            transcript.push(cp.message);
            assistantTurns.push({
              index: assistantTurns.length,
              content: redactTrajectoryText(cp.message.content),
              reasoning: redactTrajectoryText(cp.message.reasoning ?? ""),
              toolCalls: (cp.message.toolCalls ?? []).map((tc) => ({
                id: tc.id,
                name: tc.name,
                arguments: redactTrajectoryValue(tc.arguments),
              })),
              createdAt: cp.message.createdAt,
            });
            if (cp.usage) {
              if (typeof cp.usage.inputTokens === "number") {
                inputTokens += cp.usage.inputTokens;
                hasUsage = true;
              }
              if (typeof cp.usage.outputTokens === "number") {
                outputTokens += cp.usage.outputTokens;
                hasUsage = true;
              }
              if (typeof cp.usage.cacheReadTokens === "number") {
                cacheReadTokens += cp.usage.cacheReadTokens;
                hasCache = true;
              }
            }
          } else if (cp.type === "tool-result") {
            transcript.push(cp.message);
          }
        },
        dispatcher: {
          dispatch: async (call) => {
            const hit = world.match(call.name, call.arguments);
            recordedToolEvents.push({
              callId: call.id,
              name: call.name,
              arguments: redactTrajectoryValue(call.arguments),
              result: hit.observation,
              status: hit.status,
              durationMs: 0,
              errors: hit.errors,
              matchType: hit.matchType,
              unevaluable: hit.unevaluable,
            });
            return {
              ok: hit.matched && hit.status !== "error" && hit.status !== "failed",
              observation: hit.observation,
              ...(hit.unevaluable
                ? { error: { code: "UNRECORDED_PATH", message: hit.observation } }
                : {}),
            };
          },
        },
      });
      totalTurns += result.turns;
      lastStatus = result.status;
    }

    const durationMs = Math.round(performance.now() - startedAt);
    const worldStats = world.stats();
    const toolErrors = recordedToolEvents.filter(
      (t) => t.status === "error" || t.status === "failed" || t.errors.length > 0,
    ).length;
    const runStatus = worldStats.unrecordedHits > 0 ? "uncertain" : lastStatus;
    const buildMeta = readExtensionBuildMeta({ fallbackVersion: DUOFLOW_VERSION });

    const candidate = {
      schemaVersion: 1,
      kind: "duoflow-normalized-trajectory",
      id: baseline.id,
      sourceFormat: baseline.sourceFormat,
      title: baseline.title,
      origin: baseline.origin,
      replayMode: "offline",
      extensionVersion: buildMeta.extensionVersion,
      buildId: buildMeta.buildId,
      model: dryRun ? "dry-run" : (process.env.DUOFLOW_EVAL_MODEL ?? null),
      userTurns: sanitizedUserTurns,
      assistantTurns,
      toolEvents: recordedToolEvents,
      telemetry: {
        runStatus,
        taskOutcome: "not_evaluated",
        durationMs,
        modelWorkMs: durationMs,
        modelCalls: totalTurns,
        toolCalls: recordedToolEvents.length,
        toolErrors,
        toolErrorRate:
          recordedToolEvents.length > 0
            ? Math.round((toolErrors / recordedToolEvents.length) * 10000) / 10000
            : 0,
        repeatedNoOpPairs: countRepeatedNoOpPairs(recordedToolEvents),
        inputTokens: hasUsage ? inputTokens : null,
        outputTokens: hasUsage ? outputTokens : null,
        cacheReadTokens: hasCache ? cacheReadTokens : null,
        totalTokens: hasUsage ? inputTokens + outputTokens : null,
        promptCacheHitRate:
          hasUsage && inputTokens > 0 && hasCache
            ? Math.round((cacheReadTokens / inputTokens) * 10000) / 10000
            : null,
      },
      metadata: {
        ...baseline.metadata,
        replayEngine: "duoflow-run-agent-offline-recorded-world",
        preRedacted: true,
        evidenceGrade: worldStats.evidenceGrade,
        worldCacheStats: worldStats,
      },
    };

    await mkdir(dirname(outputPath), { recursive: true });
    await writeFile(outputPath, `${JSON.stringify(candidate, null, 2)}\n`, "utf8");
    console.log(
      `\nReal runAgent offline replay complete: ${candidate.id} -> ${outputPath} (runStatus=${runStatus}, grade=${worldStats.evidenceGrade}, build=${buildMeta.buildId ?? "dev"}, turns=${totalTurns}, tools=${recordedToolEvents.length})`,
    );

    expect(candidate.userTurns.length).toBe(baseline.userTurns.length);
  });
});
