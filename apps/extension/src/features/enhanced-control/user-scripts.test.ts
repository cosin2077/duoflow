import { createId, domainError, RunIdSchema, ToolCallSchema } from "@duoflow/contracts";
import { describe, expect, it, vi } from "vitest";
import { ToolRegistry } from "../tools/registry";
import { registerEnhancedControlTool } from "./tool";
import type { UserScriptsApi } from "./user-scripts";
import { getChromeUserScriptsApi, UserScriptExecutor } from "./user-scripts";

interface TestInjectionResult {
  documentId: string;
  error?: string;
  frameId: number;
  result: unknown;
}

it("observes User Scripts being granted and revoked after the background starts", async () => {
  const chromeApi: { userScripts?: UserScriptsApi } = {};
  vi.stubGlobal("chrome", chromeApi);
  try {
    const adapter = getChromeUserScriptsApi();
    chromeApi.userScripts = api();
    await expect(adapter.getScripts()).resolves.toEqual([]);
    delete chromeApi.userScripts;
    await expect(adapter.getScripts()).rejects.toMatchObject({ code: "INVALID_CONFIGURATION" });
  } finally {
    vi.unstubAllGlobals();
  }
});

function api(): UserScriptsApi {
  const scripts: chrome.userScripts.RegisteredUserScript[] = [];
  return {
    configureWorld: vi.fn(async () => undefined),
    getScripts: vi.fn(async () => [...scripts]),
    execute: vi.fn(async () => [{ documentId: "doc_1", frameId: 0, result: "Example" }]),
    register: vi.fn(async (registered) => {
      scripts.push(...registered);
    }),
    resetWorldConfiguration: vi.fn(async () => undefined),
    unregister: vi.fn(async ({ ids }) => {
      for (const id of ids ?? []) {
        const index = scripts.findIndex((script) => script.id === id);
        if (index >= 0) scripts.splice(index, 1);
      }
    }),
  };
}

const runId = RunIdSchema.parse(createId("run"));
const context = {
  runId,
  site: "https://example.test/page",
  target: { tabId: 7, frameId: 0 },
  approvalGranted: false,
};

describe("UserScriptExecutor", () => {
  it("removes only the newly registered script when cancellation arrives during registration", async () => {
    const userScripts = api();
    const executor = new UserScriptExecutor(userScripts, async () => ({
      enabled: true,
      acknowledgedAt: 1,
    }));
    const original = await executor.registerForRun(
      { world: "USER_SCRIPT", code: "void 0" },
      context,
    );
    const register = userScripts.register;
    const controller = new AbortController();
    userScripts.register = vi.fn(async (scripts) => {
      await register(scripts);
      controller.abort();
    });
    await expect(
      executor.registerForRun(
        { world: "USER_SCRIPT", code: "void 0" },
        { ...context, signal: controller.signal },
      ),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(await userScripts.getScripts()).toEqual([expect.objectContaining({ id: original.id })]);
  });
  it.each(["permission", "world"])(
    "never injects after cancellation while awaiting %s readiness",
    async (stage) => {
      const userScripts = api();
      let enteredResolve: () => void = () => undefined;
      let releaseResolve: () => void = () => undefined;
      const entered = new Promise<void>((resolve) => {
        enteredResolve = resolve;
      });
      const release = new Promise<void>((resolve) => {
        releaseResolve = resolve;
      });
      const wait = async () => {
        enteredResolve();
        await release;
      };
      if (stage === "permission")
        userScripts.getScripts = vi.fn(async () => {
          await wait();
          return [];
        });
      else userScripts.configureWorld = vi.fn(wait);
      const executor = new UserScriptExecutor(userScripts, async () => ({
        enabled: true,
        acknowledgedAt: 1,
      }));
      const controller = new AbortController();
      const result = executor.execute(
        {
          world: "USER_SCRIPT",
          worldId: "wa-test-cancel",
          messaging: true,
          code: "document.body.dataset.never='yes'",
        },
        { ...context, signal: controller.signal },
      );
      await entered;
      controller.abort(new DOMException("cancelled", "AbortError"));
      releaseResolve();
      await expect(result).rejects.toMatchObject({ name: "AbortError" });
      expect(userScripts.execute).not.toHaveBeenCalled();
      if (stage === "world")
        expect(userScripts.resetWorldConfiguration).toHaveBeenCalledWith("wa-test-cancel");
    },
  );

  it("injects the supplied cancellation code into the same script world", async () => {
    const userScripts = api();
    let startedResolve: () => void = () => undefined;
    let cancelResolve: () => void = () => undefined;
    const started = new Promise<void>((resolve) => {
      startedResolve = resolve;
    });
    const cancelled = new Promise<void>((resolve) => {
      cancelResolve = resolve;
    });
    const cancelInjected = vi.fn();
    userScripts.execute = vi.fn(async (injection) => {
      const code = injection.js?.[0]?.code;
      if (code === "run") {
        startedResolve();
        await cancelled;
        return [];
      }
      if (code === "cancel") {
        cancelInjected();
        cancelResolve();
        return [{ documentId: "doc_1", frameId: 0, result: { cancelled: true } }];
      }
      return [];
    });
    const executor = new UserScriptExecutor(userScripts, async () => ({
      enabled: true,
      acknowledgedAt: 1,
    }));
    const controller = new AbortController();
    const pending = executor.execute(
      {
        world: "USER_SCRIPT",
        worldId: "wa-test-abort",
        messaging: true,
        code: "run",
        abortCode: "cancel",
      },
      { ...context, signal: controller.signal },
    );
    await started;
    controller.abort(new DOMException("cancelled", "AbortError"));
    const outcomePromise = pending.then(
      () => "resolved",
      (error: unknown) => error,
    );
    let timer: ReturnType<typeof setTimeout> | undefined;
    const outcome = await Promise.race([
      outcomePromise,
      new Promise<"timeout">((resolve) => {
        timer = setTimeout(() => resolve("timeout"), 250);
      }),
    ]);
    if (timer !== undefined) clearTimeout(timer);

    expect(outcome).toMatchObject({ name: "AbortError" });
    expect(cancelInjected).toHaveBeenCalledOnce();
    expect(userScripts.execute).toHaveBeenCalledTimes(2);
    expect(userScripts.execute).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        world: "USER_SCRIPT",
        worldId: "wa-test-abort",
        js: [{ code: "cancel" }],
      }),
    );
  });

  it("reports uncertain outcome when page execution settles before cancellation injection fails", async () => {
    const userScripts = api();
    const run = Promise.withResolvers<TestInjectionResult[]>();
    const cancellation = Promise.withResolvers<TestInjectionResult[]>();
    userScripts.execute = vi.fn((injection) => {
      const code = injection.js?.[0]?.code;
      if (code === "run") return run.promise;
      if (code === "cancel") return cancellation.promise;
      return Promise.resolve([]);
    });
    const executor = new UserScriptExecutor(userScripts, async () => ({
      enabled: true,
      acknowledgedAt: 1,
    }));
    const controller = new AbortController();
    const pending = executor.execute(
      {
        world: "MAIN",
        code: "run",
        abortCode: "cancel",
      },
      { ...context, approvalGranted: true, signal: controller.signal },
    );
    await vi.waitFor(() => expect(userScripts.execute).toHaveBeenCalledOnce());
    controller.abort(new DOMException("cancelled", "AbortError"));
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
    await expect(pending).rejects.toMatchObject({
      code: "UNCERTAIN_SIDE_EFFECT",
      retryable: false,
    });
  });

  it("never injects after cleanupAll revokes permission during a delayed readiness check", async () => {
    const userScripts = api();
    let enteredResolve: () => void = () => undefined;
    let releaseResolve: () => void = () => undefined;
    const entered = new Promise<void>((resolve) => {
      enteredResolve = resolve;
    });
    const release = new Promise<void>((resolve) => {
      releaseResolve = resolve;
    });
    let reads = 0;
    userScripts.getScripts = vi.fn(async () => {
      if (++reads === 1) {
        enteredResolve();
        await release;
      }
      return [];
    });
    const executor = new UserScriptExecutor(userScripts, async () => ({
      enabled: true,
      acknowledgedAt: 1,
    }));
    const pending = executor.execute(
      { world: "USER_SCRIPT", code: "document.body.dataset.never='yes'" },
      context,
    );
    await entered;
    await executor.cleanupAll();
    releaseResolve();
    await expect(pending).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
    expect(userScripts.execute).not.toHaveBeenCalled();
  });

  it("rejects execution while Enhanced Page Control is disabled", async () => {
    const executor = new UserScriptExecutor(api(), async () => ({ enabled: false }));

    await expect(
      executor.execute({ world: "USER_SCRIPT", code: "document.title" }, context),
    ).rejects.toEqual(domainError("PERMISSION_DENIED", "Enhanced Page Control is not enabled"));
  });

  it("executes acknowledged USER_SCRIPT code in the bound frame", async () => {
    const userScripts = api();
    const executor = new UserScriptExecutor(userScripts, async () => ({
      enabled: true,
      acknowledgedAt: 10,
    }));

    await expect(
      executor.execute({ world: "USER_SCRIPT", code: "document.title" }, context),
    ).resolves.toEqual({ observation: '"Example"' });
    expect(userScripts.execute).toHaveBeenCalledWith({
      injectImmediately: true,
      js: [{ code: "document.title" }],
      target: { tabId: 7, frameIds: [0] },
      world: "USER_SCRIPT",
    });
  });

  it.each([
    ["undefined", undefined, "null"],
    ["null", null, "null"],
    ["boolean", true, "true"],
    ["number", 42, "42"],
    ["non-finite number", Number.POSITIVE_INFINITY, "null"],
    ["string", "hello", '"hello"'],
    ["array", [1, "two"], '[1,"two"]'],
    ["object", { ok: true }, '{"ok":true}'],
  ] as const)("serializes a native page result returned as %s", async (_kind, value, expected) => {
    const userScripts = api();
    userScripts.execute = vi.fn(async () => [{ documentId: "doc_1", frameId: 0, result: value }]);
    const executor = new UserScriptExecutor(userScripts, async () => ({
      enabled: true,
      acknowledgedAt: 10,
    }));

    await expect(
      executor.execute({ world: "USER_SCRIPT", code: "document.title" }, context),
    ).resolves.toEqual({ observation: expected });
  });

  it.each([
    ["BigInt", () => BigInt(1)],
    [
      "circular object",
      () => {
        const value: { self?: unknown } = {};
        value.self = value;
        return value;
      },
    ],
  ] as const)(
    "returns a serialization error for %s instead of a stale result",
    async (_kind, create) => {
      const userScripts = api();
      userScripts.execute = vi.fn(async () => [
        { documentId: "doc_1", frameId: 0, result: create() },
      ]);
      const executor = new UserScriptExecutor(userScripts, async () => ({
        enabled: true,
        acknowledgedAt: 10,
      }));

      await expect(
        executor.execute({ world: "USER_SCRIPT", code: "document.title" }, context),
      ).rejects.toBeInstanceOf(TypeError);
      expect(userScripts.execute).toHaveBeenCalledOnce();
    },
  );

  it("enforces the result boundary while retaining the bounded image exception", async () => {
    const userScripts = api();
    const atLimit = "x".repeat(199_998);
    const image = {
      resultType: "asset",
      kind: "image",
      dataUrl: `data:image/png;base64,${"A".repeat(200_010)}`,
    };
    userScripts.execute = vi
      .fn()
      .mockResolvedValueOnce([{ documentId: "doc_1", frameId: 0, result: atLimit }])
      .mockResolvedValueOnce([{ documentId: "doc_1", frameId: 0, result: "x".repeat(199_999) }])
      .mockResolvedValueOnce([{ documentId: "doc_1", frameId: 0, result: image }]);
    const executor = new UserScriptExecutor(userScripts, async () => ({
      enabled: true,
      acknowledgedAt: 10,
    }));

    const exactLimit = await executor.execute({ world: "USER_SCRIPT", code: "atLimit" }, context);
    expect(exactLimit.observation).toHaveLength(200_000);
    await expect(
      executor.execute({ world: "USER_SCRIPT", code: "largeText" }, context),
    ).rejects.toMatchObject({
      code: "QUOTA_EXCEEDED",
      message: expect.stringContaining("200000字符"),
    });
    await expect(
      executor.execute({ world: "USER_SCRIPT", code: "largeImage" }, context),
    ).resolves.toEqual({ observation: JSON.stringify(image) });
    expect(userScripts.execute).toHaveBeenCalledTimes(3);
  });

  it("enforces the result boundary on brokered custom tool receipts", async () => {
    const userScripts = api();
    userScripts.execute = vi.fn(async () => [
      { documentId: "doc_1", frameId: 0, result: undefined },
    ]);
    const executor = new UserScriptExecutor(userScripts, async () => ({
      enabled: true,
      acknowledgedAt: 10,
    }));

    await expect(
      executor.execute(
        {
          world: "USER_SCRIPT",
          worldId: "wa-custom-fixture",
          messaging: true,
          code: "void chrome.runtime.sendMessage({ type: 'fixture' })",
        },
        {
          ...context,
          target: {
            ...context.target,
            documentId: "duoflow-document-7",
            chromeDocumentId: "chrome-document-7",
          },
        },
        Promise.resolve({ observation: JSON.stringify("x".repeat(200_000)) }),
      ),
    ).rejects.toMatchObject({
      code: "QUOTA_EXCEEDED",
      message: expect.stringContaining("200000字符"),
    });
    expect(userScripts.resetWorldConfiguration).toHaveBeenCalledWith("wa-custom-fixture");
  });

  it("opens messaging only in a temporary isolated user-script world", async () => {
    const userScripts = api();
    const executor = new UserScriptExecutor(userScripts, async () => ({
      enabled: true,
      acknowledgedAt: 10,
    }));

    await executor.execute(
      {
        world: "USER_SCRIPT",
        worldId: "wa-custom-fixture",
        messaging: true,
        code: "chrome.runtime.sendMessage({ type: 'fixture' })",
      },
      {
        ...context,
        target: {
          ...context.target,
          documentId: "duoflow-document-7",
          chromeDocumentId: "chrome-document-7",
        },
      },
    );

    expect(userScripts.configureWorld).toHaveBeenCalledWith({
      worldId: "wa-custom-fixture",
      messaging: true,
    });
    expect(userScripts.execute).toHaveBeenCalledWith(
      expect.objectContaining({
        target: { tabId: 7, documentIds: ["chrome-document-7"] },
        world: "USER_SCRIPT",
        worldId: "wa-custom-fixture",
      }),
    );
    expect(userScripts.resetWorldConfiguration).toHaveBeenCalledWith("wa-custom-fixture");
  });

  it("keeps the temporary messaging world open until its broker result settles", async () => {
    const userScripts = api();
    vi.mocked(userScripts.execute).mockResolvedValueOnce([
      { documentId: "chrome-document-7", frameId: 0, result: undefined },
    ]);
    const executor = new UserScriptExecutor(userScripts, async () => ({
      enabled: true,
      acknowledgedAt: 10,
    }));
    let settleResult: (result: { observation: string }) => void = () => undefined;
    const brokerResult = new Promise<{ observation: string }>((resolve) => {
      settleResult = resolve;
    });

    const pending = executor.execute(
      {
        world: "USER_SCRIPT",
        worldId: "wa-custom-fixture",
        messaging: true,
        code: "void chrome.runtime.sendMessage({ type: 'fixture' })",
      },
      {
        ...context,
        target: {
          ...context.target,
          documentId: "duoflow-document-7",
          chromeDocumentId: "chrome-document-7",
        },
      },
      brokerResult,
    );
    await vi.waitFor(() => expect(userScripts.execute).toHaveBeenCalledOnce());

    expect(userScripts.resetWorldConfiguration).not.toHaveBeenCalled();
    settleResult({ observation: '{"fixture":"privileged-network"}' });

    await expect(pending).resolves.toEqual({ observation: '{"fixture":"privileged-network"}' });
    expect(userScripts.resetWorldConfiguration).toHaveBeenCalledWith("wa-custom-fixture");
  });

  it("appends the eval-semantics hint when injected code fails with a top-level return/await syntax error", async () => {
    const userScripts = api();
    const failing = (error: string) => [
      { documentId: "doc_1", frameId: 0, error, result: undefined },
    ];
    userScripts.execute = vi.fn(async () => failing("SyntaxError: Illegal return statement"));
    const executor = new UserScriptExecutor(userScripts, async () => ({
      enabled: true,
      acknowledgedAt: 10,
    }));

    await expect(
      executor.execute({ world: "USER_SCRIPT", code: "return document.title" }, context),
    ).rejects.toMatchObject({
      code: "INTERNAL",
      message: expect.stringContaining("不支持顶层 return/await"),
      details: { error: "SyntaxError: Illegal return statement" },
    });

    userScripts.execute = vi.fn(async () =>
      failing("SyntaxError: await is only valid in async functions"),
    );
    await expect(
      executor.execute({ world: "USER_SCRIPT", code: "await fetch('/')" }, context),
    ).rejects.toMatchObject({ message: expect.stringContaining("IIFE") });

    userScripts.execute = vi.fn(async () => failing("TypeError: cannot read properties of null"));
    const unrelated = await executor
      .execute({ world: "USER_SCRIPT", code: "null.x" }, context)
      .then(
        () => undefined,
        (error: unknown) => error as { message?: string },
      );
    expect(unrelated?.message).not.toContain("不支持顶层 return/await");
  });

  it("rejects MAIN world execution without a verified run-scoped grant", async () => {
    const executor = new UserScriptExecutor(api(), async () => ({
      enabled: true,
      acknowledgedAt: 10,
    }));

    await expect(
      executor.execute({ world: "MAIN", code: "document.title" }, context),
    ).rejects.toEqual(
      domainError("APPROVAL_REQUIRED", "MAIN world execution requires run-scoped approval"),
    );
  });

  it("registers random site-scoped scripts and removes only the current run scripts", async () => {
    const userScripts = api();
    const executor = new UserScriptExecutor(userScripts, async () => ({
      enabled: true,
      acknowledgedAt: 10,
    }));

    const first = await executor.registerForRun(
      { world: "USER_SCRIPT", code: "globalThis.first = true" },
      context,
    );
    const second = await executor.registerForRun(
      { world: "USER_SCRIPT", code: "globalThis.second = true" },
      { ...context, runId: RunIdSchema.parse(createId("run")) },
    );
    expect(first.id).not.toBe(second.id);
    expect(userScripts.register).toHaveBeenCalledWith([
      expect.objectContaining({
        id: first.id,
        matches: ["https://example.test/*"],
        world: "USER_SCRIPT",
      }),
    ]);

    await executor.cleanupRun(runId);

    expect(userScripts.unregister).toHaveBeenCalledWith({ ids: [first.id] });
    await expect(userScripts.getScripts()).resolves.toEqual([
      expect.objectContaining({ id: second.id }),
    ]);
  });

  it("removes every run-scoped user script immediately when permission is revoked", async () => {
    const userScripts = api();
    const executor = new UserScriptExecutor(userScripts, async () => ({
      enabled: true,
      acknowledgedAt: 10,
    }));
    await executor.registerForRun(
      { world: "USER_SCRIPT", code: "globalThis.first = true" },
      context,
    );
    await executor.registerForRun(
      { world: "USER_SCRIPT", code: "globalThis.second = true" },
      { ...context, runId: RunIdSchema.parse(createId("run")) },
    );

    await executor.cleanupAll();

    expect(userScripts.unregister).toHaveBeenLastCalledWith({
      ids: expect.arrayContaining([
        expect.stringMatching(/^web-assist-run_/u),
        expect.stringMatching(/^web-assist-run_/u),
      ]),
    });
    await expect(userScripts.getScripts()).resolves.toEqual([]);
  });

  it("unregisters a run script that finishes registering after permission revocation", async () => {
    const userScripts = api();
    let finishRegistration: () => void = () => undefined;
    const registration = new Promise<void>((resolve) => {
      finishRegistration = resolve;
    });
    vi.mocked(userScripts.register).mockImplementationOnce(async () => registration);
    const executor = new UserScriptExecutor(userScripts, async () => ({
      enabled: true,
      acknowledgedAt: 10,
    }));

    const pending = executor.registerForRun(
      { world: "USER_SCRIPT", code: "globalThis.late = true" },
      context,
    );
    await vi.waitFor(() => expect(userScripts.register).toHaveBeenCalledOnce());
    await executor.cleanupAll();
    finishRegistration();

    await expect(pending).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
    expect(userScripts.unregister).toHaveBeenCalledWith({
      ids: [expect.stringMatching(/^web-assist-run_/u)],
    });
  });

  it("exposes script execution as a non-replayable critical agent tool", async () => {
    const userScripts = api();
    const registry = registerEnhancedControlTool(
      new ToolRegistry(),
      new UserScriptExecutor(userScripts, async () => ({ enabled: true, acknowledgedAt: 10 })),
    );
    const registered = registry.get("run_js");
    expect(registered?.definition.capability).toEqual({
      scope: "page",
      effect: "external-write",
      risk: "critical",
      executor: "user-script",
      replay: "never",
      permissions: ["userScripts"],
    });
    const call = ToolCallSchema.parse({
      id: createId("tool"),
      runId,
      name: "run_js",
      arguments: { world: "MAIN", code: "document.title", persistAcrossNavigation: false },
      capability: registered?.definition.capability,
      definitionDigest: "0".repeat(64),
      status: "planned",
      idempotencyKey: "provider_call_1",
      createdAt: 1,
      updatedAt: 1,
    });

    await expect(
      registered?.execute(call, {
        approvalGranted: true,
        site: context.site,
        target: context.target,
      }),
    ).resolves.toEqual({ observation: '"Example"' });
    expect(userScripts.execute).toHaveBeenCalledWith(expect.objectContaining({ world: "MAIN" }));
  });

  it("surfaces uncaught async rejections from run_js instead of returning null", async () => {
    const userScripts = api();
    userScripts.execute = vi.fn(async (injection) => {
      const code = injection.js?.[0] && "code" in injection.js[0] ? injection.js[0].code : "";
      // biome-ignore lint/security/noGlobalEval: unit test harness simulating chrome.userScripts.execute
      const evaluated = await (0, eval)(code);
      return [{ documentId: "doc-1", frameId: 0, result: evaluated }];
    });
    const registry = registerEnhancedControlTool(
      new ToolRegistry(),
      new UserScriptExecutor(userScripts, async () => ({ enabled: true, acknowledgedAt: 10 })),
    );
    const registered = registry.get("run_js");
    const makeCall = (code: string) =>
      ToolCallSchema.parse({
        id: createId("tool"),
        runId,
        name: "run_js",
        arguments: { world: "MAIN", code, persistAcrossNavigation: false },
        capability: registered?.definition.capability,
        definitionDigest: "0".repeat(64),
        status: "planned",
        idempotencyKey: `provider_call_${Math.random()}`,
        createdAt: 1,
        updatedAt: 1,
      });

    await expect(
      registered?.execute(makeCall("(async () => { throw new TypeError('Failed to fetch'); })()"), {
        approvalGranted: true,
        site: context.site,
        target: context.target,
      }),
    ).rejects.toMatchObject({
      code: "INTERNAL",
      message: expect.stringContaining("Failed to fetch"),
    });

    await expect(
      registered?.execute(makeCall("const x = 2; (async () => x * 21)()"), {
        approvalGranted: true,
        site: context.site,
        target: context.target,
      }),
    ).resolves.toEqual({ observation: "42" });
  });

  it("registers an approved script for the lifetime of its run", async () => {
    const userScripts = api();
    const registry = registerEnhancedControlTool(
      new ToolRegistry(),
      new UserScriptExecutor(userScripts, async () => ({ enabled: true, acknowledgedAt: 10 })),
    );
    const registered = registry.get("run_js");
    const call = ToolCallSchema.parse({
      id: createId("tool"),
      runId,
      name: "run_js",
      arguments: {
        world: "USER_SCRIPT",
        code: "globalThis.webAssistActive = true",
        persistAcrossNavigation: true,
      },
      capability: registered?.definition.capability,
      definitionDigest: "0".repeat(64),
      status: "planned",
      idempotencyKey: "provider_call_2",
      createdAt: 1,
      updatedAt: 1,
    });

    const result = await registered?.execute(call, {
      approvalGranted: true,
      site: context.site,
      target: context.target,
    });

    expect(result?.observation).toMatch(/^Registered run-scoped user script: web-assist-run_/);
    expect(userScripts.register).toHaveBeenCalledOnce();
    expect(userScripts.execute).not.toHaveBeenCalled();
  });

  it("writes and appends raw string output directly to workspace files without JSON double-escaping", async () => {
    const userScripts = api();
    let batch = 0;
    userScripts.execute = vi.fn(async () => {
      batch += 1;
      return [
        {
          documentId: "doc-1",
          frameId: 0,
          result:
            batch === 1
              ? '{"id":"1","text":"第一条"}\n{"id":"2","text":"第二条"}\n'
              : '{"id":"3","text":"第三条"}\n',
        },
      ];
    });
    const stored = new Map<string, { content: string; revision: string }>();
    const fakeFileSystem = {
      execute: vi.fn(async (action: Record<string, unknown>) => {
        const path = String(action.path);
        if (action.action === "stat") {
          const entry = stored.get(path);
          if (!entry) throw Object.assign(new Error("文件不存在"), { code: "file_not_found" });
          return { file: { path, revision: entry.revision, bytes: entry.content.length } };
        }
        if (action.action === "write") {
          const content = String(action.content ?? "");
          const revision = `revision_v${stored.size + 1}`;
          stored.set(path, { content, revision });
          return { file: { path, revision, bytes: content.length } };
        }
        if (action.action === "append") {
          const entry = stored.get(path);
          if (!entry || entry.revision !== action.expectedRevision) {
            throw Object.assign(new Error("文件 revision 冲突"), { code: "file_conflict" });
          }
          const content = entry.content + String(action.content ?? "");
          const revision = `revision_v${stored.size + 2}`;
          stored.set(path, { content, revision });
          return { file: { path, revision, bytes: content.length } };
        }
        throw new Error(`Unexpected action ${String(action.action)}`);
      }),
    };
    const registry = registerEnhancedControlTool(
      new ToolRegistry(),
      new UserScriptExecutor(userScripts, async () => ({ enabled: true, acknowledgedAt: 10 })),
      fakeFileSystem as never,
    );
    const registered = registry.get("run_js");
    const makeCall = (idSuffix: string) =>
      ToolCallSchema.parse({
        id: createId("tool"),
        runId,
        name: "run_js",
        arguments: {
          world: "MAIN",
          code: "window.__export()",
          output: { path: "posts.jsonl", mode: "append" },
        },
        capability: registered?.definition.capability,
        definitionDigest: "0".repeat(64),
        status: "planned",
        idempotencyKey: `provider_call_output_${idSuffix}`,
        createdAt: 1,
        updatedAt: 1,
      });

    const first = await registered?.execute(makeCall("1"), {
      approvalGranted: true,
      conversationId: "conv_test",
      site: context.site,
      target: context.target,
    });
    const second = await registered?.execute(makeCall("2"), {
      approvalGranted: true,
      conversationId: "conv_test",
      site: context.site,
      target: context.target,
    });

    expect(JSON.parse(first?.observation ?? "{}")).toMatchObject({
      ok: true,
      output: { mode: "create", file: { path: "posts.jsonl" } },
    });
    expect(JSON.parse(second?.observation ?? "{}")).toMatchObject({
      ok: true,
      output: { mode: "append", file: { path: "posts.jsonl" } },
    });
    const finalContent = stored.get("posts.jsonl")?.content ?? "";
    expect(finalContent.split("\n").filter(Boolean)).toEqual([
      '{"id":"1","text":"第一条"}',
      '{"id":"2","text":"第二条"}',
      '{"id":"3","text":"第三条"}',
    ]);
  });
});

describe("UserScriptExecutor authoritative injection guard", () => {
  it("rechecks target/source after delayed world configuration before injecting", async () => {
    const userScripts = api();
    let releaseResolve: () => void = () => undefined;
    let enteredResolve: () => void = () => undefined;
    const entered = new Promise<void>((resolve) => {
      enteredResolve = resolve;
    });
    const release = new Promise<void>((resolve) => {
      releaseResolve = resolve;
    });
    userScripts.configureWorld = vi.fn(async () => {
      enteredResolve();
      await release;
    });
    let current = true;
    const executor = new UserScriptExecutor(userScripts, async () => ({
      enabled: true,
      acknowledgedAt: 1,
    }));
    const pending = executor.execute(
      {
        world: "USER_SCRIPT",
        messaging: true,
        worldId: "wa-target-guard",
        code: "document.body.dataset.never='yes'",
      },
      {
        ...context,
        beforeInject: async () => {
          if (!current) throw domainError("STALE_TARGET", "source or target changed");
        },
      },
    );
    await entered;
    current = false;
    releaseResolve();
    await expect(pending).rejects.toMatchObject({ code: "STALE_TARGET" });
    expect(userScripts.execute).not.toHaveBeenCalled();
    expect(userScripts.resetWorldConfiguration).toHaveBeenCalledWith("wa-target-guard");
  });
});
