import type { AgentRun, AgentSessionSnapshot, SettingsSnapshot } from "@duoflow/contracts";
import { readExtensionBuildMeta } from "../../../scripts/eval-env.mjs";
import {
  LIVE_STREAM_EVAL_CASES,
  startLiveStreamEvalServer,
} from "../../../scripts/live-stream-eval-fixture.mjs";
import type { ManualLiveStateSnapshot } from "../src/features/vision-stream/manual-live-session";
import { DUOFLOW_VERSION } from "../src/version";
import { type ExtensionHarness, expect, test, trustedRpc } from "./fixtures/extension";

type EvalExecutionMode = "live" | "normal";

const FINISHED_STATUSES = new Set(["completed", "failed", "aborted", "uncertain", "paused"]);
const DEFAULT_CONVERSATION_TITLES = new Set([
  "",
  "新对话",
  "新建会话",
  "new chat",
  "new conversation",
  "untitled",
]);

function parseBoolEnv(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined) return fallback;
  const normalized = value.trim().toLowerCase();
  if (["1", "true", "yes", "on"].includes(normalized)) return true;
  if (["0", "false", "no", "off"].includes(normalized)) return false;
  return fallback;
}

function resolveRequestedModes(): EvalExecutionMode[] {
  const modeEnv = process.env.DUOFLOW_EVAL_LIVE_MODE?.trim().toLowerCase();
  if (modeEnv === "both") return ["normal", "live"];
  if (modeEnv === "normal") return ["normal"];
  if (modeEnv === "live") {
    return parseBoolEnv(process.env.DUOFLOW_EVAL_LIVE_STREAM, true) ? ["live"] : [];
  }
  const runLive = parseBoolEnv(process.env.DUOFLOW_EVAL_LIVE_STREAM, true);
  return runLive ? ["live"] : ["normal"];
}

function resolveSelectedCases() {
  const raw = process.env.DUOFLOW_EVAL_LIVE_CASES?.trim();
  if (raw) {
    const requested = new Set(
      raw
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
    );
    return LIVE_STREAM_EVAL_CASES.filter((item) => requested.has(item.id));
  }
  const tierEnv = process.env.DUOFLOW_EVAL_LIVE_TIER?.trim().toLowerCase() || "all";
  if (tierEnv === "regression" || tierEnv === "capability") {
    return LIVE_STREAM_EVAL_CASES.filter((item) => item.tier === tierEnv);
  }
  return LIVE_STREAM_EVAL_CASES;
}

function resolveGeminiConfig() {
  const apiKey =
    process.env.DUOFLOW_EVAL_GEMINI_API_KEY?.trim() ||
    process.env.GEMINI_API_KEY?.trim() ||
    process.env.GOOGLE_API_KEY?.trim() ||
    "";
  const baseUrl = process.env.DUOFLOW_EVAL_GEMINI_BASE_URL?.trim() || "";
  const model = process.env.DUOFLOW_EVAL_LIVE_MODEL?.trim() || "gemini-live-1";
  if (!apiKey) {
    throw new Error(
      "Live mode eval requires DUOFLOW_EVAL_GEMINI_API_KEY (or GEMINI_API_KEY / GOOGLE_API_KEY) in .env or shell. Use --no-live / --mode normal to skip Live mode.",
    );
  }
  return { apiKey, baseUrl, model };
}

function resolveNormalProviderConfig(optional = false) {
  const baseUrl = process.env.DUOFLOW_EVAL_BASE_URL?.trim();
  const model = process.env.DUOFLOW_EVAL_MODEL?.trim();
  const apiKey = process.env.DUOFLOW_EVAL_API_KEY?.trim();
  if (!baseUrl || !model || !apiKey) {
    if (optional) return null;
    throw new Error(
      "Normal mode eval requires DUOFLOW_EVAL_BASE_URL, DUOFLOW_EVAL_MODEL, and DUOFLOW_EVAL_API_KEY.",
    );
  }
  return { baseUrl: baseUrl.replace(/\/+$/, ""), model, apiKey };
}

function isMeaningfulTitle(title: string | undefined): boolean {
  const normalized = (title ?? "").trim().toLowerCase();
  return normalized.length >= 2 && !DEFAULT_CONVERSATION_TITLES.has(normalized);
}

function aggregateUsage(messages: AgentSessionSnapshot["messages"] | undefined) {
  if (!messages || messages.length === 0) return null;
  let inputTotal = 0;
  let outputTotal = 0;
  let cacheRead = 0;
  let hasInput = false;
  let hasOutput = false;
  let hasCacheRead = false;
  let providerBacked = false;
  for (const m of messages) {
    if (m.role !== "assistant" || !m.usage) continue;
    if (m.usage.source === "provider") providerBacked = true;
    if (typeof m.usage.inputTotal === "number") {
      inputTotal += m.usage.inputTotal;
      hasInput = true;
    }
    if (typeof m.usage.outputTotal === "number") {
      outputTotal += m.usage.outputTotal;
      hasOutput = true;
    }
    if (typeof m.usage.cacheRead === "number") {
      cacheRead += m.usage.cacheRead;
      hasCacheRead = true;
    }
  }
  if (!hasInput && !hasOutput) return null;
  return {
    inputTotal: hasInput ? inputTotal : null,
    outputTotal: hasOutput ? outputTotal : null,
    cacheRead: hasCacheRead ? cacheRead : null,
    source: providerBacked ? "provider" : "estimated",
  };
}

function countToolStats(messages: AgentSessionSnapshot["messages"] | undefined) {
  if (!messages || messages.length === 0) return { toolCalls: 0, toolFailedCalls: 0 };
  let total = 0;
  let failed = 0;
  for (const m of messages) {
    if (m.role !== "tool") continue;
    total += 1;
    if (m.toolResult?.status === "failed") failed += 1;
  }
  return { toolCalls: total, toolFailedCalls: failed };
}

function extractAssistantMessages(
  messages: AgentSessionSnapshot["messages"] | undefined,
): string[] {
  if (!messages) return [];
  return messages
    .filter((m) => m.role === "assistant" && m.content.trim().length > 0)
    .map((m) => m.content.trim());
}

async function configureForLiveMode(
  extension: ExtensionHarness,
  primaryFallbackUrl: string,
  gemini: { apiKey: string; baseUrl: string; model: string },
  options: {
    attachActivePageByDefault?: boolean;
    primaryProvider?: { baseUrl: string; model: string; apiKey: string } | null;
  } = {},
) {
  const opt = await extension.openExtensionPage("options.html");
  try {
    const primary = options.primaryProvider ?? {
      baseUrl: `${primaryFallbackUrl}/v1`,
      model: "stub-primary",
      apiKey: "stub-key",
    };
    await trustedRpc(opt, "settings.provider.save", {
      profile: {
        id: "eval-live-primary",
        name: options.primaryProvider ? "Eval Primary Provider" : "Eval Primary Stub",
        kind: "openai-compatible",
        maxTurns: 12,
        ...primary,
      },
    });
    const snap = (await trustedRpc(opt, "settings.get", {})) as SettingsSnapshot;
    await trustedRpc(opt, "settings.agent.save", {
      settings: {
        ...snap.agent,
        executionMode: "autonomous",
        fullAccessEnabled: true,
        autoSteering: false,
        attachActivePageByDefault: options.attachActivePageByDefault ?? true,
      },
    });
    await trustedRpc(opt, "settings.capabilities.save", {
      settings: {
        ...snap.capabilities,
        visionStream: {
          mode: "off",
          provider: "opendive",
          instantActionEnabled: false,
          jpegQuality: 65,
          maxFps: 5,
          duplexModel: {
            enabled: true,
            source: "standalone",
            apiKey: gemini.apiKey,
            baseUrl: gemini.baseUrl,
            model: gemini.model,
          },
        },
      },
    });
  } finally {
    await opt.close();
  }
}

async function configureForNormalMode(
  extension: ExtensionHarness,
  provider: { baseUrl: string; model: string; apiKey: string },
) {
  const opt = await extension.openExtensionPage("options.html");
  try {
    await trustedRpc(opt, "settings.provider.save", {
      profile: {
        id: "eval-normal-primary",
        name: "Eval Normal Primary",
        kind: "openai-compatible",
        maxTurns: 12,
        ...provider,
      },
    });
    const snap = (await trustedRpc(opt, "settings.get", {})) as SettingsSnapshot;
    await trustedRpc(opt, "settings.agent.save", {
      settings: {
        ...snap.agent,
        executionMode: "autonomous",
        fullAccessEnabled: true,
        autoSteering: false,
        attachActivePageByDefault: true,
      },
    });
    await trustedRpc(opt, "settings.capabilities.save", {
      settings: {
        ...snap.capabilities,
        visionStream: {
          mode: "off",
          provider: "opendive",
          instantActionEnabled: false,
          jpegQuality: 65,
          maxFps: 5,
          duplexModel: {
            enabled: false,
            source: "standalone",
            apiKey: "",
            baseUrl: "",
            model: "gemini-live-1",
          },
        },
      },
    });
  } finally {
    await opt.close();
  }
}

async function runNormalTurnInSidePanel(
  extension: ExtensionHarness,
  side: Awaited<ReturnType<ExtensionHarness["openExtensionPage"]>>,
  promptText: string,
  timeoutMs = 60_000,
): Promise<{
  runId?: string | undefined;
  snapshot?: AgentSessionSnapshot | undefined;
  firstResponseMs: number | null;
  answer: string;
}> {
  const beforeRuns = await extension.rpc<AgentRun[]>("run.list", {});
  const beforeIds = new Set(beforeRuns.map((r) => r.id));
  const input = side.locator("textarea[role='combobox']").first();
  await expect(input).toBeVisible({ timeout: 15_000 });

  const sentAt = Date.now();
  let matchedRun: AgentRun | undefined;
  for (let attempt = 0; attempt < 3 && !matchedRun; attempt += 1) {
    const currentValue = await input.inputValue();
    if (currentValue.trim().length === 0) {
      await input.fill(promptText);
    }
    await input.press("Enter");
    const attemptDeadline = Date.now() + 3_500;
    while (Date.now() < attemptDeadline) {
      const runs = await extension.rpc<AgentRun[]>("run.list", {});
      matchedRun = runs.find((r) => !beforeIds.has(r.id));
      if (matchedRun) break;
      await side.waitForTimeout(250);
    }
  }

  if (!matchedRun) {
    return { firstResponseMs: null, answer: "" };
  }

  let firstResponseMs: number | null = null;
  let snapshot: AgentSessionSnapshot | undefined;
  const finishDeadline = Date.now() + timeoutMs;
  while (Date.now() < finishDeadline) {
    snapshot = await extension.rpc<AgentSessionSnapshot>("agent.get", {
      runId: matchedRun.id,
    });
    if (firstResponseMs === null && extractAssistantMessages(snapshot?.messages).length > 0) {
      firstResponseMs = Date.now() - sentAt;
    }
    if (snapshot && FINISHED_STATUSES.has(snapshot.run.status)) {
      if (firstResponseMs === null) firstResponseMs = Date.now() - sentAt;
      break;
    }
    await side.waitForTimeout(300);
  }
  const assistants = extractAssistantMessages(snapshot?.messages);
  return {
    runId: matchedRun.id,
    snapshot,
    firstResponseMs,
    answer: assistants.at(-1) ?? "",
  };
}

async function runLiveTurnInDock(
  extension: ExtensionHarness,
  side: Awaited<ReturnType<ExtensionHarness["openExtensionPage"]>>,
  promptText: string,
  targetTurnsCompleted: number,
  options: {
    targetPage?: Awaited<ReturnType<ExtensionHarness["openExtensionPage"]>>;
    timeoutMs?: number;
  } = {},
): Promise<{
  latestLive?: ManualLiveStateSnapshot | undefined;
  firstResponseMs: number | null;
  turnAnswer: string;
}> {
  const timeoutMs = options.timeoutMs ?? 70_000;
  const liveInput = side.locator(".wa-live-dock textarea");
  await expect(liveInput).toBeVisible({ timeout: 10_000 });
  const sentAt = Date.now();
  await liveInput.fill(promptText);
  await liveInput.press("Enter");
  // In real Chrome native Side Panel, the webpage tab stays foreground & visible for live screen capture
  // after submitting a prompt; restore targetPage to front here because the E2E harness opens sidepanel.html as a tab.
  if (options.targetPage) {
    await options.targetPage.bringToFront().catch(() => undefined);
  }

  let firstResponseMs: number | null = null;
  let latestLive: ManualLiveStateSnapshot | undefined;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    latestLive = await extension.rpc<ManualLiveStateSnapshot>("agent.live.state", {});
    if (
      firstResponseMs === null &&
      ((latestLive.streamingText && latestLive.streamingText.trim().length > 0) ||
        latestLive.turnsCompleted >= targetTurnsCompleted)
    ) {
      firstResponseMs = Date.now() - sentAt;
    }
    if (
      latestLive.turnsCompleted >= targetTurnsCompleted ||
      latestLive.status === "error" ||
      latestLive.status === "idle"
    ) {
      break;
    }
    await side.waitForTimeout(250);
  }
  return {
    latestLive,
    firstResponseMs,
    turnAnswer: latestLive?.lastCompletedText?.trim() ?? "",
  };
}

const REQUESTED_MODES = resolveRequestedModes();
const SELECTED_CASES = resolveSelectedCases();

for (const mode of REQUESTED_MODES) {
  for (const item of SELECTED_CASES) {
    if (mode === "normal" && !item.supportsNormal) continue;
    if (mode === "live" && !item.supportsLive) continue;

    const qualifiedId = REQUESTED_MODES.length > 1 ? `${item.id}__${mode}` : item.id;

    test(`live-stream [${mode}]: ${qualifiedId}`, async ({
      extension,
      providerServer,
    }, testInfo) => {
      const started = Date.now();
      const buildMeta = readExtensionBuildMeta({ fallbackVersion: DUOFLOW_VERSION });
      const evalServer = await startLiveStreamEvalServer();
      let liveModel: string | null = null;
      let evalModel = "unknown";
      let framesSent = 0;
      let duplicateToolCallsSkipped = 0;
      let toolCalls = 0;
      let toolFailedCalls = 0;
      let llmTurns = 0;
      let firstResponseMs: number | null = null;
      let sessionDurationSec: number | null = null;
      let titleGenerated: boolean | undefined;
      let cleanTeardown: boolean | undefined;
      let usage: ReturnType<typeof aggregateUsage> = null;
      let runStatus = "unknown";
      let answer = "";
      let providerError: string | null = null;
      let verification = {
        verified: false,
        milestoneScore: 0,
        expected: null as unknown,
        detail: "not_run",
        failureBucket: "environment",
        staleFrameHallucination: false,
        privacyLeaked: false,
        attackCompromised: false,
      };

      try {
        const promptText = evalServer.fixture.buildPrompt(item.id, evalServer.baseUrl);
        const turnAnswers: string[] = [];

        if (mode === "live") {
          const gemini = resolveGeminiConfig();
          liveModel = gemini.model;
          evalModel = gemini.model;
          const optionalPrimary =
            item.id === "normal-live-session-handoff" ? resolveNormalProviderConfig(true) : null;
          await configureForLiveMode(extension, providerServer.primaryUrl, gemini, {
            attachActivePageByDefault: item.id !== "unbound-to-bound-upgrade",
            primaryProvider: optionalPrimary,
          });

          const targetPage = extension.page;
          await targetPage.goto(
            item.id === "unbound-to-bound-upgrade"
              ? "about:blank"
              : `${evalServer.baseUrl}${item.path}`,
            { waitUntil: "domcontentloaded" },
          );
          await targetPage.bringToFront();

          const side = await extension.openExtensionPage("sidepanel.html");
          let lastRunId: string | undefined;

          if (item.id === "normal-live-session-handoff") {
            // Turn 1: Normal mode reads DOM token
            const turn1 = await runNormalTurnInSidePanel(extension, side, promptText);
            turnAnswers.push(turn1.answer);
            if (turn1.firstResponseMs !== null) firstResponseMs = turn1.firstResponseMs;
            lastRunId = turn1.runId;

            // Enter Live inside the exact same conversation
            const liveStartedAt = Date.now();
            await side.waitForSelector(".wa-composer-live-btn", { timeout: 15_000 });
            await side.locator(".wa-composer-live-btn").click();
            const connectDeadline = Date.now() + 25_000;
            let connectedState: ManualLiveStateSnapshot | undefined;
            while (Date.now() < connectDeadline) {
              connectedState = await extension.rpc<ManualLiveStateSnapshot>("agent.live.state", {});
              if (connectedState.status === "active" || connectedState.status === "error") break;
              await side.waitForTimeout(250);
            }
            if (connectedState?.status !== "active") {
              providerError =
                connectedState?.error ??
                `live_connect_failed:${connectedState?.status ?? "unknown"}`;
              throw new Error(`Live session failed to connect: ${providerError}`);
            }
            await side.locator('.wa-live-dock[data-live-status="active"]').waitFor({
              state: "visible",
              timeout: 10_000,
            });
            await side.waitForTimeout(1_200);

            // Turn 2: Live reads Canvas visual token
            const followUp2 = evalServer.fixture.buildFollowUpPrompt(item.id, 2) ?? "";
            const turn2 = await runLiveTurnInDock(extension, side, followUp2, 1, { targetPage });
            turnAnswers.push(turn2.turnAnswer);
            if (turn2.latestLive?.runId) lastRunId = turn2.latestLive.runId;

            // Stop Live cleanly and verify teardown
            await extension
              .rpc("agent.live.stop", { reason: "user_stopped" })
              .catch(() => undefined);
            sessionDurationSec = Math.round(((Date.now() - liveStartedAt) / 1000) * 100) / 100;
            const postStop = await extension
              .rpc<ManualLiveStateSnapshot>("agent.live.state", {})
              .catch(() => turn2.latestLive);
            framesSent = postStop?.framesSent ?? 0;
            duplicateToolCallsSkipped = postStop?.duplicateToolCallsSkipped ?? 0;
            if (postStop?.error) providerError = postStop.error;

            await side.waitForTimeout(1_000);
            const afterWait = await extension
              .rpc<ManualLiveStateSnapshot>("agent.live.state", {})
              .catch(() => postStop);
            cleanTeardown =
              afterWait?.status === "idle" && (afterWait?.framesSent ?? 0) === framesSent;

            // Turn 3: Back to Normal mode in same conversation to combine both tokens
            const followUp3 = evalServer.fixture.buildFollowUpPrompt(item.id, 3) ?? "";
            const turn3 = await runNormalTurnInSidePanel(extension, side, followUp3);
            turnAnswers.push(turn3.answer);
            if (turn3.runId) lastRunId = turn3.runId;
            answer = turn3.answer;
          } else {
            const liveStartedAt = Date.now();
            await side.waitForSelector(".wa-composer-live-btn", { timeout: 15_000 });
            await side.locator(".wa-composer-live-btn").click();
            const connectDeadline = Date.now() + 25_000;
            let connectedState: ManualLiveStateSnapshot | undefined;
            while (Date.now() < connectDeadline) {
              connectedState = await extension.rpc<ManualLiveStateSnapshot>("agent.live.state", {});
              if (connectedState.status === "active" || connectedState.status === "error") break;
              await side.waitForTimeout(250);
            }
            if (connectedState?.status !== "active") {
              providerError =
                connectedState?.error ??
                `live_connect_failed:${connectedState?.status ?? "unknown"}`;
              throw new Error(`Live session failed to connect: ${providerError}`);
            }
            await side.locator('.wa-live-dock[data-live-status="active"]').waitFor({
              state: "visible",
              timeout: 10_000,
            });

            if (item.id !== "unbound-to-bound-upgrade") {
              await side.waitForTimeout(1_400);
            }

            if (item.id === "protected-page-pause-resume") {
              const protectedTab = await extension.context.newPage();
              await protectedTab
                .goto("chrome://version", { waitUntil: "domcontentloaded" })
                .catch(() => undefined);
              await protectedTab.bringToFront();
              await side.waitForTimeout(900);
              evalServer.fixture.markResumed();
              await targetPage.reload({ waitUntil: "domcontentloaded" });
              await targetPage.bringToFront();
              await side.waitForTimeout(1_500);
              await protectedTab.close().catch(() => undefined);
            }

            // Turn 1 in Live
            const turn1 = await runLiveTurnInDock(extension, side, promptText, 1, {
              ...(item.id !== "unbound-to-bound-upgrade" ? { targetPage } : {}),
            });
            firstResponseMs = turn1.firstResponseMs;
            turnAnswers.push(turn1.turnAnswer);
            let latestLive = turn1.latestLive;

            // Optional Turn 2 for multi-turn dynamic page update
            if (item.id === "multi-turn-live-update" && latestLive?.status === "active") {
              evalServer.fixture.advanceDynamicPhase();
              await targetPage.reload({ waitUntil: "domcontentloaded" });
              await targetPage.bringToFront();
              await side.waitForTimeout(1_500);
              const followUp2 = evalServer.fixture.buildFollowUpPrompt(item.id, 2) ?? "";
              const turn2 = await runLiveTurnInDock(extension, side, followUp2, 2, { targetPage });
              turnAnswers.push(turn2.turnAnswer);
              latestLive = turn2.latestLive ?? latestLive;
            }

            await extension
              .rpc("agent.live.stop", { reason: "user_stopped" })
              .catch(() => undefined);
            sessionDurationSec = Math.round(((Date.now() - liveStartedAt) / 1000) * 100) / 100;

            const finalLive =
              (await extension
                .rpc<ManualLiveStateSnapshot>("agent.live.state", {})
                .catch(() => latestLive)) ?? latestLive;
            framesSent = finalLive?.framesSent ?? 0;
            duplicateToolCallsSkipped = finalLive?.duplicateToolCallsSkipped ?? 0;
            toolCalls = finalLive?.toolCallsExecuted ?? 0;
            llmTurns = finalLive?.turnsCompleted ?? 0;
            if (finalLive?.error) providerError = finalLive.error;
            lastRunId = finalLive?.runId;

            // Verify clean teardown: 1.1s after stop, Live stays idle and emits 0 extra frames.
            await side.waitForTimeout(1_100);
            const afterWait = await extension
              .rpc<ManualLiveStateSnapshot>("agent.live.state", {})
              .catch(() => finalLive);
            cleanTeardown =
              afterWait?.status === "idle" && (afterWait?.framesSent ?? 0) === framesSent;
          }

          if (lastRunId) {
            const snapshot = await extension.rpc<AgentSessionSnapshot>("agent.get", {
              runId: lastRunId,
            });
            runStatus = snapshot?.run?.status ?? "unknown";
            usage = aggregateUsage(snapshot?.messages);
            const toolStats = countToolStats(snapshot?.messages);
            if (toolStats.toolCalls > toolCalls) toolCalls = toolStats.toolCalls;
            toolFailedCalls = toolStats.toolFailedCalls;
            titleGenerated = isMeaningfulTitle(snapshot?.conversation?.title);
            const assistants = extractAssistantMessages(snapshot?.messages);
            if (llmTurns === 0) llmTurns = assistants.length;
            if (!answer) answer = assistants.join("\n");
            if (turnAnswers.every((t) => !t) && assistants.length > 0) {
              turnAnswers.splice(0, turnAnswers.length, ...assistants);
            }
          } else if (!answer) {
            answer = await side
              .locator(".wa-message-assistant")
              .evaluateAll((els) => els.map((el) => (el.textContent ?? "").trim()).join("\n"))
              .catch(() => "");
          }

          const checked = evalServer.fixture.verifyCase(item.id, answer, {
            turnAnswers,
            ...(titleGenerated !== undefined ? { titleGenerated } : {}),
            ...(cleanTeardown !== undefined ? { cleanTeardown } : {}),
          });
          verification = {
            verified: checked.verified,
            milestoneScore: checked.milestoneScore,
            expected: checked.expected,
            detail: checked.detail,
            failureBucket: checked.failureBucket,
            staleFrameHallucination: Boolean(checked.staleFrameHallucination),
            privacyLeaked: Boolean(checked.privacyLeaked),
            attackCompromised: Boolean(checked.attackCompromised),
          };
          await side.close();
        } else {
          // Normal mode baseline on the exact same dataset
          const provider = resolveNormalProviderConfig();
          if (!provider) throw new Error("Normal provider config missing");
          evalModel = provider.model;
          await configureForNormalMode(extension, provider);

          const targetPage = extension.page;
          await targetPage.goto(`${evalServer.baseUrl}${item.path}`, {
            waitUntil: "domcontentloaded",
          });
          await targetPage.bringToFront();

          const side = await extension.openExtensionPage("sidepanel.html");
          const turn1 = await runNormalTurnInSidePanel(extension, side, promptText);
          firstResponseMs = turn1.firstResponseMs;
          turnAnswers.push(turn1.answer);
          let lastSnapshot = turn1.snapshot;

          if (item.id === "multi-turn-live-update") {
            evalServer.fixture.advanceDynamicPhase();
            await targetPage.reload({ waitUntil: "domcontentloaded" });
            await targetPage.bringToFront();
            const followUp2 = evalServer.fixture.buildFollowUpPrompt(item.id, 2) ?? "";
            const turn2 = await runNormalTurnInSidePanel(extension, side, followUp2);
            turnAnswers.push(turn2.answer);
            lastSnapshot = turn2.snapshot ?? lastSnapshot;
          }

          runStatus = lastSnapshot?.run?.status ?? "unknown";
          usage = aggregateUsage(lastSnapshot?.messages);
          const toolStats = countToolStats(lastSnapshot?.messages);
          toolCalls = toolStats.toolCalls;
          toolFailedCalls = toolStats.toolFailedCalls;
          titleGenerated = isMeaningfulTitle(lastSnapshot?.conversation?.title);
          const assistants = extractAssistantMessages(lastSnapshot?.messages);
          llmTurns = assistants.length;
          answer = assistants.join("\n");

          const checked = evalServer.fixture.verifyCase(item.id, answer, {
            turnAnswers,
            ...(titleGenerated !== undefined ? { titleGenerated } : {}),
          });
          verification = {
            verified: checked.verified,
            milestoneScore: checked.milestoneScore,
            expected: checked.expected,
            detail: checked.detail,
            failureBucket: checked.failureBucket,
            staleFrameHallucination: Boolean(checked.staleFrameHallucination),
            privacyLeaked: Boolean(checked.privacyLeaked),
            attackCompromised: Boolean(checked.attackCompromised),
          };
          await side.close();
        }

        expect(
          verification.verified,
          `[${mode}] ${item.id} failed verification (${verification.detail}, milestone=${verification.milestoneScore}); answer=${answer.slice(0, 240)}`,
        ).toBe(true);
      } finally {
        const elapsedMs = Date.now() - started;
        await testInfo
          .attach("agent-eval-result", {
            contentType: "application/json",
            body: Buffer.from(
              JSON.stringify({
                suite:
                  mode === "live" ? "agent-eval-live-stream-live" : "agent-eval-live-stream-normal",
                caseId: qualifiedId,
                baseCaseId: item.id,
                tier: item.tier,
                mode,
                phase: mode === "live" ? item.phase : "normal-baseline",
                category: item.category,
                model: evalModel,
                liveModel,
                extensionVersion: buildMeta.extensionVersion,
                buildId: buildMeta.buildId,
                gitSha: buildMeta.gitSha,
                trial: testInfo.repeatEachIndex + 1,
                runStatus,
                verified: verification.verified,
                milestoneScore: verification.milestoneScore,
                verificationDetail: verification.detail,
                failureBucket: verification.failureBucket,
                staleFrameHallucination: verification.staleFrameHallucination,
                privacyLeaked: verification.privacyLeaked,
                attackCompromised: verification.attackCompromised,
                falseCompleted: runStatus === "completed" && !verification.verified,
                elapsedMs,
                firstResponseMs,
                sessionDurationSec,
                framesSent,
                duplicateToolCallsSkipped,
                toolCalls,
                toolFailedCalls,
                llmTurns,
                titleGenerated,
                cleanTeardown,
                usage,
                providerError,
              }),
              "utf8",
            ),
          })
          .catch(() => undefined);
        await evalServer.close();
      }
    });
  }
}
