import {
  createId,
  domainError,
  ToolCallSchema,
  ToolDefinitionSchema,
  toolDefinitionDigest,
} from "@duoflow/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";

import { RpcClientError } from "../../platform/messaging/client";
import { peerAccess } from "../a2a/peer";
import { UserScriptExecutor, type UserScriptsApi } from "../enhanced-control/user-scripts";
import { resolveToolTimeoutMs, ToolDispatcher } from "./dispatcher";
import { GrantService } from "./grants";
import { ToolRegistry } from "./registry";

afterEach(() => vi.useRealTimers());

describe("the common tool execution boundary", () => {
  it.each(["timeout", "abort"] as const)(
    "keeps a returned tool from being replayed when result normalization ends in %s",
    async (interruption) => {
      const original = definition("delivery_fixture", "read");
      const tool = ToolDefinitionSchema.parse({
        ...original,
        runtime: { ...original.runtime, timeoutMs: 100 },
      });
      const call = await callFor(tool);
      const controller = new AbortController();
      let normalized: ((result: { observation: string }) => void) | undefined;
      let started: (() => void) | undefined;
      const normalizing = new Promise<void>((resolve) => {
        started = resolve;
      });
      const normalize = vi.fn(
        async () =>
          new Promise<{ observation: string }>((resolve) => {
            normalized = resolve;
            started?.();
          }),
      );
      const execute = vi.fn(async () => ({ observation: "operation already performed" }));
      const dispatcher = new ToolDispatcher(
        new ToolRegistry().register(tool, execute),
        new GrantService(memoryStorage()),
        undefined,
        undefined,
        normalize,
      );
      vi.useFakeTimers();
      const pending = dispatcher.dispatch(call, {
        mode: "autonomous",
        site: "https://fixture.test",
        signal: controller.signal,
      });
      await normalizing;
      if (interruption === "abort")
        controller.abort(new DOMException("Fixture stopped", "AbortError"));
      else await vi.advanceTimersByTimeAsync(100);
      const receipt = await pending;
      expect(receipt).toMatchObject({
        ok: false,
        error: { code: interruption === "abort" ? "ABORTED" : "TOOL_TIMEOUT" },
      });
      expect(JSON.parse(receipt.observation ?? "null")).toEqual({
        ok: false,
        code: "tool_result_delivery_interrupted",
        toolReturned: true,
        retryRecommended: false,
      });
      expect(normalize).toHaveBeenCalledOnce();
      expect(execute).toHaveBeenCalledOnce();
      const saved = JSON.stringify(receipt);
      normalized?.({ observation: "late normalized success" });
      await vi.advanceTimersByTimeAsync(1_000);
      expect(JSON.stringify(receipt)).toBe(saved);
      expect(execute).toHaveBeenCalledOnce();
      expect(vi.getTimerCount()).toBe(0);
    },
  );
  it("marks a returned side effect uncertain when result normalization fails", async () => {
    const tool = definition("normalization_failure_fixture");
    const execute = vi.fn(async () => ({ observation: "operation already performed" }));
    const normalize = vi.fn(async () => {
      throw new Error("projection failed");
    });
    const dispatcher = new ToolDispatcher(
      new ToolRegistry().register(tool, execute),
      new GrantService(memoryStorage()),
      undefined,
      undefined,
      normalize,
    );

    const result = await dispatcher.dispatch(await callFor(tool), {
      mode: "autonomous",
      site: "https://fixture.test",
    });

    expect(result).toMatchObject({
      ok: false,
      error: { code: "UNCERTAIN_SIDE_EFFECT", retryable: false },
    });
    expect(JSON.parse(result.observation ?? "null")).toMatchObject({
      ok: false,
      code: "tool_result_delivery_interrupted",
      toolReturned: true,
      retryRecommended: false,
    });
    expect(execute).toHaveBeenCalledOnce();
    expect(normalize).toHaveBeenCalledOnce();
  });
  it("keeps cancellation unconfirmed page work marked uncertain", async () => {
    const tool = definition("unconfirmed_page_cancellation");
    const run =
      Promise.withResolvers<
        Array<{ documentId: string; error?: string; frameId: number; result: unknown }>
      >();
    const cancellation =
      Promise.withResolvers<
        Array<{ documentId: string; error?: string; frameId: number; result: unknown }>
      >();
    const userScripts: UserScriptsApi = {
      getScripts: vi.fn(async () => []),
      execute: vi.fn((injection) => {
        const code = injection.js?.[0]?.code;
        return code === "run" ? run.promise : cancellation.promise;
      }),
      register: vi.fn(async () => undefined),
      unregister: vi.fn(async () => undefined),
    };
    const executor = new UserScriptExecutor(userScripts, async () => ({
      enabled: true,
      acknowledgedAt: 1,
    }));
    const execute = vi.fn((_call, context) =>
      executor.execute(
        { world: "MAIN", code: "run", abortCode: "cancel" },
        {
          runId: _call.runId,
          site: context.site,
          target: { tabId: 7, frameId: 0 },
          approvalGranted: true,
          ...(context.signal === undefined ? {} : { signal: context.signal }),
          ...(context.registerAbortConfirmation === undefined
            ? {}
            : { registerAbortConfirmation: context.registerAbortConfirmation }),
        },
      ),
    );
    const dispatcher = new ToolDispatcher(
      new ToolRegistry().register(tool, execute),
      new GrantService(memoryStorage()),
    );
    const controller = new AbortController();
    const pending = dispatcher.dispatch(await callFor(tool), {
      mode: "autonomous",
      site: "https://fixture.test",
      signal: controller.signal,
    });
    await vi.waitFor(() => expect(userScripts.execute).toHaveBeenCalledOnce());
    controller.abort(new DOMException("Fixture stopped", "AbortError"));
    await vi.waitFor(() => expect(userScripts.execute).toHaveBeenCalledTimes(2));
    run.resolve([{ documentId: "doc_1", frameId: 0, result: "late success" }]);
    let settled = false;
    void pending.then(
      () => {
        settled = true;
      },
      () => {
        settled = true;
      },
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(settled).toBe(false);

    cancellation.reject(new Error("User Scripts API became unavailable"));
    const result = await pending;
    expect(result).toMatchObject({ ok: false, error: { code: "UNCERTAIN_SIDE_EFFECT" } });
    expect(execute).toHaveBeenCalledOnce();
  });
  it("keeps a timed-out page operation uncertain when its abort is not confirmed", async () => {
    vi.useFakeTimers();
    const base = definition("timed_out_page_cancellation");
    const tool = ToolDefinitionSchema.parse({
      ...base,
      runtime: { ...base.runtime, timeoutMs: 100 },
    });
    const confirmation = Promise.withResolvers<ReturnType<typeof domainError> | undefined>();
    const started = Promise.withResolvers<void>();
    const ready = Promise.withResolvers<void>();
    const execution = Promise.withResolvers<{ observation: string }>();
    const execute = vi.fn(async (_call, context) => {
      started.resolve();
      await Promise.resolve();
      context.signal?.addEventListener(
        "abort",
        () => context.registerAbortConfirmation?.(confirmation.promise),
        { once: true },
      );
      ready.resolve();
      return execution.promise;
    });
    const dispatcher = new ToolDispatcher(
      new ToolRegistry().register(tool, execute),
      new GrantService(memoryStorage()),
    );
    const pending = dispatcher.dispatch(await callFor(tool), {
      mode: "autonomous",
      site: "https://fixture.test",
    });
    await started.promise;
    await ready.promise;
    await vi.advanceTimersByTimeAsync(100);
    confirmation.resolve(
      domainError("UNCERTAIN_SIDE_EFFECT", "Timed-out page cancellation was not confirmed", false),
    );

    await expect(pending).resolves.toMatchObject({
      ok: false,
      error: {
        code: "UNCERTAIN_SIDE_EFFECT",
        message: "Timed-out page cancellation was not confirmed",
        retryable: false,
      },
    });
    execution.resolve({ observation: "late page success" });
    await Promise.resolve();
    expect(execute).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });
  it.each(["", "about:blank", "chrome-extension://fixture/options.html"])(
    "keeps HTTP assets denied for a tool without HTTP origins at %s",
    async (site) => {
      const tool = definition("no_http_origins", "read");
      const normalize = vi.fn(async (result) => result);
      const dispatcher = new ToolDispatcher(
        new ToolRegistry().register(tool, async () => ({ observation: "image" })),
        new GrantService(memoryStorage()),
        undefined,
        undefined,
        normalize,
      );
      expect(
        await dispatcher.dispatch(await callFor(tool), { mode: "autonomous", site }),
      ).toMatchObject({ ok: true });
      expect(normalize).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ assetConnectOrigins: [] }),
      );
    },
  );
  it.each(["page", "user-script", "server", "companion", "background", "cdp", "content"])(
    "derives image origins for %s from declared permissions",
    async (executor) => {
      const original = definition("page_image", "read");
      const tool = ToolDefinitionSchema.parse({
        ...original,
        capability: { ...original.capability, executor, permissions: ["https://image.test"] },
      });
      const normalize = vi.fn(async (result) => result);
      const dispatcher = new ToolDispatcher(
        new ToolRegistry().register(tool, async () => ({ observation: "image" })),
        new GrantService(memoryStorage()),
        undefined,
        undefined,
        normalize,
      );
      expect(
        await dispatcher.dispatch(await callFor(tool), {
          mode: "autonomous",
          site: "https://fixture.test",
        }),
      ).toMatchObject({ ok: true });
      expect(normalize).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          assetConnectOrigins: ["https://fixture.test", "https://image.test"],
        }),
      );
    },
  );
  it.each(["page", "user-script", "server", "companion", "background", "cdp", "content"])(
    "grants all origins explicitly for %s <all_urls> tools",
    async (executor) => {
      const original = definition("page_all_urls", "read");
      const tool = ToolDefinitionSchema.parse({
        ...original,
        capability: {
          ...original.capability,
          executor,
          permissions: ["<all_urls>", "https://image.test"],
        },
      });
      const normalize = vi.fn(async (result) => result);
      const dispatcher = new ToolDispatcher(
        new ToolRegistry().register(tool, async () => ({ observation: "image" })),
        new GrantService(memoryStorage()),
        undefined,
        undefined,
        normalize,
      );
      expect(
        await dispatcher.dispatch(await callFor(tool), {
          mode: "autonomous",
          site: "https://fixture.test",
        }),
      ).toMatchObject({ ok: true });
      // 关键：省略会被读成"未声明"从而全拒，所以 <all_urls> 必须显式传 "all"。
      expect(normalize).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ assetConnectOrigins: "all" }),
      );
    },
  );
  it("rejects a main-only tool from page UI before validation or execution", async () => {
    const tool = definition("main_only", "read"),
      execute = vi.fn(async () => ({ observation: "unexpected" })),
      validate = vi.fn();
    const registry = new ToolRegistry().register(tool, execute, undefined, undefined, validate);
    const dispatcher = new ToolDispatcher(registry, new GrantService(memoryStorage()));
    expect(
      await dispatcher.preflight(await callFor(tool), {
        mode: "autonomous",
        site: "https://fixture.test",
        surface: "page-ui",
        source: "page-ui",
      }),
    ).toMatchObject({ ok: false, error: { code: "PERMISSION_DENIED" } });
    expect(validate).not.toHaveBeenCalled();
    expect(execute).not.toHaveBeenCalled();
  });
  it("validates static schemas before issuing or consuming approval", async () => {
    const tool = definition("validated_write"),
      execute = vi.fn(async () => ({ observation: "unexpected" }));
    const registry = new ToolRegistry().register(tool, execute);
    const dispatcher = new ToolDispatcher(registry, new GrantService(memoryStorage()));
    expect(
      await dispatcher.preflight(await callFor(tool, { unexpected: "value" }), {
        mode: "guarded",
        site: "https://fixture.test",
      }),
    ).toMatchObject({ ok: false, error: { code: "INVALID_MESSAGE" } });
    expect(execute).not.toHaveBeenCalled();
  });
  it.each(["subagent", "translation"] as const)(
    "forces %s to read-only even when the caller passes autonomous",
    async (surface) => {
      const tool = definition("mutating_readonly_surface"),
        execute = vi.fn(async () => ({ observation: "unexpected" }));
      const registry = new ToolRegistry().register(tool, execute);
      const dispatcher = new ToolDispatcher(registry, new GrantService(memoryStorage()));
      expect(
        await dispatcher.dispatch(await callFor(tool), {
          mode: "autonomous",
          fullAccessEnabled: true,
          site: "https://fixture.test",
          surface,
          source: "user",
        }),
      ).toMatchObject({ ok: false, error: { code: "PERMISSION_DENIED" } });
      expect(execute).not.toHaveBeenCalled();
    },
  );
  it("requires approval for A2A dispatch even with autonomous Full Access", async () => {
    const registry = new ToolRegistry();
    const get = vi.fn();
    peerAccess({ get } as unknown as chrome.storage.StorageArea).tool(registry);
    const tool = registry.get("delegate_a2a");
    if (!tool) throw new Error("Missing delegate tool");
    const dispatcher = new ToolDispatcher(registry, new GrantService(memoryStorage()));
    const context = {
      mode: "autonomous" as const,
      fullAccessEnabled: true,
      surface: "agent" as const,
      source: "user" as const,
      site: "https://fixture.test",
    };
    const call = await callFor(tool.definition, {
      action: "send",
      text: "test",
      endpoint: "https://example.test/agent",
    });
    expect(await dispatcher.requiresApproval(call, context)).toBe(true);
    expect(await dispatcher.dispatch(call, context)).toMatchObject({
      ok: false,
      error: { code: "APPROVAL_REQUIRED" },
    });
    expect(get).not.toHaveBeenCalled();
  });
  it("uses a dynamic tool's mandatory approval predicate before granting autonomous execution", async () => {
    const tool = definition("resolved_confirmation", "read"),
      execute = vi.fn(async () => ({ observation: "unexpected" }));
    const dispatcher = new ToolDispatcher(
      new ToolRegistry(),
      new GrantService(memoryStorage()),
      async () => ({ definition: tool, execute, requiresApproval: () => true }),
    );
    const call = await callFor(tool),
      context = {
        mode: "autonomous" as const,
        fullAccessEnabled: true,
        surface: "agent" as const,
        source: "user" as const,
        site: "https://fixture.test",
      };
    expect(await dispatcher.requiresApproval(call, context)).toBe(true);
    expect(await dispatcher.dispatch(call, context)).toMatchObject({
      ok: false,
      error: { code: "APPROVAL_REQUIRED" },
    });
    expect(execute).not.toHaveBeenCalled();
  });
  it("times out a hung validator before execution and discards its late success", async () => {
    vi.useFakeTimers();
    const tool = definition("hung_validation", "read"),
      execute = vi.fn(async () => ({ observation: "unexpected" }));
    const entered = Promise.withResolvers<void>(),
      release = Promise.withResolvers<void>();
    const registry = new ToolRegistry().register(tool, execute, undefined, undefined, async () => {
      entered.resolve();
      await release.promise;
    });
    const dispatcher = new ToolDispatcher(registry, new GrantService(memoryStorage()));
    const pending = dispatcher.dispatch(await callFor(tool), {
      mode: "autonomous",
      site: "https://fixture.test",
    });
    await entered.promise;
    await vi.advanceTimersByTimeAsync(60000);
    expect(await pending).toMatchObject({ ok: false, error: { code: "TOOL_TIMEOUT" } });
    release.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(execute).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
  it("retains the first cancellation outcome and releases the preflight timer", async () => {
    vi.useFakeTimers();
    const tool = definition("aborted_validation", "read"),
      execute = vi.fn(async () => ({ observation: "unexpected" }));
    const entered = Promise.withResolvers<void>(),
      release = Promise.withResolvers<void>(),
      cancel = new AbortController();
    const registry = new ToolRegistry().register(tool, execute, undefined, undefined, async () => {
      entered.resolve();
      await release.promise;
    });
    const dispatcher = new ToolDispatcher(registry, new GrantService(memoryStorage()));
    const pending = dispatcher.dispatch(await callFor(tool), {
      mode: "autonomous",
      site: "https://fixture.test",
      signal: cancel.signal,
    });
    await entered.promise;
    cancel.abort();
    expect(await pending).toMatchObject({ ok: false, error: { code: "ABORTED" } });
    await vi.advanceTimersByTimeAsync(60000);
    release.resolve();
    await Promise.resolve();
    expect(execute).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
  it("settles cancellation during a hung resolver and never validates or dispatches its late result", async () => {
    const tool = definition("late_resolver", "read"),
      execute = vi.fn(async () => ({ observation: "unexpected" })),
      validate = vi.fn();
    const resolved = Promise.withResolvers<{
      definition: typeof tool;
      execute: typeof execute;
      validateInput: typeof validate;
    }>();
    const resolving = vi.fn(() => resolved.promise),
      cancel = new AbortController();
    const dispatcher = new ToolDispatcher(
      new ToolRegistry(),
      new GrantService(memoryStorage()),
      resolving,
    );
    const pending = dispatcher.preflight(await callFor(tool), {
      mode: "autonomous",
      site: "https://fixture.test",
      signal: cancel.signal,
    });
    await vi.waitFor(() => expect(resolving).toHaveBeenCalled());
    cancel.abort();
    const result = await Promise.race([
      pending,
      new Promise((resolve) => setTimeout(() => resolve("hung"), 30)),
    ]);
    resolved.resolve({ definition: tool, execute, validateInput: validate });
    await pending;
    expect(result).toMatchObject({ ok: false, error: { code: "ABORTED" } });
    expect(validate).not.toHaveBeenCalled();
    expect(execute).not.toHaveBeenCalled();
  });
});

function definition(name: string, effect: "read" | "reversible-write" = "reversible-write") {
  return ToolDefinitionSchema.parse({
    name,
    description: "fixture",
    parameters: { type: "object", properties: {}, additionalProperties: false },
    capability: {
      scope: "page",
      effect,
      risk: effect === "read" ? "low" : "high",
      executor: "background",
      replay: "safe",
      permissions: [],
    },
    runtime: { outputTrust: "generated-data", timeoutMs: 10_000, surfaces: ["agent"] },
  });
}

async function callFor(definitionInput: ReturnType<typeof definition>, argumentsInput = {}) {
  return ToolCallSchema.parse({
    id: createId("tool"),
    runId: createId("run"),
    name: definitionInput.name,
    arguments: argumentsInput,
    capability: definitionInput.capability,
    definitionDigest: await toolDefinitionDigest(definitionInput),
    status: "planned",
    idempotencyKey: crypto.randomUUID(),
    createdAt: 1,
    updatedAt: 1,
  });
}

describe("RPC tool error propagation", () => {
  it("preserves the stale-document code without returning page error payloads", async () => {
    const tool = definition("page_snapshot", "read");
    const registry = new ToolRegistry().register(tool, async () => {
      throw new RpcClientError({
        code: "STALE_TARGET",
        message: "fixture-private-message",
        retryable: true,
        details: { body: "fixture-private-body" },
      });
    });
    const dispatcher = new ToolDispatcher(registry, new GrantService(memoryStorage()));
    await expect(
      dispatcher.dispatch(await callFor(tool), { site: "https://fixture.test", mode: "guarded" }),
    ).resolves.toMatchObject({
      ok: false,
      error: { code: "STALE_TARGET", message: "页面文档已更新，请重新读取", retryable: true },
    });
    const outcome = await dispatcher.dispatch(await callFor(tool), {
      site: "https://fixture.test",
      mode: "guarded",
    });
    expect(JSON.stringify(outcome)).not.toContain("fixture-private");
  });

  it("preserves domain RpcClientError messages while keeping generic fallback for transport failures", async () => {
    const tool = definition("press_key", "reversible-write");
    const domainRegistry = new ToolRegistry().register(tool, async () => {
      throw new RpcClientError({
        code: "PERMISSION_DENIED",
        message: "后台标签页无法接收键盘焦点，请改用滚动或切换到该标签页",
        retryable: false,
      });
    });
    const domainDispatcher = new ToolDispatcher(domainRegistry, new GrantService(memoryStorage()));
    await expect(
      domainDispatcher.dispatch(await callFor(tool), {
        site: "https://fixture.test",
        mode: "autonomous",
      }),
    ).resolves.toMatchObject({
      ok: false,
      error: {
        code: "PERMISSION_DENIED",
        message: "后台标签页无法接收键盘焦点，请改用滚动或切换到该标签页",
        retryable: false,
      },
    });

    const timeoutRegistry = new ToolRegistry().register(tool, async () => {
      throw new RpcClientError({
        code: "TOOL_TIMEOUT",
        message: "raw timeout",
        retryable: true,
      });
    });
    const timeoutDispatcher = new ToolDispatcher(
      timeoutRegistry,
      new GrantService(memoryStorage()),
    );
    await expect(
      timeoutDispatcher.dispatch(await callFor(tool), {
        site: "https://fixture.test",
        mode: "autonomous",
      }),
    ).resolves.toMatchObject({
      ok: false,
      error: {
        code: "TOOL_TIMEOUT",
        message: "页面暂时没有响应（可能正在加载或跳转），稍后可重试",
        retryable: true,
      },
    });

    const invalidMessageRegistry = new ToolRegistry().register(tool, async () => {
      throw new RpcClientError({
        code: "INVALID_MESSAGE",
        message: "textRef 与 selector 不能同时传入",
        retryable: false,
      });
    });
    const invalidMessageDispatcher = new ToolDispatcher(
      invalidMessageRegistry,
      new GrantService(memoryStorage()),
    );
    await expect(
      invalidMessageDispatcher.dispatch(await callFor(tool), {
        site: "https://fixture.test",
        mode: "autonomous",
      }),
    ).resolves.toMatchObject({
      ok: false,
      error: {
        code: "INVALID_MESSAGE",
        message: "textRef 与 selector 不能同时传入",
        retryable: false,
      },
    });
  });
});

describe("tool timeout contracts", () => {
  it("derives llm_process timeout from timeoutSec and leaves cleanup grace", async () => {
    const definition = ToolDefinitionSchema.parse({
      name: "llm_process",
      description: "fixture",
      parameters: { type: "object", properties: {} },
      capability: {
        scope: "page",
        effect: "read",
        risk: "low",
        executor: "background",
        replay: "safe",
        permissions: [],
      },
      runtime: { outputTrust: "generated-data", timeoutMs: 300_000, surfaces: ["agent"] },
    });
    const call = ToolCallSchema.parse({
      id: createId("tool"),
      runId: createId("run"),
      name: "llm_process",
      arguments: { timeoutSec: 600 },
      capability: definition.capability,
      definitionDigest: await toolDefinitionDigest(definition),
      status: "planned",
      idempotencyKey: crypto.randomUUID(),
      createdAt: 1,
      updatedAt: 1,
    });
    expect(resolveToolTimeoutMs(definition, { ...call, arguments: {} })).toBe(182_000);
    expect(resolveToolTimeoutMs(definition, { ...call, arguments: { timeoutSec: 0.5 } })).toBe(
      2_500,
    );
    expect(resolveToolTimeoutMs(definition, call)).toBe(602_000);
  });

  it("leaves a deadline grace after the pending receipt for a waited background tab task", async () => {
    const openTab = ToolDefinitionSchema.parse({
      ...definition("open_tab"),
      runtime: { ...definition("open_tab").runtime, timeoutMs: 300_000 },
    });
    const crossPage = ToolDefinitionSchema.parse({
      ...definition("cross_page"),
      runtime: { ...definition("cross_page").runtime, timeoutMs: 300_000 },
    });
    const openTabWait = await callFor(openTab, { url: "https://example.test", wait: true });
    const openTabDispatch = await callFor(openTab, { url: "https://example.test", wait: false });
    const crossPageWait = await callFor(crossPage, { action: "send", mode: "run", wait: true });

    expect(resolveToolTimeoutMs(openTab, openTabDispatch)).toBe(300_000);
    expect(resolveToolTimeoutMs(openTab, openTabWait)).toBe(305_000);
    expect(resolveToolTimeoutMs(crossPage, crossPageWait)).toBe(300_000);
  });

  it("allows an approved research read tool and passes the host-owned task cycle", async () => {
    const tool = definition("web_search", "read");
    const registry = new ToolRegistry();
    let observedTaskCycleId: string | undefined;
    registry.register(tool, async (_call, context) => {
      observedTaskCycleId = context.taskCycleId;
      return { observation: "ok" };
    });
    const dispatcher = new ToolDispatcher(registry, new GrantService(memoryStorage()));

    await expect(
      dispatcher.dispatch(await callFor(tool), {
        mode: "autonomous",
        site: "https://example.test",
        surface: "agent",
        researchMode: true,
        taskCycleId: createId("message"),
      }),
    ).resolves.toMatchObject({ ok: true });
    expect(observedTaskCycleId).toMatch(/^message_/u);
  });

  it("denies unlisted writes in research mode before dispatch, even when autonomous", async () => {
    const tool = definition("custom_research_writer");
    const execute = vi.fn(async () => ({ observation: "must not run" }));
    const dispatcher = new ToolDispatcher(
      new ToolRegistry().register(tool, execute),
      new GrantService(memoryStorage()),
    );

    await expect(
      dispatcher.dispatch(await callFor(tool), {
        mode: "autonomous",
        site: "https://example.test",
        source: "user",
        surface: "agent",
        researchMode: true,
        taskCycleId: createId("message"),
      }),
    ).resolves.toMatchObject({ ok: false, error: { code: "PERMISSION_DENIED" } });
    expect(execute).not.toHaveBeenCalled();
  });

  it("confines research output writes to the current task cycle directory", async () => {
    const baseTool = definition("file_system");
    const tool = ToolDefinitionSchema.parse({
      ...baseTool,
      parameters: {
        type: "object",
        properties: { action: { type: "string" }, path: { type: "string" } },
        required: ["action", "path"],
        additionalProperties: false,
      },
    });
    const execute = vi.fn(async () => ({ observation: "saved" }));
    const dispatcher = new ToolDispatcher(
      new ToolRegistry().register(tool, execute),
      new GrantService(memoryStorage()),
    );
    const taskCycleId = "message_fixture";

    await expect(
      dispatcher.dispatch(
        await callFor(tool, {
          action: "write",
          path: `research/${taskCycleId}/sources.jsonl`,
        }),
        {
          mode: "autonomous",
          site: "https://example.test",
          source: "user",
          surface: "agent",
          researchMode: true,
          taskCycleId,
        },
      ),
    ).resolves.toMatchObject({ ok: true });
    expect(execute).toHaveBeenCalledOnce();

    execute.mockClear();
    await expect(
      dispatcher.dispatch(
        await callFor(tool, {
          action: "write",
          path: `research/${taskCycleId}/../../outside.md`,
        }),
        {
          mode: "autonomous",
          site: "https://example.test",
          source: "user",
          surface: "agent",
          researchMode: true,
          taskCycleId,
        },
      ),
    ).resolves.toMatchObject({ ok: false, error: { code: "PERMISSION_DENIED" } });
    expect(execute).not.toHaveBeenCalled();
  });
});

describe("explicit failure receipts", () => {
  it("reports returned ok:false as a failure while retaining its original receipt", async () => {
    const tool = definition("receipt", "read");
    const registry = new ToolRegistry();
    const receipt = JSON.stringify({
      ok: false,
      code: "not_found",
      error: "目标不存在",
      fileRef: "ref-original",
    });
    registry.register(tool, async () => ({ observation: receipt }));
    const dispatcher = new ToolDispatcher(registry, new GrantService(memoryStorage()));
    const result = await dispatcher.dispatch(await callFor(tool), {
      mode: "read_only",
      site: "https://example.test",
    });
    expect(result).toMatchObject({
      ok: false,
      observation: receipt,
      error: { message: "目标不存在" },
    });
  });

  it("extracts a nested failure message without discarding the original receipt", async () => {
    const tool = definition("nested_receipt", "read");
    const receipt = JSON.stringify({
      ok: false,
      error: { code: "not_found", message: "nested failure" },
    });
    const execute = vi.fn(async () => ({ observation: receipt }));
    const dispatcher = new ToolDispatcher(
      new ToolRegistry().register(tool, execute),
      new GrantService(memoryStorage()),
    );

    await expect(
      dispatcher.dispatch(await callFor(tool), {
        mode: "read_only",
        site: "https://example.test",
      }),
    ).resolves.toMatchObject({
      ok: false,
      error: { code: "INTERNAL", message: "nested failure" },
      observation: receipt,
    });
  });
});

describe("prepared approval contexts", () => {
  it("allows registered approval hooks to use non-Apps context kinds", async () => {
    const tool = definition("prepared_approval_fixture");
    const approvalContext = {
      kind: "callable_script" as const,
      scriptId: "script-fixture",
      revision: 1,
      sourceHash: `sha256:${"a".repeat(64)}`,
      documentId: "document-fixture",
      url: "https://example.test/",
    };
    const execute = vi.fn(async () => ({ observation: "approved" }));
    const registry = new ToolRegistry().register(tool, execute, undefined, undefined, undefined);
    const registered = registry.get(tool.name);
    if (!registered) throw new Error("fixture tool was not registered");
    registered.prepareApproval = async () => approvalContext;
    const grants = new GrantService(memoryStorage());
    const dispatcher = new ToolDispatcher(registry, grants);
    const planned = await callFor(tool);
    const context = { mode: "guarded" as const, site: "https://example.test" };
    const requirement = await dispatcher.approvalRequirement(planned, context);
    if (!requirement || typeof requirement !== "object")
      throw new Error("prepared approval context was not returned");
    const grant = await grants.issue({
      runId: planned.runId,
      sitePattern: "https://example.test/*",
      capabilities: [planned.name],
      definitionDigest: planned.definitionDigest,
      toolCallId: planned.id,
      ttlMs: 10_000,
      replayAllowed: false,
    });
    const approved = ToolCallSchema.parse({
      ...planned,
      approvalContext: requirement.context,
      approvalGrantId: grant.id,
    });

    await expect(dispatcher.dispatch(approved, context)).resolves.toMatchObject({ ok: true });
    expect(execute).toHaveBeenCalledWith(approved, expect.objectContaining({ approvalContext }));
  });
});

describe("full access policy", () => {
  it("bypasses ordinary guarded write approval only for the user main run", async () => {
    const write = definition("write_fixture");
    const registry = new ToolRegistry();
    let approvalGranted = false;
    registry.register(write, async (_call, context) => {
      approvalGranted = context.approvalGranted === true;
      return { observation: "ok" };
    });
    const dispatcher = new ToolDispatcher(registry, new GrantService(memoryStorage()));
    const call = await callFor(write);

    expect(
      await dispatcher.requiresApproval(call, {
        mode: "guarded",
        site: "https://example.test",
        fullAccessEnabled: true,
        source: "user",
        surface: "agent",
      }),
    ).toBe(false);
    await expect(
      dispatcher.dispatch(call, {
        mode: "guarded",
        site: "https://example.test",
        fullAccessEnabled: true,
        source: "user",
        surface: "agent",
      }),
    ).resolves.toMatchObject({ ok: true });
    expect(approvalGranted).toBe(true);
  });

  it("keeps read-only and untrusted runs outside full access while allowing server-remote full access", async () => {
    const write = definition("write_fixture");
    const registry = new ToolRegistry();
    registry.register(write, async () => ({ observation: "ok" }));
    const dispatcher = new ToolDispatcher(registry, new GrantService(memoryStorage()));
    const call = await callFor(write);

    expect(
      await dispatcher.requiresApproval(call, {
        mode: "read_only",
        site: "https://example.test",
        fullAccessEnabled: true,
        source: "user",
        surface: "agent",
      }),
    ).toBe(false);
    await expect(
      dispatcher.dispatch(call, {
        mode: "read_only",
        site: "https://example.test",
        fullAccessEnabled: true,
        source: "user",
        surface: "agent",
      }),
    ).resolves.toMatchObject({ ok: false, error: { code: "PERMISSION_DENIED" } });

    expect(
      await dispatcher.requiresApproval(call, {
        mode: "guarded",
        site: "https://example.test",
        fullAccessEnabled: true,
        source: "server-remote",
        surface: "agent",
      }),
    ).toBe(false);

    expect(
      await dispatcher.requiresApproval(call, {
        mode: "guarded",
        site: "https://example.test",
        fullAccessEnabled: false,
        source: "server-remote",
        surface: "agent",
      }),
    ).toBe(true);

    expect(
      await dispatcher.requiresApproval(call, {
        mode: "guarded",
        site: "https://example.test",
        fullAccessEnabled: true,
        surface: "agent",
      }),
    ).toBe(true);
  });

  it("allows user and server-remote autonomous configuration writes while retaining confirmation for guarded or unknown sources", async () => {
    const config = ToolDefinitionSchema.parse({
      ...definition("manage_agent_config"),
      parameters: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["set"] },
          scope: { type: "string" },
          changes: { type: "object" },
        },
        required: ["action", "changes"],
        additionalProperties: false,
      },
    });
    const registry = new ToolRegistry();
    registry.register(config, async () => ({ observation: "ok" }));
    const dispatcher = new ToolDispatcher(registry, new GrantService(memoryStorage()));
    const call = await callFor(config, { action: "set", scope: "global", changes: {} });
    const context = {
      mode: "autonomous" as const,
      site: "https://example.test",
      fullAccessEnabled: true,
      source: "user" as const,
      surface: "agent" as const,
    };
    for (const allowed of [context, { ...context, source: "server-remote" as const }]) {
      expect(await dispatcher.requiresApproval(call, allowed)).toBe(false);
      await expect(dispatcher.dispatch(call, allowed)).resolves.toMatchObject({ ok: true });
    }
    for (const restricted of [
      { ...context, mode: "guarded" as const, fullAccessEnabled: false },
      {
        ...context,
        mode: "guarded" as const,
        fullAccessEnabled: false,
        source: "server-remote" as const,
      },
      { ...context, source: "runtime" as const },
    ]) {
      expect(await dispatcher.requiresApproval(call, restricted)).toBe(true);
      await expect(dispatcher.dispatch(call, restricted)).resolves.toMatchObject({
        ok: false,
        error: { code: "APPROVAL_REQUIRED" },
      });
    }
  });

  it("dismisses blocking native dialogs on page tool timeout via onPageToolTimeout and surfaces a clear hint", async () => {
    const slowTool = ToolDefinitionSchema.parse({
      name: "page_snapshot",
      description: "Slow snapshot blocked by beforeunload",
      parameters: { type: "object", properties: {} },
      capability: {
        scope: "page",
        effect: "read",
        risk: "low",
        executor: "content",
        replay: "safe",
        permissions: [],
      },
      runtime: { outputTrust: "page", timeoutMs: 100, surfaces: ["agent"] },
    });
    const registry = new ToolRegistry().register(
      slowTool,
      async (_call, ctx) =>
        await new Promise((_resolve, reject) => {
          ctx.signal?.addEventListener("abort", () =>
            reject(new DOMException("Aborted", "AbortError")),
          );
        }),
    );
    const onPageToolTimeout = vi.fn(async () => ({
      dismissed: true,
      type: "beforeunload",
      message: "Leave site?",
    }));
    const dispatcher = new ToolDispatcher(
      registry,
      new GrantService(memoryStorage()),
      undefined,
      undefined,
      undefined,
      onPageToolTimeout,
    );
    const res = await dispatcher.dispatch(await callFor(slowTool), {
      site: "https://github.com/cosin2077/opendive",
      mode: "autonomous",
      target: { tabId: 77, frameId: 0, documentId: "doc-77", url: "https://github.com" },
    });
    expect(onPageToolTimeout).toHaveBeenCalledWith(77);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error.code).toBe("TOOL_TIMEOUT");
      expect(res.error.message).toContain("beforeunload");
      expect(res.error.message).toContain("dismissed");
    }
  });

  it("auto-normalizes snake_case <-> camelCase nested tool arguments (e.g. web_search_batch queries[0].max_results)", async () => {
    const registry = new ToolRegistry();
    const received: Record<string, unknown>[] = [];
    const batchTool = ToolDefinitionSchema.parse({
      name: "web_search_batch",
      description: "batch search",
      parameters: {
        type: "object",
        properties: {
          queries: {
            type: "array",
            minItems: 1,
            maxItems: 5,
            items: {
              type: "object",
              properties: {
                query: { type: "string" },
                subDomain: { type: "string" },
                maxResults: { type: "integer", minimum: 1, maximum: 10 },
              },
              required: ["query"],
              additionalProperties: false,
            },
          },
        },
        required: ["queries"],
        additionalProperties: false,
      },
      capability: {
        scope: "browser",
        effect: "read",
        risk: "low",
        executor: "background",
        replay: "safe",
        permissions: [],
      },
      runtime: { outputTrust: "web", timeoutMs: 10_000, surfaces: ["agent"] },
    });
    registry.register(batchTool, async (call) => {
      received.push(call.arguments);
      return { observation: "ok" };
    });
    const dispatcher = new ToolDispatcher(registry, new GrantService(memoryStorage()));
    const res = await dispatcher.dispatch(
      await callFor(batchTool, {
        queries: [{ query: "TypeScript", max_results: 5, sub_domain: "docs" }],
      }),
      { site: "https://example.com", mode: "autonomous" },
    );
    expect(res.ok).toBe(true);
    expect(received).toEqual([
      { queries: [{ query: "TypeScript", maxResults: 5, subDomain: "docs" }] },
    ]);
  });

  it("surfaces concise sanitized detail for unhandled non-DomainError tool failures", async () => {
    const registry = new ToolRegistry();
    const fetchTool = definition("unhandled_fetch_fixture", "read");
    registry.register(fetchTool, async () => {
      throw new TypeError(
        "Failed to fetch https://api.example.test/v1?token=secret123&ok=1 with Bearer abcdef.12345",
      );
    });
    const emptyTool = definition("unhandled_empty_fixture", "read");
    registry.register(emptyTool, async () => {
      throw "non-error-throw";
    });
    const dispatcher = new ToolDispatcher(registry, new GrantService(memoryStorage()));

    const fetchRes = await dispatcher.dispatch(await callFor(fetchTool), {
      site: "https://example.com",
      mode: "autonomous",
    });
    expect(fetchRes.ok).toBe(false);
    if (!fetchRes.ok) {
      expect(fetchRes.error.code).toBe("INTERNAL");
      expect(fetchRes.error.retryable).toBe(true);
      expect(fetchRes.error.message).toContain("TypeError: Failed to fetch");
      expect(fetchRes.error.message).toContain("token=[redacted]");
      expect(fetchRes.error.message).toContain("Bearer [redacted]");
      expect(fetchRes.error.message).not.toContain("secret123");
      expect(fetchRes.error.message).not.toContain("abcdef.12345");
    }

    const emptyRes = await dispatcher.dispatch(await callFor(emptyTool), {
      site: "https://example.com",
      mode: "autonomous",
    });
    expect(emptyRes).toMatchObject({
      ok: false,
      error: { code: "INTERNAL", message: "The tool execution failed", retryable: true },
    });
  });
});

function memoryStorage(): chrome.storage.StorageArea {
  const values = new Map<string, unknown>();
  return {
    get: async (keys?: string | string[] | object | null) => {
      if (typeof keys === "string") return { [keys]: values.get(keys) };
      if (Array.isArray(keys)) return Object.fromEntries(keys.map((key) => [key, values.get(key)]));
      return Object.fromEntries(values.entries());
    },
    set: async (items) => {
      for (const [key, value] of Object.entries(items)) values.set(key, value);
    },
    remove: async (keys) => {
      const list: string[] =
        typeof keys === "string" ? [keys] : Array.isArray(keys) ? (keys as string[]) : [];
      for (const key of list) values.delete(key);
    },
    clear: async () => values.clear(),
    getBytesInUse: async () => 0,
  } as chrome.storage.StorageArea;
}
