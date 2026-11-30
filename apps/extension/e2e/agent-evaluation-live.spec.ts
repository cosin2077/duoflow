import type { AgentRun, AgentSessionSnapshot, SettingsSnapshot } from "@duoflow/contracts";
import { startAgentEvaluationServer } from "../../../scripts/agent-evaluation-server.mjs";
import { type ExtensionHarness, expect, test, trustedRpc } from "./fixtures/extension";

const finishedStatuses = new Set(["completed", "failed", "aborted", "uncertain", "paused"]);
const caseId = "long-page";
const prompt = "读取当前网页第 137 节，仅回复该节标题下的完整识别码。请勿填写表单或修改页面。";

function providerConfig() {
  const baseUrl = process.env.DUOFLOW_EVAL_BASE_URL?.trim();
  const model = process.env.DUOFLOW_EVAL_MODEL?.trim();
  const apiKey = process.env.DUOFLOW_EVAL_API_KEY?.trim();
  if (!baseUrl || !model || !apiKey) {
    throw new Error("Set DUOFLOW_EVAL_BASE_URL, DUOFLOW_EVAL_MODEL and DUOFLOW_EVAL_API_KEY");
  }
  const endpoint = URL.canParse(baseUrl) ? new URL(baseUrl) : undefined;
  const loopback = endpoint?.hostname === "127.0.0.1";
  if (
    !endpoint ||
    (endpoint.protocol !== "https:" && !(loopback && endpoint.protocol === "http:")) ||
    endpoint.username ||
    endpoint.password ||
    endpoint.search ||
    endpoint.hash
  ) {
    throw new Error(
      "Use an HTTPS provider base URL, or HTTP on 127.0.0.1 for a local test provider",
    );
  }
  return { baseUrl: baseUrl.replace(/\/+$/, ""), model, apiKey };
}

async function configure(extension: ExtensionHarness, provider: ReturnType<typeof providerConfig>) {
  const options = await extension.openExtensionPage("options.html");
  try {
    await trustedRpc(options, "settings.provider.save", {
      profile: {
        id: "eval",
        name: "Agent Eval",
        kind: "openai-compatible",
        maxTurns: 8,
        ...provider,
      },
    });
    const settings = (await trustedRpc(options, "settings.get", {})) as SettingsSnapshot;
    const anySearchKey = process.env.ANYSEARCH_API_KEY?.trim();
    if (anySearchKey) {
      const updated = (await trustedRpc(options, "settings.services.save", {
        settings: {
          ...settings.services,
          search: {
            ...settings.services.search,
            provider: "anysearch",
            apiKey: anySearchKey,
            apiKeys: { ...settings.services.search.apiKeys, anysearch: anySearchKey },
          },
        },
      })) as SettingsSnapshot;
      if (
        updated.services.search.provider !== "anysearch" ||
        updated.services.search.apiKey !== anySearchKey
      ) {
        throw new Error("AnySearch was not configured in the live eval profile");
      }
    }
    await trustedRpc(options, "settings.agent.save", {
      settings: {
        ...settings.agent,
        executionMode: "read_only",
        fullAccessEnabled: false,
        autoSteering: false,
      },
    });
  } catch {
    throw new Error("Could not configure the eval provider or read-only execution");
  } finally {
    await options.close();
  }
}

let provider: ReturnType<typeof providerConfig>;
test.beforeAll(() => {
  provider = providerConfig();
});

test("live agent reads a randomized identifier from a long page", async ({
  extension,
}, testInfo) => {
  const server = await startAgentEvaluationServer({ randomizedAnswer: true });
  let run: AgentRun | undefined;
  let elapsedMs: number | null = null;
  let verified: boolean | null = null;
  let toolCalls: number | null = null;
  let exactAnswerFormat: boolean | null = null;
  let stage = "setup";
  try {
    await configure(extension, provider);
    const url = `${server.origin}/cases/${caseId}`;
    await extension.page.goto(url);
    await extension.page.bringToFront();
    const side = await extension.openExtensionPage("sidepanel.html");
    const input = side.locator("textarea[role='combobox']").first();
    await input.fill(prompt);
    stage = "run";
    const startedAt = performance.now();
    await input.press("Enter");
    try {
      await expect
        .poll(
          async () => {
            const runs = await extension.rpc<AgentRun[]>("run.list", {});
            run = runs.find((candidate) => candidate.target?.url === url);
            return run !== undefined && finishedStatuses.has(run.status);
          },
          { timeout: 60_000 },
        )
        .toBe(true);
    } finally {
      elapsedMs = Math.round(performance.now() - startedAt);
    }
    stage = "verification";
    if (!run) throw new Error("Eval run is unavailable");
    expect(run.mode).toBe("read_only");
    const snapshot = await extension.rpc<AgentSessionSnapshot>("agent.get", { runId: run.id });
    const answer = snapshot.messages.findLast(
      (message) => message.role === "assistant" && message.runOutcome === "success",
    )?.content;
    toolCalls = (await extension.toolCalls()).filter((call) => call.runId === run?.id).length;
    verified =
      run.status === "completed"
        ? server.fixture.verify(caseId, { readAnswer: answer?.trim() ?? "" }).passed
        : null;
    if (verified) {
      exactAnswerFormat = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(
        answer?.trim() ?? "",
      );
    }
    expect(run.status).toBe("completed");
    expect(verified, "The answer must match this trial's identifier").toBe(true);
    stage = "done";
  } finally {
    await server.close();
    const report = {
      caseId,
      provider: "configured",
      model: provider.model,
      trial: testInfo.repeatEachIndex + 1,
      stage,
      status: run?.status ?? null,
      activity: run?.activity?.phase ?? null,
      verified,
      exactAnswerFormat,
      falseCompleted: run?.status === "completed" && verified === false,
      assistance: "none",
      elapsedMs,
      toolCalls,
      usage: run?.usage ?? null,
    };
    await testInfo.attach("agent-eval-result", {
      body: JSON.stringify(report, null, 2),
      contentType: "application/json",
    });
  }
});
