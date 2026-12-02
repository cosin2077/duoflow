import { mkdir, stat, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { estimateTextTokens, projectModelContext } from "@duoflow/agent-core";
import { type CanonicalMessage, CanonicalMessageSchema, createId } from "@duoflow/contracts";
import { describe, expect, it } from "vitest";
import { summarizeEvalCases } from "../../../scripts/agent-eval-compare.mjs";
import { readExtensionBuildMeta } from "../../../scripts/eval-env.mjs";
import {
  discoverTrajectories,
  loadTrajectory,
  type NormalizedTrajectory,
} from "../../../scripts/trajectory-eval-adapter.mjs";
import { createModelMessagePreparer } from "../src/features/agent/providers";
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

function sharedPrefixLength(prev: readonly string[], next: readonly string[]): number {
  const limit = Math.min(prev.length, next.length);
  let i = 0;
  while (i < limit && prev[i] === next[i]) i += 1;
  return i;
}

/**
 * Re-projects a production trajectory through DuoFlow's current `projectModelContext` +
 * `createModelMessagePreparer` respecting recorded run/call boundaries.
 *
 * Important scope note:
 * - Measures synthetic prefix stability of DuoFlow's current message preparer over the
 *   recorded turn sequence.
 * - Historical anomalies (`repeatedNoOpPairs`, `baselineToolErrors`, `recordingComplete`)
 *   are recorded strictly as informational tags and do NOT force permanent FAIL.
 */
async function evaluateTrajectoryCounterfactual(traj: NormalizedTrajectory) {
  const started = performance.now();
  const convId = createId("conversation");
  const pngBlob = new Blob([new Uint8Array(1200).fill(9)], { type: "image/png" });
  const artifactMap = new Map<
    string,
    { id: string; kind: "screenshot"; mimeType: string; size: number; blob: Blob }
  >();
  const preparer = createModelMessagePreparer({
    getArtifact: async (id) => artifactMap.get(id),
  });

  const history: CanonicalMessage[] = [
    makeMessage(convId, {
      role: "system",
      content: `You are DuoFlow browser assistant operating on ${traj.origin ?? "the active page"}.`,
    }),
  ];

  let prevSerialized: string[] | null = null;
  let totalTransitions = 0;
  let stablePrefixTransitions = 0;
  let totalPrefixTokens = 0;
  let cachedPrefixTokens = 0;
  let maxProjectedTokens = 0;

  const measureTurn = async () => {
    const projected = projectModelContext(history, {
      contextWindow: 128_000,
      budgetRatio: 0.8,
    });
    const prepared = await preparer(projected, { signal: new AbortController().signal });
    const serialized = prepared.map((m) => JSON.stringify(m));
    const currentTokens = serialized.reduce((s, item) => s + estimateTextTokens(item), 0);
    if (currentTokens > maxProjectedTokens) maxProjectedTokens = currentTokens;

    if (prevSerialized !== null) {
      totalTransitions += 1;
      const shared = sharedPrefixLength(prevSerialized, serialized);
      const prevTokens = prevSerialized.reduce((s, item) => s + estimateTextTokens(item), 0);
      const sharedTokens = prevSerialized
        .slice(0, shared)
        .reduce((s, item) => s + estimateTextTokens(item), 0);
      totalPrefixTokens += prevTokens;
      cachedPrefixTokens += sharedTokens;
      if (shared === prevSerialized.length) stablePrefixTransitions += 1;
    }
    prevSerialized = serialized;
  };

  // Group events by recorded runIndex when available so recorded call boundaries are preserved
  const toolByCallId = new Map(traj.toolEvents.map((ev) => [ev.callId, ev]));
  const consumedToolIds = new Set<string>();
  const runIndices = [
    ...new Set([
      ...traj.userTurns.map((u) => u.runIndex ?? 0),
      ...traj.assistantTurns.map((a) => (a as { runIndex?: number }).runIndex ?? 0),
    ]),
  ].sort((a, b) => a - b);

  for (const rIdx of runIndices) {
    const runUsers = traj.userTurns.filter((u) => (u.runIndex ?? 0) === rIdx);
    const runAssistants = traj.assistantTurns.filter(
      (a) => ((a as { runIndex?: number }).runIndex ?? 0) === rIdx,
    );

    for (const userTurn of runUsers) {
      history.push(makeMessage(convId, { role: "user", content: userTurn.content }));
      await measureTurn();
    }

    for (const aTurn of runAssistants) {
      if (aTurn.toolCalls.length > 0) {
        const mappedCalls = aTurn.toolCalls.map((tc) => ({
          id: createId("tool"),
          origId: tc.id,
          name: tc.name,
          arguments:
            tc.arguments && typeof tc.arguments === "object" && !Array.isArray(tc.arguments)
              ? (tc.arguments as Record<string, unknown>)
              : {},
        }));
        history.push(
          makeMessage(convId, {
            role: "assistant",
            content: aTurn.content,
            toolCalls: mappedCalls.map(({ id, name, arguments: args }) => ({
              id,
              name,
              arguments: args,
            })),
            toolCallIds: mappedCalls.map((c) => c.id),
          }),
        );
        for (const call of mappedCalls) {
          const ev = call.origId ? toolByCallId.get(call.origId) : undefined;
          if (ev) consumedToolIds.add(ev.callId);
          const isShot = call.name.includes("screenshot");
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
          const obsText =
            typeof ev?.result === "string" ? ev.result : JSON.stringify(ev?.result ?? { ok: true });
          history.push(
            makeMessage(convId, {
              role: "tool",
              content: obsText,
              toolCallIds: [call.id],
              modelArtifactIds,
              toolResult: {
                toolCallId: call.id,
                name: call.name,
                result: obsText,
                outputTrust: "page",
                status: ev?.status === "error" || ev?.status === "failed" ? "failed" : "completed",
              },
            }),
          );
        }
        await measureTurn();
      } else if (aTurn.content) {
        history.push(makeMessage(convId, { role: "assistant", content: aTurn.content }));
        await measureTurn();
      }
    }
  }

  // Include any unlinked tool events recorded outside assistant toolCall arrays
  for (const ev of traj.toolEvents) {
    if (consumedToolIds.has(ev.callId)) continue;
    const callId = createId("tool");
    const isShot = ev.name.includes("screenshot");
    history.push(
      makeMessage(convId, {
        role: "assistant",
        content: "",
        toolCalls: [
          {
            id: callId,
            name: ev.name,
            arguments:
              ev.arguments && typeof ev.arguments === "object" && !Array.isArray(ev.arguments)
                ? (ev.arguments as Record<string, unknown>)
                : {},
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
    const obsText =
      typeof ev.result === "string" ? ev.result : JSON.stringify(ev.result ?? { ok: true });
    history.push(
      makeMessage(convId, {
        role: "tool",
        content: obsText,
        toolCallIds: [callId],
        modelArtifactIds,
        toolResult: {
          toolCallId: callId,
          name: ev.name,
          result: obsText,
          outputTrust: "page",
          status: ev.status === "error" || ev.status === "failed" ? "failed" : "completed",
        },
      }),
    );
    await measureTurn();
  }

  const syntheticPrefixHitRate =
    totalPrefixTokens > 0
      ? Math.round((cachedPrefixTokens / totalPrefixTokens) * 10000) / 10000
      : 1;
  const fullPrefixStabilityRate =
    totalTransitions > 0
      ? Math.round((stablePrefixTransitions / totalTransitions) * 10000) / 10000
      : 1;

  // Evaluate ONLY the current preparer's prefix stability — historical anomalies are recorded as tags,
  // never permanently failing the case!
  const passed = syntheticPrefixHitRate >= 0.95 && fullPrefixStabilityRate >= 0.9;

  return {
    id: `traj:${traj.id}`,
    phase: "PROD",
    category: traj.replayMode,
    passed,
    elapsedMs: Math.round(performance.now() - started),
    snapshotBytes: null,
    snapshotTokens: maxProjectedTokens,
    toolCalls: traj.telemetry.toolCalls,
    llmTurns: traj.telemetry.modelCalls,
    error: passed
      ? null
      : `Preparer prefix unstable: syntheticPrefixHit=${(syntheticPrefixHitRate * 100).toFixed(1)}%, fullPrefixStability=${(fullPrefixStabilityRate * 100).toFixed(1)}%`,
    metrics: {
      reconstructedInput: true,
      sourceFormat: traj.sourceFormat,
      replayMode: traj.replayMode,
      userTurnCount: traj.userTurns.length,
      syntheticPrefixHitRate,
      fullPrefixStabilityRate,
      stablePrefixTransitions,
      totalTransitions,
      maxProjectedTokens,
      historicalAnomalies: {
        baselineToolErrorRate: traj.telemetry.toolErrorRate,
        baselineRepeatedNoOpPairs: traj.telemetry.repeatedNoOpPairs,
        recordingComplete: traj.metadata?.recordingComplete ?? null,
      },
    },
  };
}

describe("DuoFlow Tier-4 Production Trajectory Static Counterfactual Re-projection", () => {
  it("re-projects discovered trajectories and writes schemaVersion 1 scorecard", async () => {
    const targetInput = resolve(
      process.env.DUOFLOW_TRAJECTORY_INPUT ?? "../../docs/evals/sample-trajectories",
    );
    const info = await stat(targetInput);
    const trajectories = info.isDirectory()
      ? await discoverTrajectories(targetInput)
      : [await loadTrajectory(targetInput)];

    expect(trajectories.length).toBeGreaterThan(0);

    const cases = [];
    for (const traj of trajectories) {
      cases.push(await evaluateTrajectoryCounterfactual(traj));
    }

    const avgPrefixHit =
      cases.reduce((sum, c) => sum + Number(c.metrics.syntheticPrefixHitRate ?? 0), 0) /
      cases.length;

    const buildMeta = readExtensionBuildMeta({ fallbackVersion: DUOFLOW_VERSION });
    const report = {
      schemaVersion: 1,
      suite: "trajectory-counterfactual",
      generatedAt: new Date().toISOString(),
      gitSha: buildMeta.gitSha,
      buildId: buildMeta.buildId,
      extensionVersion: buildMeta.extensionVersion,
      model: null,
      summary: summarizeEvalCases(cases, {
        syntheticPrefixHitRate: Math.round(avgPrefixHit * 10000) / 10000,
      }),
      cases,
    };

    const outputPath = resolve(
      process.env.DUOFLOW_TRAJECTORY_STATIC_OUTPUT ?? "test-results/trajectory-static-latest.json",
    );
    await mkdir(dirname(outputPath), { recursive: true });
    await writeFile(outputPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");

    console.log("\n=== DuoFlow Tier-4 Trajectory Counterfactual Re-projection ===");
    console.log(`Input: ${targetInput} (${trajectories.length} trajectories) -> ${outputPath}`);
    for (const c of cases) {
      console.log(
        `  [${c.passed ? "PASS" : "FAIL"}] ${c.id} (${c.category}) — prefixHit=${(Number(c.metrics.syntheticPrefixHitRate) * 100).toFixed(1)}%, fullStable=${(Number(c.metrics.fullPrefixStabilityRate) * 100).toFixed(1)}%, maxTok=${c.metrics.maxProjectedTokens}`,
      );
    }

    expect(cases.length).toBe(trajectories.length);
  });
});
