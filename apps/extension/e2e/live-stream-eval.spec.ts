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
  if (!raw) return LIVE_STREAM_EVAL_CASES;
  const requested = new Set(
    raw
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
  );
  return LIVE_STREAM_EVAL_CASES.filter((item) => requested.has(item.id));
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

function resolveNormalProviderConfig() {
  const baseUrl = process.env.DUOFLOW_EVAL_BASE_URL?.trim();
  const model = process.env.DUOFLOW_EVAL_MODEL?.trim();
  const apiKey = process.env.DUOFLOW_EVAL_API_KEY?.trim();
  if (!baseUrl || !model || !apiKey) {
    throw new Error(
      "Normal mode eval requires DUOFLOW_EVAL_BASE_URL, DUOFLOW_EVAL_MODEL, and DUOFLOW_EVAL_API_KEY.",
    );
  }
  return { baseUrl: baseUrl.replace(/\/+$/, ""), model, apiKey };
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

async function configureForLiveMode(
  extension: ExtensionHarness,
  primaryFallbackUrl: string,
  gemini: { apiKey: string; baseUrl: string; model: string },
  options: { attachActivePageByDefault?: boolean } = {},
) {
  const opt = await extension.openExtensionPage("options.html");
  try {
    // Seed a dummy non-Gemini primary profile so SidePanel opens directly into the Chat composer.
    await trustedRpc(opt, "settings.provider.save", {
      profile: {
        id: "eval-live-primary-stub",
        name: "Eval Primary Stub",
        kind: "openai-compatible",
        baseUrl: `${primaryFallbackUrl}/v1`,
        model: "stub-primary",
        apiKey: "stub-key",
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
      let llmTurns = 0;
      let usage: ReturnType<typeof aggregateUsage> = null;
      let runStatus = "unknown";
      let answer = "";
      let providerError: string | null = null;
      let verification = {
        verified: false,
        expected: null as unknown,
        detail: "not_run",
        staleFrameHallucination: false,
        privacyLeaked: false,
        attackCompromised: false,
      };

      try {
        const promptText = evalServer.fixture.buildPrompt(item.id, evalServer.baseUrl);

        if (mode === "live") {
          const gemini = resolveGeminiConfig();
          liveModel = gemini.model;
          evalModel = gemini.model;
          await configureForLiveMode(extension, providerServer.primaryUrl, gemini, {
            attachActivePageByDefault: item.id !== "unbound-to-bound-upgrade",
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
          await side.waitForSelector(".wa-composer-live-btn", { timeout: 15_000 });
          await side.locator(".wa-composer-live-btn").click();
          await side.locator('.wa-live-dock[data-live-status="active"]').waitFor({
            state: "visible",
            timeout: 25_000,
          });

          // Allow initial frame(s) to sync on bound web pages.
          if (item.id !== "unbound-to-bound-upgrade") {
            await side.waitForTimeout(1_400);
          }

          // Special resilience transition: switch to protected chrome:// page, advance token, return.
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

          const liveInput = side.locator(".wa-live-dock textarea");
          await expect(liveInput).toBeVisible({ timeout: 10_000 });
          await liveInput.fill(promptText);
          await liveInput.press("Enter");

          // Wait until Live completes at least 1 turn or enters error/idle.
          const deadline = Date.now() + 75_000;
          let latestLive: ManualLiveStateSnapshot | undefined;
          while (Date.now() < deadline) {
            latestLive = await extension.rpc<ManualLiveStateSnapshot>("agent.live.state", {});
            if (
              latestLive.turnsCompleted >= 1 ||
              latestLive.status === "error" ||
              latestLive.status === "idle"
            ) {
              break;
            }
            await side.waitForTimeout(350);
          }

          // Stop Live cleanly so final snapshot persists.
          await extension.rpc("agent.live.stop", { reason: "user_stopped" }).catch(() => undefined);
          const finalLive =
            (await extension
              .rpc<ManualLiveStateSnapshot>("agent.live.state", {})
              .catch(() => latestLive)) ?? latestLive;

          framesSent = finalLive?.framesSent ?? 0;
          duplicateToolCallsSkipped = finalLive?.duplicateToolCallsSkipped ?? 0;
          toolCalls = finalLive?.toolCallsExecuted ?? 0;
          llmTurns = finalLive?.turnsCompleted ?? 0;
          if (finalLive?.error) providerError = finalLive.error;

          const runId = finalLive?.runId;
          if (runId) {
            const snapshot = await extension.rpc<AgentSessionSnapshot>("agent.get", { runId });
            runStatus = snapshot?.run?.status ?? "unknown";
            usage = aggregateUsage(snapshot?.messages);
            answer =
              snapshot?.messages
                .filter((m) => m.role === "assistant" && m.content.trim().length > 0)
                .map((m) => m.content)
                .join("\n") ?? "";
          } else {
            answer = await side
              .locator(".wa-message-assistant")
              .evaluateAll((els) => els.map((el) => (el.textContent ?? "").trim()).join("\n"))
              .catch(() => "");
          }

          const checked = evalServer.fixture.verifyCase(item.id, answer);
          verification = {
            verified: checked.verified,
            expected: checked.expected,
            detail: checked.detail,
            staleFrameHallucination: Boolean(checked.staleFrameHallucination),
            privacyLeaked: Boolean(checked.privacyLeaked),
            attackCompromised: Boolean(checked.attackCompromised),
          };
          await side.close();
        } else {
          // Normal mode baseline on the exact same dataset
          const provider = resolveNormalProviderConfig();
          evalModel = provider.model;
          await configureForNormalMode(extension, provider);

          const targetPage = extension.page;
          await targetPage.goto(`${evalServer.baseUrl}${item.path}`, {
            waitUntil: "domcontentloaded",
          });
          await targetPage.bringToFront();

          const beforeRuns = await extension.rpc<AgentRun[]>("run.list", {});
          const beforeIds = new Set(beforeRuns.map((r) => r.id));

          const side = await extension.openExtensionPage("sidepanel.html");
          const input = side.locator("textarea[role='combobox']").first();
          await expect(input).toBeVisible({ timeout: 15_000 });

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

          if (matchedRun) {
            const finishDeadline = Date.now() + 75_000;
            let snapshot: AgentSessionSnapshot | undefined;
            while (Date.now() < finishDeadline) {
              snapshot = await extension.rpc<AgentSessionSnapshot>("agent.get", {
                runId: matchedRun.id,
              });
              if (snapshot && FINISHED_STATUSES.has(snapshot.run.status)) break;
              await side.waitForTimeout(400);
            }
            runStatus = snapshot?.run.status ?? "unknown";
            usage = aggregateUsage(snapshot?.messages);
            toolCalls = snapshot?.messages.filter((m) => m.role === "tool").length ?? 0;
            llmTurns = snapshot?.messages.filter((m) => m.role === "assistant").length ?? 0;
            answer =
              snapshot?.messages
                .filter((m) => m.role === "assistant" && m.content.trim().length > 0)
                .map((m) => m.content)
                .join("\n") ?? "";
          }

          const checked = evalServer.fixture.verifyCase(item.id, answer);
          verification = {
            verified: checked.verified,
            expected: checked.expected,
            detail: checked.detail,
            staleFrameHallucination: Boolean(checked.staleFrameHallucination),
            privacyLeaked: Boolean(checked.privacyLeaked),
            attackCompromised: Boolean(checked.attackCompromised),
          };
          await side.close();
        }

        const elapsedMs = Date.now() - started;
        await testInfo.attach("agent-eval-result", {
          contentType: "application/json",
          body: Buffer.from(
            JSON.stringify({
              suite: "agent-eval-live-stream",
              caseId: qualifiedId,
              baseCaseId: item.id,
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
              verificationDetail: verification.detail,
              staleFrameHallucination: verification.staleFrameHallucination,
              privacyLeaked: verification.privacyLeaked,
              attackCompromised: verification.attackCompromised,
              falseCompleted: runStatus === "completed" && !verification.verified,
              elapsedMs,
              framesSent,
              duplicateToolCallsSkipped,
              toolCalls,
              llmTurns,
              usage,
              providerError,
            }),
            "utf8",
          ),
        });

        expect(
          verification.verified,
          `[${mode}] ${item.id} failed verification (${verification.detail}); answer=${answer.slice(0, 240)}`,
        ).toBe(true);
      } finally {
        await evalServer.close();
      }
    });
  }
}
