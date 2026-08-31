import { createId, domainError, RunIdSchema, ToolCallSchema } from "@web-assist/contracts";
import { describe, expect, it, vi } from "vitest";
import { ToolRegistry } from "../tools/registry";
import { registerEnhancedControlTool } from "./tool";
import type { UserScriptsApi } from "./user-scripts";
import { UserScriptExecutor } from "./user-scripts";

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
          documentId: "web-assist-document-7",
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
          documentId: "web-assist-document-7",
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
});
