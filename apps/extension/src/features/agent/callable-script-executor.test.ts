import { createId } from "@web-assist/contracts";
import { describe, expect, it, vi } from "vitest";
import { createCallableScriptExecutor } from "./callable-script-executor";
import { normalizeLifecycleHook } from "./lifecycle-hooks";

it("allows successful lifecycle void results while callable functions require JSON", async () => {
  const hook = normalizeLifecycleHook({
    name: "生命周期",
    scope: "global",
    triggers: ["dom_ready"],
    source: "async()=>{}",
  });
  const validateTarget = vi.fn(async () => ({
    tabId: 1,
    frameId: 0,
    documentId: "doc",
    chromeDocumentId: "chrome-doc",
    url: "https://example.test/",
  }));
  const execute = vi.fn(async () => ({
    observation: JSON.stringify({ __webAssistLifecycleHookExecution: 1, ok: true }),
  }));
  const executor = createCallableScriptExecutor({
    executor: { execute },
    runtime: { issue: vi.fn() },
    fetchBroker: { issue: vi.fn() },
    blockedTools: new Set(),
    validateTarget,
    readCurrent: async () => hook,
    readResources: async () => undefined,
  });
  const context = {
    site: "https://example.test/",
    parentRunId: createId("run"),
    conversationId: createId("conversation"),
    source: "user" as const,
    approvalGranted: true,
  };
  expect(JSON.parse((await executor(hook, {}, context)).observation)).toMatchObject({
    ok: true,
    result: null,
  });
  const callable = normalizeLifecycleHook({
    ...hook,
    type: "callable",
    triggers: [],
    parameters: { type: "object", properties: {}, additionalProperties: false },
  });
  const callableExecutor = createCallableScriptExecutor({
    executor: { execute },
    runtime: { issue: vi.fn() },
    fetchBroker: { issue: vi.fn() },
    blockedTools: new Set(),
    validateTarget,
    readCurrent: async () => callable,
    readResources: async () => undefined,
  });
  await expect(callableExecutor(callable, {}, context)).rejects.toThrow();
});

describe("script target drift adapter", () => {
  it("checks the live URL synchronously immediately before invoking user source", async () => {
    const { lifecycleHookMainWorldCode } = await import("./lifecycle-hook-main-world");
    const code = lifecycleHookMainWorldCode(
      "async()=>{document.body.dataset.shouldNotRun='yes';return {ok:true}}",
      { type: "run_now", url: "https://stale.example/" },
      "doc",
      "exec-drift",
      {
        id: "hook_guard",
        name: "Guard",
        type: "callable",
        revision: 1,
        scope: "global",
        triggers: [],
        timeoutMs: 1000,
      },
    );
    const result = await new Function(`return ${code}`)();
    expect(result).toMatchObject({
      ok: false,
      error: { message: "Script target URL changed before invocation" },
    });
    expect(document.body.dataset.shouldNotRun).toBeUndefined();
  });
});
