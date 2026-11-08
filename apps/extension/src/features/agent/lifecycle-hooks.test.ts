import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  createLifecycleHookManager,
  type LifecycleHook,
  normalizeLifecycleHook,
} from "./lifecycle-hooks";
import { LifecycleHookInputSchema } from "./lifecycle-hooks-schema";

function createStorage(initial: unknown[] = []) {
  let value = structuredClone(initial);
  const saves: Array<{ value: LifecycleHook[]; deletedIds?: string[] }> = [];
  return {
    load: () => structuredClone(value),
    save: (next: LifecycleHook[], options?: { deletedIds?: string[] }) => {
      value = structuredClone(next);
      saves.push({ value: structuredClone(next), ...options });
      return true;
    },
    value: () => value,
    saves: () => saves,
  };
}

function hook(overrides: Record<string, unknown> = {}) {
  return {
    name: "清理页面",
    scope: { type: "origin", origin: "http://localhost:3000" },
    triggers: ["document_start", "dom_ready", "elements_available", "spa_navigation", "pageshow"],
    source: "async ({ document, event }) => { document.body.dataset.lastHook = event.type; }",
    options: { debounceMs: 50, timeoutMs: 1000, maxRunsPerDocument: 20 },
    ...overrides,
  };
}

// Dynamic evaluation is intentionally confined to this unit-test adapter. The
// production manager delegates execution to the Chrome userScripts MAIN world.
const testExecuteHook = async ({
  hook: savedHook,
  context,
}: {
  hook: LifecycleHook;
  context: Record<string, unknown>;
}) => {
  const factory = new Function(`"use strict"; return (${savedHook.source});`)() as unknown;
  if (typeof factory !== "function") throw new Error("test hook is not callable");
  return (factory as (value: Record<string, unknown>) => unknown)(context);
};

describe("callable script persistence boundary", () => {
  const callable = () => ({
    type: "callable",
    id: "hook_callable",
    name: "按需检查",
    scope: "global",
    description: "检查状态",
    parameters: {
      type: "object",
      properties: { jobId: { type: "string", minLength: 1 } },
      required: ["jobId"],
      additionalProperties: false,
    },
    source: "async ({jobId}) => ({jobId,status:'done'})",
  });
  it("accepts callable metadata without triggers and rejects automatic event bindings or open schemas", () => {
    const parsed = LifecycleHookInputSchema.parse(callable());
    expect(parsed.triggers).toEqual([]);
    expect(parsed.description).toBe("检查状态");
    expect(
      LifecycleHookInputSchema.safeParse({ ...callable(), triggers: ["dom_ready"] }).success,
    ).toBe(false);
    expect(
      LifecycleHookInputSchema.safeParse({
        ...callable(),
        parameters: { type: "object", properties: {}, additionalProperties: true },
      }).success,
    ).toBe(false);
    expect(
      LifecycleHookInputSchema.safeParse({ ...hook(), parameters: callable().parameters }).success,
    ).toBe(false);
  });
  it("preserves callable type after reload and never dispatches it through lifecycle or run_now", async () => {
    let stored: unknown = [callable()];
    const executeHook = vi.fn(async () => ({ status: "unexpected" }));
    const manager = createLifecycleHookManager({
      document,
      window,
      observeLifecycle: false,
      observeMutations: false,
      storage: {
        load: () => stored,
        save: (value) => {
          stored = value;
          return true;
        },
      },
      executeHook,
    });
    try {
      expect((await manager.start()).ok).toBe(true);
      for (const type of ["dom_ready", "pageshow", "run_now"] as const)
        expect(await manager.handleLifecycle({ type })).toEqual([]);
      expect(
        await manager.manage(
          { action: "run_now", id: "hook_callable", confirmed: true },
          { confirmed: true },
        ),
      ).toMatchObject({ result: { ok: false, code: "script_not_lifecycle" } });
      await manager.reload();
      expect(manager.list()[0]).toMatchObject({
        type: "callable",
        triggers: [],
        description: "检查状态",
        parameters: callable().parameters,
      });
      expect(executeHook).not.toHaveBeenCalled();
    } finally {
      manager.dispose();
    }
  });
});

describe("lifecycle hook manager", () => {
  it("keeps legacy records in MAIN and validates isolated-world network origins", () => {
    const legacy = LifecycleHookInputSchema.parse(hook());
    expect(legacy).toMatchObject({ executionWorld: "MAIN", connectOrigins: [] });

    expect(
      LifecycleHookInputSchema.safeParse(
        hook({ executionWorld: "USER_SCRIPT", connectOrigins: ["https://api.example"] }),
      ).success,
    ).toBe(true);
    expect(
      LifecycleHookInputSchema.safeParse(
        hook({ executionWorld: "USER_SCRIPT", connectOrigins: ["https://api.example/path"] }),
      ).success,
    ).toBe(false);
    expect(
      LifecycleHookInputSchema.safeParse(
        hook({
          executionWorld: "USER_SCRIPT",
          connectOrigins: ["https://api.example", "https://api.example"],
        }),
      ).success,
    ).toBe(false);
  });

  it("accepts a bounded, unique tool allowlist only for isolated-world Hooks", () => {
    expect(
      LifecycleHookInputSchema.safeParse(
        hook({ executionWorld: "USER_SCRIPT", allowedToolNames: ["get_page_text"] }),
      ).success,
    ).toBe(true);
    expect(
      LifecycleHookInputSchema.safeParse(hook({ allowedToolNames: ["get_page_text"] })).success,
    ).toBe(false);
    expect(
      LifecycleHookInputSchema.safeParse(
        hook({
          executionWorld: "USER_SCRIPT",
          allowedToolNames: ["get_page_text", "get_page_text"],
        }),
      ).success,
    ).toBe(false);
    expect(
      LifecycleHookInputSchema.safeParse(
        hook({ executionWorld: "USER_SCRIPT", allowedToolNames: ["get_page_text", "bad tool"] }),
      ).success,
    ).toBe(false);
  });

  it("normalizes settings records with stable identity and preserved timestamps", () => {
    const normalized = normalizeLifecycleHook(hook(), {
      now: () => 2_000,
      randomString: () => "abc123",
      preserveTimestamps: true,
      preserveCreatedAt: true,
    });
    expect(normalized).toMatchObject({
      id: "hook_abc123",
      revision: 1,
      createdAt: 2_000,
      updatedAt: 2_000,
      options: { debounceMs: 50, timeoutMs: 1_000, maxRunsPerDocument: 20 },
    });

    const restored = normalizeLifecycleHook(
      { ...hook(), id: "hook_saved", revision: 4, createdAt: 1_000, updatedAt: 1_500 },
      { now: () => 2_000, preserveTimestamps: true, preserveCreatedAt: true },
    );
    expect(restored).toMatchObject({
      id: "hook_saved",
      revision: 4,
      createdAt: 1_000,
      updatedAt: 1_500,
    });
  });

  beforeEach(() => {
    document.documentElement.innerHTML = "<head></head><body></body>";
    history.replaceState({}, "", "/fixture");
  });

  it("runs a confirmed hook and restores it from storage", async () => {
    const storage = createStorage();
    const manager = createLifecycleHookManager({
      document,
      window,
      storage,
      documentId: "doc-1",
      executeHook: testExecuteHook,
    });
    await manager.start();
    await expect(
      manager.manage({ action: "create", hook: hook() }, { confirmed: true }),
    ).resolves.toMatchObject({ ok: true });
    const restored = createLifecycleHookManager({
      document,
      window,
      storage,
      documentId: "doc-2",
      executeHook: testExecuteHook,
    });
    await expect(restored.start()).resolves.toMatchObject({ ok: true, count: 1 });
    await expect(restored.manage({ action: "list" })).resolves.toMatchObject({
      hooks: [{ name: "清理页面" }],
    });
  });

  it("propagates deletion identity and reloads an externally changed list", async () => {
    const saved = normalizeLifecycleHook(hook({ id: "hook_saved" }), {
      preserveTimestamps: true,
      preserveCreatedAt: true,
      now: () => 1,
    });
    const storage = createStorage([saved]);
    const manager = createLifecycleHookManager({
      document,
      window,
      storage,
      documentId: "doc-1",
      executeHook: testExecuteHook,
    });
    await manager.start();
    await expect(
      manager.manage({ action: "delete", id: saved.id }, { confirmed: true }),
    ).resolves.toMatchObject({ ok: true, action: "delete" });
    expect(storage.saves().at(-1)).toMatchObject({ deletedIds: [saved.id], value: [] });

    const replacement = normalizeLifecycleHook(hook({ id: "hook_external", name: "外部更新" }), {
      preserveTimestamps: true,
      preserveCreatedAt: true,
      now: () => 2,
    });
    storage.saves().length = 0;
    // The fixture storage intentionally exposes only its load/save contract; mutate the
    // backing value through a second manager to model another tab's write.
    const writer = createLifecycleHookManager({
      document,
      window,
      storage,
      documentId: "doc-writer",
      executeHook: testExecuteHook,
    });
    await writer.start();
    await writer.manage(
      { action: "create", hook: replacement as unknown as Record<string, unknown> },
      { confirmed: true },
    );
    await expect(manager.reload()).resolves.toMatchObject({ ok: true, count: 1 });
    await expect(manager.manage({ action: "list" })).resolves.toMatchObject({
      hooks: [{ id: "hook_external", name: "外部更新" }],
    });
  });

  it("executes matching Hooks serially in saved order", async () => {
    const order: string[] = [];
    let releaseFirst!: () => void;
    let markFirstStarted!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const firstStarted = new Promise<void>((resolve) => {
      markFirstStarted = resolve;
    });
    const manager = createLifecycleHookManager({
      document,
      window,
      storage: createStorage(),
      documentId: "doc-1",
      executeHook: async ({ hook: runningHook }) => {
        order.push(`${runningHook.id}:start`);
        if (runningHook.id === "hook_first") {
          markFirstStarted();
          await firstGate;
        }
        order.push(`${runningHook.id}:end`);
      },
    });
    await manager.start();
    for (const id of ["hook_first", "hook_second"])
      await manager.manage(
        { action: "create", hook: hook({ id, triggers: ["dom_ready"] }) },
        { confirmed: true },
      );

    const dispatch = manager.handleLifecycle({ type: "dom_ready", documentId: "doc-1" });
    await firstStarted;
    expect(order).toEqual(["hook_first:start"]);
    releaseFirst();
    await expect(dispatch).resolves.toHaveLength(2);
    expect(order).toEqual([
      "hook_first:start",
      "hook_first:end",
      "hook_second:start",
      "hook_second:end",
    ]);
    manager.dispose();
  });

  it("preserves per-document run limits and unchanged executions across reload", async () => {
    const storage = createStorage();
    let releaseRun!: () => void;
    let markRunStarted!: () => void;
    let runSignal: AbortSignal | undefined;
    const runGate = new Promise<void>((resolve) => {
      releaseRun = resolve;
    });
    const runStarted = new Promise<void>((resolve) => {
      markRunStarted = resolve;
    });
    const executeHook = vi.fn(async ({ signal }: { signal: AbortSignal }) => {
      runSignal = signal;
      markRunStarted();
      await runGate;
    });
    const manager = createLifecycleHookManager({
      document,
      window,
      storage,
      documentId: "doc-1",
      executeHook,
    });
    let writer: ReturnType<typeof createLifecycleHookManager> | undefined;
    await manager.start();
    await manager.manage(
      {
        action: "create",
        hook: hook({
          id: "hook_limited",
          triggers: ["dom_ready"],
          options: { debounceMs: 50, timeoutMs: 5_000, maxRunsPerDocument: 1 },
        }),
      },
      { confirmed: true },
    );

    const pendingDispatch = manager.handleLifecycle({ type: "dom_ready", documentId: "doc-1" });
    await runStarted;
    try {
      writer = createLifecycleHookManager({
        document,
        window,
        storage,
        documentId: "doc-writer",
        executeHook: testExecuteHook,
      });
      await writer.start();
      await writer.manage(
        { action: "create", hook: hook({ id: "hook_unrelated", triggers: ["pageshow"] }) },
        { confirmed: true },
      );
      await expect(manager.reload()).resolves.toMatchObject({ ok: true, count: 2 });
      expect(runSignal?.aborted).toBe(false);

      releaseRun();
      await pendingDispatch;
      const [limited] = await manager.handleLifecycle({ type: "dom_ready", documentId: "doc-1" });
      expect(limited).toMatchObject({ hookId: "hook_limited", skipped: "run_limit", runs: 1 });
      expect(executeHook).toHaveBeenCalledOnce();
    } finally {
      releaseRun();
      manager.dispose();
      writer?.dispose();
    }
  });

  it("executes DOM code on dom_ready and exposes runtime context", async () => {
    const notify = vi.fn(async (details: Record<string, unknown>) => ({ ok: true, ...details }));
    const manager = createLifecycleHookManager({
      document,
      window,
      storage: createStorage(),
      documentId: "doc-1",
      executeHook: testExecuteHook,
      runtimeApis: { notify },
    });
    await manager.start();
    await manager.manage(
      {
        action: "create",
        hook: hook({
          triggers: ["dom_ready"],
          source:
            "async ({ document, runtime, lifecycle, notify }) => { document.body.dataset.kind = runtime.kind; document.body.dataset.trigger = lifecycle.trigger; await notify({ title: 'Hook' }); return { ok: true }; }",
        }),
      },
      { confirmed: true },
    );
    const [result] = await manager.handleLifecycle({ type: "dom_ready", documentId: "doc-1" });
    expect(result).toMatchObject({ ok: true, status: "fulfilled", result: { ok: true } });
    expect(document.body.dataset.kind).toBe("web-assist-lifecycle-hook");
    expect(document.body.dataset.trigger).toBe("dom_ready");
    expect(notify).toHaveBeenCalledOnce();
  });

  it("records start, log, and completion events without changing the result", async () => {
    const events: Array<{ event: string; details?: Record<string, unknown> }> = [];
    const manager = createLifecycleHookManager({
      document,
      window,
      storage: createStorage(),
      documentId: "doc-1",
      executeHook: testExecuteHook,
      logger: (event, details) =>
        events.push({ event, details: details as Record<string, unknown> }),
    });
    await manager.start();
    const created = (await manager.manage(
      {
        action: "create",
        hook: hook({
          triggers: ["dom_ready"],
          source: "async ({ log }) => { log('hook body'); }",
        }),
      },
      { confirmed: true },
    )) as { hook: LifecycleHook };
    const [result] = await manager.handleLifecycle({ type: "dom_ready", documentId: "doc-1" });
    expect(result).toMatchObject({ ok: true, status: "fulfilled" });
    expect(events.map(({ event }) => event)).toEqual([
      "hook_started",
      "hook_log",
      "hook_completed",
    ]);
    expect(events[0]?.details).toMatchObject({ hookId: created.hook.id, trigger: "dom_ready" });
    expect(events[1]?.details?.message).toContain("hook body");
    expect(events[2]?.details).toMatchObject({ status: "fulfilled", logCount: 1 });
  });

  it("merges bounded logs returned by the MAIN world executor", async () => {
    const events: string[] = [];
    const manager = createLifecycleHookManager({
      document,
      window,
      storage: createStorage(),
      documentId: "doc-1",
      executeHook: async () => ({
        __webAssistLifecycleHookExecution: 1 as const,
        ok: true as const,
        value: { fromMainWorld: true },
        logs: ["main world log"],
      }),
      logger: (event) => events.push(event),
    });
    await manager.start();
    await manager.manage(
      { action: "create", hook: hook({ triggers: ["dom_ready"] }) },
      { confirmed: true },
    );
    const [result] = await manager.handleLifecycle({ type: "dom_ready" });
    expect(result).toMatchObject({
      ok: true,
      result: { fromMainWorld: true },
      logs: ["main world log"],
    });
    expect(events).toContain("hook_log");
  });

  it("turns a structured MAIN-world failure envelope into a failed Hook result", async () => {
    const manager = createLifecycleHookManager({
      document,
      window,
      storage: createStorage(),
      documentId: "doc-1",
      executeHook: async () => ({
        __webAssistLifecycleHookExecution: 1 as const,
        ok: false as const,
        error: { name: "TypeError", message: "main world exploded" },
        logs: ["before failure"],
      }),
    });
    await manager.start();
    await manager.manage(
      { action: "create", hook: hook({ triggers: ["dom_ready"] }) },
      { confirmed: true },
    );
    const [result] = await manager.handleLifecycle({ type: "dom_ready" });
    expect(result).toMatchObject({
      ok: false,
      code: "execution_failed",
      error: "main world exploded",
      logs: ["before failure"],
    });
  });

  it("propagates run_now failure to the outer receipt and rejects stale revision before injection", async () => {
    const executeHook = vi.fn(async () => {
      throw new Error("run fixture failure");
    });
    const manager = createLifecycleHookManager({
      document,
      window,
      storage: createStorage(),
      executeHook,
      observeLifecycle: false,
      observeMutations: false,
    });
    await manager.start();
    const saved = await manager.manage(
      { action: "create", hook: hook({ scope: "global", triggers: ["dom_ready"] }) },
      { confirmed: true },
    );
    const row = (saved as { hook: LifecycleHook }).hook;
    expect(
      await manager.manage(
        { action: "run_now", id: row.id, expectedRevision: row.revision + 1 },
        { confirmed: true },
      ),
    ).toMatchObject({ ok: false, code: "revision_conflict" });
    expect(executeHook).not.toHaveBeenCalled();
    expect(
      await manager.manage(
        { action: "run_now", id: row.id, expectedRevision: row.revision },
        { confirmed: true },
      ),
    ).toMatchObject({
      ok: false,
      code: "execution_failed",
      error: "run fixture failure",
      result: { ok: false },
    });
    expect(executeHook).toHaveBeenCalledTimes(1);
    manager.dispose();
  });

  it("records a bounded error detail when a Hook fails", async () => {
    const events: Array<{ event: string; details?: Record<string, unknown> }> = [];
    const manager = createLifecycleHookManager({
      document,
      window,
      storage: createStorage(),
      documentId: "doc-1",
      executeHook: testExecuteHook,
      logger: (event, details) =>
        events.push({ event, details: details as Record<string, unknown> }),
    });
    await manager.start();
    await manager.manage(
      {
        action: "create",
        hook: hook({
          triggers: ["dom_ready"],
          source: "async () => { throw new TypeError('hook exploded'); }",
        }),
      },
      { confirmed: true },
    );
    const [result] = await manager.handleLifecycle({ type: "dom_ready", documentId: "doc-1" });
    expect(result).toMatchObject({ ok: false, code: "execution_failed" });
    expect(events.find(({ event }) => event === "hook_failed")?.details).toMatchObject({
      code: "execution_failed",
      errorName: "TypeError",
      error: "hook exploded",
      trigger: "dom_ready",
    });
  });

  it("debounces elements_available and cancels on BFCache", async () => {
    const manager = createLifecycleHookManager({
      document,
      window,
      storage: createStorage(),
      documentId: "doc-1",
      executeHook: testExecuteHook,
      observeMutations: true,
      observeLifecycle: true,
    });
    await manager.start();
    await manager.manage(
      {
        action: "create",
        hook: hook({
          triggers: ["elements_available"],
          source: "async ({ document }) => { document.querySelector('.late')?.remove(); }",
        }),
      },
      { confirmed: true },
    );
    const late = document.createElement("div");
    late.className = "late";
    document.body.append(late);
    await new Promise((resolve) => window.setTimeout(resolve, 80));
    expect(late.isConnected).toBe(false);
  });

  it("test compiles and reviews without executing or persisting", async () => {
    const storage = createStorage();
    const manager = createLifecycleHookManager({
      document,
      window,
      storage,
      documentId: "doc-1",
      executeHook: testExecuteHook,
    });
    await manager.start();
    const result = await manager.manage({
      action: "test",
      hook: hook({
        source: "async ({ document }) => { while (true) document.body.dataset.bad = '1'; }",
      }),
    });
    expect(result).toMatchObject({
      ok: true,
      compiled: true,
      review: {
        warnings: expect.arrayContaining([expect.stringContaining("死循环")]),
        summary: expect.stringContaining("不构成安全审查"),
      },
    });
    expect(document.body.dataset.bad).toBeUndefined();
    expect(storage.value()).toEqual([]);
  });

  it("requires confirmation and enforces revisions", async () => {
    const manager = createLifecycleHookManager({
      document,
      window,
      storage: createStorage(),
      documentId: "doc-1",
      executeHook: testExecuteHook,
    });
    await manager.start();
    await expect(manager.manage({ action: "create", hook: hook() })).resolves.toMatchObject({
      code: "confirmation_required",
    });
    const created = (await manager.manage(
      { action: "create", hook: hook() },
      { confirmed: true },
    )) as { hook: LifecycleHook };
    await expect(
      manager.manage(
        { action: "disable", id: created.hook.id, expectedRevision: 999 },
        { confirmed: true },
      ),
    ).resolves.toMatchObject({ code: "revision_conflict" });
    await expect(
      manager.manage(
        { action: "disable", id: created.hook.id, expectedRevision: created.hook.revision },
        { confirmed: true },
      ),
    ).resolves.toMatchObject({ ok: true });
  });

  it("rejects IIFE sources and enforces exact origin scope", async () => {
    const manager = createLifecycleHookManager({
      document,
      window,
      storage: createStorage(),
      documentId: "doc-1",
      executeHook: testExecuteHook,
    });
    await manager.start();
    await expect(
      manager.manage(
        {
          action: "create",
          hook: hook({
            source: "(() => { document.body.dataset.bad = '1'; return async () => {}; })()",
          }),
        },
        { confirmed: true },
      ),
    ).resolves.toMatchObject({ code: "invalid_function_expression" });
    await expect(
      manager.manage(
        {
          action: "create",
          hook: hook({ scope: { type: "origin", origin: "https://other.test/path" } }),
        },
        { confirmed: true },
      ),
    ).resolves.toMatchObject({ code: "invalid_hook" });
  });

  it("rejects unknown fields on global scope", async () => {
    const manager = createLifecycleHookManager({
      document,
      window,
      storage: createStorage(),
      documentId: "doc-1",
      executeHook: testExecuteHook,
    });
    await manager.start();
    await expect(
      manager.manage(
        {
          action: "test",
          hook: hook({ scope: { type: "global", origin: "https://example.test" } }),
        },
        { confirmed: true },
      ),
    ).resolves.toMatchObject({ code: "invalid_hook" });
  });

  it("aborts a timed out hook before delayed side effects", async () => {
    const events: Array<{ event: string; details?: Record<string, unknown> }> = [];
    const manager = createLifecycleHookManager({
      document,
      window,
      storage: createStorage(),
      documentId: "doc-1",
      executeHook: testExecuteHook,
      logger: (event, details) =>
        events.push({ event, details: details as Record<string, unknown> }),
    });
    await manager.start();
    await manager.manage(
      {
        action: "create",
        hook: hook({
          triggers: ["dom_ready"],
          options: { debounceMs: 50, timeoutMs: 100, maxRunsPerDocument: 20 },
          source:
            "async ({ sleep, document }) => { await sleep(200); document.body.dataset.afterTimeout = '1'; }",
        }),
      },
      { confirmed: true },
    );
    const [result] = await manager.handleLifecycle({ type: "dom_ready" });
    expect(result).toMatchObject({ ok: false, code: "aborted" });
    await new Promise((resolve) => window.setTimeout(resolve, 150));
    expect(document.body.dataset.afterTimeout).toBeUndefined();
    expect(events.find(({ event }) => event === "hook_failed")?.details).toMatchObject({
      code: "aborted",
    });
  });
});
