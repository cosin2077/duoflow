import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { type ExtensionHarness, expect, test } from "./fixtures/extension";
import type { ProviderMessage } from "./fixtures/provider-server";
import { stopExtensionWorkerWithoutNavigating } from "./fixtures/worker-lifecycle";

const execFileAsync = promisify(execFile);
const guardScript = "/root/.codex/skills/computer-use-coordination/scripts/session_guard.py";
const resource = "wa-region-acceptance-isolated-runner";

async function reserve(extension: ExtensionHarness) {
  const session = process.env.WA_REGION_ACCEPTANCE_SESSION;
  if (!session)
    throw new Error("WA_REGION_ACCEPTANCE_SESSION is required for isolated browser use");
  const binding = await extension.computerBinding();
  const common = ["--session", session];
  await execFileAsync("python3", [
    guardScript,
    "bind",
    resource,
    ...common,
    "--replace",
    "--backend",
    "playwright-isolated-extension-e2e",
    "--browser-pid",
    String(binding.browserPid),
    "--profile",
    binding.profile,
    "--target-id",
    binding.targetId,
  ]);
  const check = async () =>
    execFileAsync("python3", [
      guardScript,
      "check",
      resource,
      ...common,
      "--browser-pid",
      String(binding.browserPid),
      "--target-id",
      binding.targetId,
    ]);
  await check();
  return check;
}

interface StartedRun {
  runId: string;
  conversationId: string;
}

async function startInPage(
  extension: ExtensionHarness,
  url: string,
  params: Record<string, unknown>,
): Promise<StartedRun> {
  const worker = await extension.worker();
  return worker.evaluate(
    async ({ url, params }) => {
      const tab = (await chrome.tabs.query({})).find((candidate) => candidate.url === url);
      if (tab?.id === undefined) throw new Error("Fixture page tab is missing");
      const [result] = await chrome.scripting.executeScript({
        target: { tabId: tab.id, frameIds: [0] },
        world: "ISOLATED",
        func: async (params) =>
          chrome.runtime.sendMessage({
            version: 1,
            id: `request_${crypto.randomUUID()}`,
            method: "agent.start",
            params,
          }),
        args: [params],
      });
      const response = result?.result as {
        ok: boolean;
        value?: { run: { id: string }; conversation: { id: string } };
        error?: { message?: string };
      };
      if (!response?.ok || !response.value)
        throw new Error(response?.error?.message ?? "Agent start failed");
      return { runId: response.value.run.id, conversationId: response.value.conversation.id };
    },
    { url, params },
  );
}

async function waitForCompletion(extension: ExtensionHarness, runId: string) {
  const approvals = new Map<string, Promise<void>>();
  let approvalError: unknown;
  await expect
    .poll(
      async () => {
        const runs = await extension.rpc<Array<{ id: string; status: string }>>("run.list", {});
        for (const run of runs) {
          const pending = await extension.rpc<unknown>("agent.approval.get", { runId: run.id });
          if (pending && !approvals.has(run.id)) {
            const approval = extension
              .rpc("agent.approval.resolve", { runId: run.id, decision: "approve" })
              .then(() => {
                approvals.delete(run.id);
              })
              .catch((error: unknown) => {
                approvalError = error;
                approvals.delete(run.id);
              });
            approvals.set(run.id, approval);
          }
        }
        if (approvalError) throw approvalError;
        return runs.find(({ id }) => id === runId)?.status;
      },
      { timeout: 30_000 },
    )
    .toBe("completed");
  await Promise.all(approvals.values());
  if (approvalError) throw approvalError;
}

function unpack(value: unknown): unknown {
  if (typeof value !== "string") return value;
  try {
    const parsed = JSON.parse(value) as { payload?: unknown };
    return parsed.payload === undefined ? parsed : unpack(parsed.payload);
  } catch {
    return value;
  }
}

function toolObservations(messages: ProviderMessage[]): unknown[] {
  return messages.filter(({ role }) => role === "tool").map(({ content }) => unpack(content));
}

test("persists var_save across an MV3 Worker restart and a continued run", async ({
  extension,
  providerServer,
}) => {
  test.setTimeout(90_000);
  const check = await reserve(extension);
  await extension.configureProvider(providerServer.primaryUrl);
  await extension.page.goto(`${providerServer.primaryUrl}/basic`);
  await check();

  const expected = { marker: "state-survived-worker-restart", cursor: 17 };
  let saveRequests = 0;
  let loadRequests = 0;
  let recoveryRequests = 0;
  let loadedObservation: unknown;
  providerServer.agentResponder = ({ prompt, messages }) => {
    if (prompt.includes("VAR_STATE_RESTART_SAVE")) {
      saveRequests += 1;
      return saveRequests === 1
        ? { name: "var_save", args: { name: "checkpoint", value: expected } }
        : { content: "变量已保存" };
    }
    if (prompt.includes("VAR_STATE_RESTART_LOAD")) {
      loadRequests += 1;
      if (loadRequests === 1) return { name: "var_load", args: { name: "checkpoint" } };
      loadedObservation = toolObservations(messages).at(-1);
      return { content: "已读取恢复后的变量" };
    }
    if (prompt.includes("STATE_ACTIVE_RECOVERY")) {
      recoveryRequests += 1;
      return recoveryRequests === 1
        ? { hold: true, progress: "恢复测试等待 Worker 重启" }
        : { content: "Worker 重启后运行已恢复" };
    }
    return undefined;
  };

  try {
    const first = await startInPage(extension, extension.page.url(), {
      prompt: "VAR_STATE_RESTART_SAVE",
    });
    await waitForCompletion(extension, first.runId);
    await check();
    expect(await extension.toolCalls("var_save")).toHaveLength(1);

    await stopExtensionWorkerWithoutNavigating(extension);
    await check();
    // The RPC handshake wakes a fresh MV3 Worker before the continued run.
    await extension.rpc("run.list", {});
    await extension.page.bringToFront();
    const second = await startInPage(extension, extension.page.url(), {
      prompt: "VAR_STATE_RESTART_LOAD",
      runId: first.runId,
    });
    expect(second.conversationId).toBe(first.conversationId);
    await waitForCompletion(extension, second.runId);
    await check();

    expect(loadedObservation).toEqual({
      ok: true,
      found: true,
      name: "checkpoint",
      value: expected,
    });
    expect(await extension.toolCalls("var_load")).toHaveLength(1);

    await extension.enableAutomaticRecovery();
    const recovering = await startInPage(extension, extension.page.url(), {
      prompt: "STATE_ACTIVE_RECOVERY",
    });
    await expect.poll(() => providerServer.requestCount("STATE_ACTIVE_RECOVERY")).toBe(1);
    await check();
    await extension.reload();
    await check();
    await expect
      .poll(() => providerServer.requestCount("STATE_ACTIVE_RECOVERY"))
      .toBeGreaterThan(1);
    await waitForCompletion(extension, recovering.runId);
    expect(await extension.runStatuses()).toContain("completed");
  } finally {
    delete providerServer.agentResponder;
  }
});
