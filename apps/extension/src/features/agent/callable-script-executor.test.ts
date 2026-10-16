import { createId } from "@web-assist/contracts";
import { describe, expect, it, vi } from "vitest";
import { createCallableScriptExecutor } from "./callable-script-executor";
import { normalizeLifecycleHook } from "./lifecycle-hooks";

describe("callable preparation budget", () => {
  it.each(["target", "resources", "runtime"] as const)(
    "settles timeout during %s preparation, releases grants and fences late preparation",
    async (stage) => {
      vi.useFakeTimers();
      let release!: () => void;
      const pending = new Promise<void>((resolve) => {
        release = resolve;
      });
      const hook = normalizeLifecycleHook({
        name: "预算",
        type: "callable",
        scope: "global",
        source: "async()=>({ok:true})",
        executionWorld: "USER_SCRIPT",
        triggers: [],
        parameters: { type: "object", properties: {}, additionalProperties: false },
        options: { timeoutMs: 1000 },
      });
      const target = {
        tabId: 1,
        frameId: 0,
        documentId: "doc",
        chromeDocumentId: "chrome-doc",
        url: "https://example.test/",
      };
      const revoke = vi.fn();
      const execute = vi.fn(async () => ({
        observation: JSON.stringify({ __webAssistLifecycleHookExecution: 1, ok: true, value: {} }),
      }));
      const fetchIssue = vi.fn(() => ({
        token: "fixture-fetch-grant",
        revoke: vi.fn(),
        result: Promise.resolve({ observation: "unused" }),
      }));
      const executor = createCallableScriptExecutor({
        executor: { execute },
        blockedTools: new Set(),
        validateTarget: async () => {
          if (stage === "target") await pending;
          return target;
        },
        readResources: async () => {
          if (stage === "resources") await pending;
          return undefined;
        },
        runtime: {
          issue: vi.fn(() => ({
            token: "fixture-runtime-grant",
            signal: new AbortController().signal,
            ready: stage === "runtime" ? pending : Promise.resolve(),
            revoke,
          })),
        },
        fetchBroker: { issue: fetchIssue },
        readCurrent: async () => hook,
      });
      let outcome = "pending";
      const operation = executor(
        hook,
        {},
        { site: target.url, parentRunId: createId("run"), source: "user", approvalGranted: true },
      );
      const observed = operation.then(
        () => {
          outcome = "executed";
        },
        (error: unknown) => {
          outcome =
            error && typeof error === "object" && "name" in error ? String(error.name) : "error";
        },
      );
      try {
        await vi.advanceTimersByTimeAsync(1001);
        expect(outcome).toBe("TimeoutError");
        expect(execute).not.toHaveBeenCalled();
        expect(fetchIssue).not.toHaveBeenCalled();
        if (stage === "runtime") expect(revoke).toHaveBeenCalledOnce();
      } finally {
        release();
        await observed;
        vi.useRealTimers();
      }
      expect(execute).not.toHaveBeenCalled();
      expect(fetchIssue).not.toHaveBeenCalled();
    },
  );
});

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
