import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import type { AgentRun, AgentSessionSnapshot, SettingsSnapshot } from "@duoflow/contracts";
import { readExtensionBuildMeta } from "../../../scripts/eval-env.mjs";
import {
  countRepeatedNoOpPairs,
  loadTrajectory,
  redactTrajectoryText,
} from "../../../scripts/trajectory-eval-adapter.mjs";
import { DUOFLOW_VERSION } from "../src/version";
import { type ExtensionHarness, expect, test, trustedRpc } from "./fixtures/extension";

const finishedStatuses = new Set(["completed", "failed", "aborted", "uncertain"]);

function providerConfig() {
  const baseUrl = process.env.DUOFLOW_EVAL_BASE_URL?.trim();
  const model = process.env.DUOFLOW_EVAL_MODEL?.trim();
  const apiKey = process.env.DUOFLOW_EVAL_API_KEY?.trim();
  if (!baseUrl || !model || !apiKey) {
    throw new Error("Set DUOFLOW_EVAL_BASE_URL, DUOFLOW_EVAL_MODEL, and DUOFLOW_EVAL_API_KEY");
  }
  return { baseUrl: baseUrl.replace(/\/+$/u, ""), model, apiKey };
}

async function configureLiveProfile(
  extension: ExtensionHarness,
  provider: ReturnType<typeof providerConfig>,
  executionMode: "read_only" | "autonomous",
) {
  const options = await extension.openExtensionPage("options.html");
  try {
    await trustedRpc(options, "settings.provider.save", {
      profile: {
        id: "trajectory-eval",
        name: "Trajectory Live Eval",
        kind: "openai-compatible",
        maxTurns: 16,
        ...provider,
      },
    });
    const settings = (await trustedRpc(options, "settings.get", {})) as SettingsSnapshot;
    const anySearchKey = process.env.ANYSEARCH_API_KEY?.trim();
    if (anySearchKey) {
      await trustedRpc(options, "settings.services.save", {
        settings: {
          ...settings.services,
          search: {
            ...settings.services.search,
            provider: "anysearch",
            apiKey: anySearchKey,
            apiKeys: { ...settings.services.search.apiKeys, anysearch: anySearchKey },
          },
        },
      });
    }
    await trustedRpc(options, "settings.agent.save", {
      settings: {
        ...settings.agent,
        executionMode,
        fullAccessEnabled: executionMode === "autonomous",
        autoSteering: false,
      },
    });
  } finally {
    await options.close();
  }
}

async function findTabIdByUrl(extension: ExtensionHarness, url: string): Promise<number> {
  const worker = await extension.worker();
  const tabId = await worker.evaluate(async (targetUrl) => {
    const tabs = await chrome.tabs.query({});
    const exact = tabs.find((tab) => tab.url === targetUrl);
    if (exact?.id !== undefined) return exact.id;
    const targetHost = new URL(targetUrl).host;
    return tabs.find((tab) => {
      try {
        return tab.url ? new URL(tab.url).host === targetHost : false;
      } catch {
        return false;
      }
    })?.id;
  }, url);
  if (typeof tabId !== "number") {
    throw new Error(`Could not resolve Chrome tabId for ${url}`);
  }
  return tabId;
}

test("replays a production DuoFlow trajectory in real Chromium with pinned userTurns", async ({
  extension,
}) => {
  const inputPath = process.env.DUOFLOW_TRAJECTORY_INPUT?.trim();
  if (!inputPath) {
    throw new Error("Set DUOFLOW_TRAJECTORY_INPUT=/path/to/trajectory.json");
  }
  const outputPath = resolve(
    process.env.DUOFLOW_TRAJECTORY_OUTPUT?.trim() ??
      `test-results/trajectory-live-candidate-${Date.now()}.json`,
  );
  const executionMode =
    process.env.DUOFLOW_TRAJECTORY_EXEC_MODE === "autonomous" ? "autonomous" : "read_only";

  const provider = providerConfig();
  const baseline = await loadTrajectory(inputPath);
  const allowUnsafeLive = process.env.DUOFLOW_TRAJECTORY_ALLOW_UNSAFE_LIVE === "1";

  // Safety guard: refuse live browser replay on trajectories classified as `offline` (auth/write risk)
  // unless explicitly overridden for an isolated local test fixture.
  if (baseline.replayMode !== "live" && !allowUnsafeLive) {
    throw new Error(
      `Refusing Live Browser Replay for '${baseline.id}' because adapter inferred replayMode='${baseline.replayMode}'. Use offline replay or set DUOFLOW_TRAJECTORY_ALLOW_UNSAFE_LIVE=1 on an isolated fixture.`,
    );
  }

  const targetUrl = process.env.DUOFLOW_TRAJECTORY_ORIGIN?.trim() || baseline.origin;
  if (!targetUrl) {
    throw new Error(
      `Trajectory '${baseline.id}' has no origin URL; pass DUOFLOW_TRAJECTORY_ORIGIN or run offline replay instead.`,
    );
  }
  if (baseline.userTurns.length === 0) {
    throw new Error(`Trajectory '${baseline.id}' has 0 user turns to replay.`);
  }

  await configureLiveProfile(extension, provider, executionMode);
  await extension.page.goto(targetUrl, { waitUntil: "domcontentloaded" });
  await extension.page.bringToFront();
  const targetTabId = await findTabIdByUrl(extension, targetUrl);

  const controlPage = await extension.openExtensionPage("sidepanel.html");
  let runId: string | undefined;
  const turnOutcomes: Array<{
    userTurnIndex: number;
    status: string;
    elapsedMs: number;
    url: string | null;
  }> = [];
  const startedAt = performance.now();

  try {
    for (let idx = 0; idx < baseline.userTurns.length; idx += 1) {
      const userTurn = baseline.userTurns[idx];
      if (!userTurn) continue;
      const turnStart = performance.now();
      const started = (await trustedRpc(controlPage, "agent.start", {
        prompt: userTurn.content,
        targetTabId,
        ...(runId ? { runId } : {}),
      })) as { run: { id: string } };
      runId = started.run.id;

      let turnStatus = "unknown";
      let turnUrl: string | null = null;
      await expect
        .poll(
          async () => {
            const runs = await extension.rpc<AgentRun[]>("run.list", {});
            const current = runs.find((r) => r.id === runId);
            if (!current) return false;
            const pending = await extension
              .rpc<unknown>("agent.approval.get", { runId })
              .catch(() => null);
            if (pending && executionMode === "autonomous") {
              await extension
                .rpc("agent.approval.resolve", { runId, decision: "approve" })
                .catch(() => {});
            }
            if (finishedStatuses.has(current.status)) {
              turnStatus = current.status;
              turnUrl = current.target?.url ?? null;
              return true;
            }
            return false;
          },
          { timeout: 120_000, intervals: [250, 500, 1000] },
        )
        .toBe(true);

      turnOutcomes.push({
        userTurnIndex: idx,
        status: turnStatus,
        elapsedMs: Math.round(performance.now() - turnStart),
        url: turnUrl,
      });

      // Stop replaying further turns if a turn failed/aborted so failure isn't masked
      if (turnStatus !== "completed") break;
    }

    const durationMs = Math.round(performance.now() - startedAt);
    // Use registered RPC `agent.get` (NOT unregistered `agent.snapshot`)
    const snapshot = runId
      ? await extension.rpc<AgentSessionSnapshot>("agent.get", { runId })
      : null;
    const storedTools = runId ? (await extension.toolCalls()).filter((t) => t.runId === runId) : [];

    const messages = snapshot?.messages ?? [];
    const assistantTurns = messages
      .filter((m) => m.role === "assistant")
      .map((m, index) => ({
        index,
        content: redactTrajectoryText(m.content),
        reasoning: redactTrajectoryText(m.reasoning ?? ""),
        toolCalls: (m.toolCalls ?? []).map((tc) => ({
          id: tc.id,
          name: tc.name,
          arguments: tc.arguments,
        })),
        createdAt: m.createdAt,
      }));

    const toolEvents = storedTools.map((t) => ({
      callId: t.id,
      name: t.name,
      arguments: {},
      result: redactTrajectoryText(t.observation ?? ""),
      status: t.status,
      durationMs: null,
      errors: t.status === "failed" || t.status === "error" ? [t.observation ?? "failed"] : [],
    }));

    let inputTokens = 0;
    let outputTokens = 0;
    let cacheReadTokens = 0;
    let hasUsage = false;
    let hasCache = false;
    for (const m of messages) {
      if (m.role !== "assistant" || !m.usage) continue;
      if (typeof m.usage.inputTotal === "number") {
        inputTokens += m.usage.inputTotal;
        hasUsage = true;
      }
      if (typeof m.usage.outputTotal === "number") {
        outputTokens += m.usage.outputTotal;
        hasUsage = true;
      }
      if (typeof m.usage.cacheRead === "number") {
        cacheReadTokens += m.usage.cacheRead;
        hasCache = true;
      }
    }

    const toolErrors = toolEvents.filter(
      (t) => t.status === "failed" || t.status === "error" || t.errors.length > 0,
    ).length;

    const firstFailedTurn = turnOutcomes.find((t) => t.status !== "completed");
    const overallRunStatus =
      turnOutcomes.length === baseline.userTurns.length && !firstFailedTurn
        ? "completed"
        : (firstFailedTurn?.status ?? "failed");
    const buildMeta = readExtensionBuildMeta({ fallbackVersion: DUOFLOW_VERSION });

    const candidate = {
      schemaVersion: 1,
      kind: "duoflow-normalized-trajectory",
      id: baseline.id,
      sourceFormat: baseline.sourceFormat,
      title: baseline.title,
      origin: targetUrl,
      replayMode: "live",
      extensionVersion: buildMeta.extensionVersion,
      buildId: buildMeta.buildId,
      model: provider.model,
      userTurns: baseline.userTurns,
      assistantTurns,
      toolEvents,
      telemetry: {
        runStatus: overallRunStatus,
        taskOutcome: "not_evaluated",
        durationMs,
        modelWorkMs: null,
        modelCalls: assistantTurns.length,
        toolCalls: toolEvents.length,
        toolErrors,
        toolErrorRate:
          toolEvents.length > 0 ? Math.round((toolErrors / toolEvents.length) * 10000) / 10000 : 0,
        repeatedNoOpPairs: countRepeatedNoOpPairs(toolEvents),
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
        replayEngine: "live-chromium-extension",
        executionMode,
        completedUserTurns: turnOutcomes.filter((t) => t.status === "completed").length,
        expectedUserTurns: baseline.userTurns.length,
        turnOutcomes,
      },
    };

    await mkdir(dirname(outputPath), { recursive: true });
    await writeFile(outputPath, `${JSON.stringify(candidate, null, 2)}\n`, "utf8");

    console.log(
      `\nLive trajectory replay complete: ${candidate.id} -> ${outputPath} (runStatus=${overallRunStatus}, turns=${turnOutcomes.length}/${baseline.userTurns.length}, build=${buildMeta.buildId ?? "dev"}, durationMs=${durationMs}, tools=${toolEvents.length})`,
    );

    // Always write the honest candidate JSON first, THEN fail exit code unless explicitly allowed
    if (process.env.DUOFLOW_TRAJECTORY_ALLOW_FAILED !== "1") {
      expect(
        overallRunStatus,
        `Live trajectory replay ended with runStatus=${overallRunStatus} (completed ${turnOutcomes.filter((t) => t.status === "completed").length}/${baseline.userTurns.length} turns); set DUOFLOW_TRAJECTORY_ALLOW_FAILED=1 to export failed candidates without failing exit code`,
      ).toBe("completed");
    }
  } finally {
    await controlPage.close().catch(() => {});
  }
});
