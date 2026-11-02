import {
  AgentRunSchema,
  createId,
  ProviderProfileSchema,
  RpcResponseSchema,
  SettingsSnapshotSchema,
} from "@web-assist/contracts";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { isTrustedExtensionPage } from "../../features/settings/access";
import { registerSettingsRoutes } from "../../features/settings/routes";
import { createRpcClient } from "./client";
import {
  type RuntimePort,
  registerPort,
  registerRunSnapshotPort,
  registerTrustedPort,
} from "./ports";
import { RpcRouter } from "./router";
import { subscribeReconnectingRunSnapshots, subscribeRunSnapshots } from "./streams";

class Listener<T extends (...args: never[]) => void> {
  readonly listeners = new Set<T>();

  addListener(listener: T) {
    this.listeners.add(listener);
  }

  removeListener(listener: T) {
    this.listeners.delete(listener);
  }

  emit(...args: Parameters<T>) {
    for (const listener of this.listeners) listener(...args);
  }
}

function createPort() {
  const onMessage = new Listener<(message: unknown) => void>();
  const onDisconnect = new Listener<() => void>();
  const posted: unknown[] = [];
  const port: RuntimePort = {
    name: "test",
    postMessage(message) {
      posted.push(message);
    },
    onMessage,
    onDisconnect,
  };

  return { onMessage, onDisconnect, port, posted };
}

describe("RpcRouter", () => {
  it("identifies a committed setting when decreasing the limit cannot finish cleanup", async () => {
    const snapshot = SettingsSnapshotSchema.parse({ providers: { profiles: [] } });
    const store = {
      getSnapshot: async () => snapshot,
      saveProviderProfile: vi.fn(),
      savePermissions: vi.fn(),
      saveDomain: vi.fn(async () => snapshot),
    };
    const afterAgentSave = vi.fn().mockRejectedValue(new Error("cleanup unavailable"));
    const router = registerSettingsRoutes(new RpcRouter(), store, {
      afterAgentSave,
      countConversations: async () => 0,
      testProvider: async () => ({ latencyMs: 1 }),
      loadContext: async () => ({}),
    });
    const response = await router.dispatch({
      version: 1,
      id: createId("request"),
      method: "settings.agent.save",
      params: { settings: { ...snapshot.agent, maxConversations: 5 } },
    });
    expect(store.saveDomain).toHaveBeenCalledOnce();
    expect(response).toMatchObject({
      ok: false,
      error: {
        details: { settingsPersisted: true },
        message: expect.stringContaining("配置已保存"),
      },
    });
  });
  it("does not fail ordinary global saves because conversation cleanup is unavailable", async () => {
    const snapshot = SettingsSnapshotSchema.parse({ providers: { profiles: [] } });
    const afterAgentSave = vi.fn().mockRejectedValue(new Error("workflow unavailable"));
    const store = {
      getSnapshot: vi.fn(async () => snapshot),
      saveProviderProfile: vi.fn(),
      savePermissions: vi.fn(),
      saveDomain: vi.fn(async () => snapshot),
    };
    const router = registerSettingsRoutes(new RpcRouter(), store, {
      afterAgentSave,
      countConversations: async () => 0,
      testProvider: async () => ({ latencyMs: 1 }),
      loadContext: async () => ({}),
    });
    const result = await router.dispatch({
      version: 1,
      id: createId("request"),
      method: "settings.agent.save",
      params: { settings: { ...snapshot.agent, showAdvancedSettings: true } },
    });
    expect(result).toMatchObject({ ok: true });
    expect(afterAgentSave).not.toHaveBeenCalled();
  });
  it("rejects an unversioned message without invoking a handler", async () => {
    const handler = vi.fn();
    const router = new RpcRouter().register("run.list", z.object({}).strict(), handler);

    const result = await router.dispatch({ method: "run.list", params: {} });

    expect(result).toMatchObject({ ok: false, error: { code: "INVALID_MESSAGE" } });
    expect(handler).not.toHaveBeenCalled();
    expect(RpcResponseSchema.safeParse(result).success).toBe(true);
  });

  it("validates method parameters before invoking a handler", async () => {
    const handler = vi.fn();
    const router = new RpcRouter().register(
      "run.get",
      z.object({ id: z.string().min(1) }).strict(),
      handler,
    );
    const request = {
      version: 1,
      id: createId("request"),
      method: "run.get",
      params: { id: "" },
    };

    const result = await router.dispatch(request);

    expect(result).toMatchObject({ ok: false, error: { code: "INVALID_MESSAGE" } });
    expect(handler).not.toHaveBeenCalled();
  });

  it("returns the registered handler value in a correlated response", async () => {
    const router = new RpcRouter().register("system.status", z.object({}).strict(), async () => ({
      connected: true,
    }));
    const id = createId("request");

    await expect(
      router.dispatch({ version: 1, id, method: "system.status", params: {} }),
    ).resolves.toEqual({ version: 1, id, ok: true, value: { connected: true } });
  });

  it("validates and persists settings through trusted background routes", async () => {
    const profile = ProviderProfileSchema.parse({
      id: "primary",
      name: "主模型",
      kind: "openai-compatible",
      baseUrl: "https://provider.example/v1",
      model: "agent-model",
    });
    const settings = {
      getSnapshot: vi.fn(async () =>
        SettingsSnapshotSchema.parse({
          providers: { profiles: [] },
        }),
      ),
      saveProviderProfile: vi.fn(async () => ({ saved: true })),
      savePermissions: vi.fn(async () => ({ saved: true })),
      saveDomain: vi.fn(async () => ({ saved: true })),
    };
    const services = {
      afterAgentSave: vi.fn(async () => undefined),
      countConversations: vi.fn(async () => 7),
      testProvider: vi.fn(async () => ({ latencyMs: 42 })),
      loadContext: vi.fn(async () => ({ siteKey: "docs.example.com" })),
    };
    const router = registerSettingsRoutes(new RpcRouter(), settings, services);

    const providerResponse = await router.dispatch({
      version: 1,
      id: createId("request"),
      method: "settings.provider.save",
      params: { profile },
    });
    const rejectedResponse = await router.dispatch({
      version: 1,
      id: createId("request"),
      method: "settings.permissions.save",
      params: { settings: { enhancedControl: { enabled: true } } },
    });
    const testResponse = await router.dispatch({
      version: 1,
      id: createId("request"),
      method: "settings.provider.test",
      params: { profile },
    });
    const contextResponse = await router.dispatch({
      version: 1,
      id: createId("request"),
      method: "settings.context.get",
      params: {},
    });
    const countResponse = await router.dispatch({
      version: 1,
      id: createId("request"),
      method: "settings.conversations.count",
      params: {},
    });
    const agent = SettingsSnapshotSchema.parse({ providers: { profiles: [] } }).agent;
    const agentResponse = await router.dispatch({
      version: 1,
      id: createId("request"),
      method: "settings.agent.save",
      params: { settings: { ...agent, maxConversations: 5 } },
    });

    expect(providerResponse).toMatchObject({ ok: true, value: { saved: true } });
    expect(settings.saveProviderProfile).toHaveBeenCalledWith(profile, undefined);
    expect(rejectedResponse).toMatchObject({ ok: false, error: { code: "INVALID_MESSAGE" } });
    expect(settings.savePermissions).not.toHaveBeenCalled();
    expect(countResponse).toMatchObject({ ok: true, value: 7 });
    expect(agentResponse).toMatchObject({ ok: true, value: { saved: true } });
    expect(services.afterAgentSave).toHaveBeenCalledWith(
      expect.objectContaining({ maxConversations: 5 }),
    );
    expect(testResponse).toMatchObject({ ok: true, value: { latencyMs: 42 } });
    expect(services.testProvider).toHaveBeenCalledWith(profile);
    expect(contextResponse).toMatchObject({
      ok: true,
      value: { siteKey: "docs.example.com" },
    });
  });
});

describe("createRpcClient", () => {
  it("rejects a response correlated to another request", async () => {
    const client = createRpcClient(async () => ({
      version: 1,
      id: createId("request"),
      ok: true,
      value: {},
    }));

    await expect(client.call("system.status", {})).rejects.toMatchObject({
      code: "INVALID_MESSAGE",
    });
  });

  it("surfaces typed remote errors", async () => {
    const client = createRpcClient(async (request) => ({
      version: 1,
      id: request.id,
      ok: false,
      error: { code: "NOT_FOUND", message: "Run not found", retryable: false },
    }));

    await expect(client.call("run.get", { id: "missing" })).rejects.toEqual(
      expect.objectContaining({ code: "NOT_FOUND", message: "Run not found" }),
    );
  });
});

describe("registerPort", () => {
  it("routes messages and removes listeners after disconnect", async () => {
    const router = new RpcRouter().register("system.status", z.object({}).strict(), async () => ({
      connected: true,
    }));
    const { onDisconnect, onMessage, port, posted } = createPort();
    registerPort(port, router);
    const request = {
      version: 1 as const,
      id: createId("request"),
      method: "system.status",
      params: {},
    };

    onMessage.emit(request);
    await vi.waitFor(() => expect(posted).toHaveLength(1));
    expect(posted[0]).toEqual({
      version: 1,
      id: request.id,
      ok: true,
      value: { connected: true },
    });

    onDisconnect.emit();
    onMessage.emit({ ...request, id: createId("request") });
    await Promise.resolve();
    expect(posted).toHaveLength(1);
    expect(onMessage.listeners.size).toBe(0);
    expect(onDisconnect.listeners.size).toBe(0);
  });

  it("refuses a router port from a content script or an unknown sender", async () => {
    const extensionId = "abcdefghijklmnop";
    const router = new RpcRouter().register("system.status", z.object({}).strict(), async () => ({
      connected: true,
    }));
    const contentScript = createPort();
    const anonymous = createPort();

    expect(
      registerTrustedPort(
        { ...contentScript.port, sender: { id: extensionId, url: "https://example.test/" } },
        router,
        extensionId,
      ),
    ).toBeUndefined();
    expect(registerTrustedPort(anonymous.port, router, extensionId)).toBeUndefined();
    expect(contentScript.onMessage.listeners.size).toBe(0);
    expect(anonymous.onMessage.listeners.size).toBe(0);
  });

  it("routes an extension page port through the router", async () => {
    const extensionId = "abcdefghijklmnop";
    const router = new RpcRouter().register("system.status", z.object({}).strict(), async () => ({
      connected: true,
    }));
    const page = createPort();
    const cleanup = registerTrustedPort(
      {
        ...page.port,
        sender: { id: extensionId, url: `chrome-extension://${extensionId}/sidepanel.html` },
      },
      router,
      extensionId,
    );
    const request = {
      version: 1 as const,
      id: createId("request"),
      method: "system.status",
      params: {},
    };

    page.onMessage.emit(request);
    await vi.waitFor(() => expect(page.posted).toEqual([expect.objectContaining({ ok: true })]));
    cleanup?.();
  });

  it("streams current and live run snapshots, then unsubscribes on disconnect", async () => {
    const initial = AgentRunSchema.parse({
      id: createId("run"),
      sessionId: createId("session"),
      conversationId: createId("conversation"),
      mode: "guarded",
      status: "paused",
      revision: 1,
      eventSequence: 0,
      createdAt: 1,
      updatedAt: 1,
    });
    const updated = AgentRunSchema.parse({
      ...initial,
      status: "completed",
      revision: 2,
      eventSequence: 1,
      updatedAt: 2,
    });
    let publish: (run: typeof initial, eventType: "runtime_recovered") => void = () => undefined;
    const unsubscribe = vi.fn();
    const source = {
      listRuns: vi.fn(async () => [initial]),
      subscribeSnapshots(listener: typeof publish) {
        publish = listener;
        return unsubscribe;
      },
    };
    const { onDisconnect, port, posted } = createPort();

    registerRunSnapshotPort(port, source);
    await vi.waitFor(() => expect(posted).toHaveLength(1));
    publish(updated, "runtime_recovered");

    expect(posted).toEqual([
      { version: 1, type: "run.snapshot", run: initial },
      { version: 1, type: "run.snapshot", run: updated, eventType: "runtime_recovered" },
    ]);
    onDisconnect.emit();
    expect(unsubscribe).toHaveBeenCalledOnce();
    publish(initial, "runtime_recovered");
    expect(posted).toHaveLength(2);
  });
});

describe("subscribeRunSnapshots", () => {
  it("reconnects after the extension worker drops its runtime port", () => {
    const first = createPort();
    const second = createPort();
    const firstDisconnect = vi.fn();
    const secondDisconnect = vi.fn();
    const connect = vi
      .fn()
      .mockReturnValueOnce({ ...first.port, disconnect: firstDisconnect })
      .mockReturnValueOnce({ ...second.port, disconnect: secondDisconnect });
    let reconnect: (() => void) | undefined;
    const cancelReconnect = vi.fn();
    const scheduleReconnect = vi.fn((callback: () => void) => {
      reconnect = callback;
      return cancelReconnect;
    });
    const snapshots: unknown[] = [];
    const run = AgentRunSchema.parse({
      id: createId("run"),
      sessionId: createId("session"),
      conversationId: createId("conversation"),
      mode: "guarded",
      status: "completed",
      revision: 2,
      eventSequence: 1,
      createdAt: 1,
      updatedAt: 2,
    });

    const cleanup = subscribeReconnectingRunSnapshots(
      connect,
      (snapshot, eventType) => snapshots.push({ snapshot, eventType }),
      scheduleReconnect,
    );
    first.onDisconnect.emit();
    first.onDisconnect.emit();
    expect(scheduleReconnect).toHaveBeenCalledOnce();
    reconnect?.();
    second.onMessage.emit({
      version: 1,
      type: "run.snapshot",
      run,
      eventType: "runtime_recovered",
    });

    expect(connect).toHaveBeenCalledTimes(2);
    expect(snapshots).toEqual([{ snapshot: run, eventType: "runtime_recovered" }]);
    cleanup();
    expect(secondDisconnect).toHaveBeenCalledOnce();
  });

  it("backs off with an increasing attempt count while the port cannot connect", () => {
    const scheduled: Array<{ attempt: number; run: () => void }> = [];
    const connect = vi.fn(() => {
      throw new Error("Extension context invalidated");
    });
    const cleanup = subscribeReconnectingRunSnapshots(
      connect,
      () => undefined,
      (run, attempt) => {
        scheduled.push({ attempt, run });
        return () => undefined;
      },
    );

    expect(scheduled.map(({ attempt }) => attempt)).toEqual([0]);
    for (let index = 0; index < 5; index++) scheduled[index]?.run();
    expect(scheduled.map(({ attempt }) => attempt)).toEqual([0, 1, 2, 3, 4, 5]);
    cleanup();
  });

  it("stops retrying once the scheduler reports the channel abandoned", () => {
    const connect = vi.fn(() => {
      throw new Error("Extension context invalidated");
    });
    const schedule = vi.fn(() => ({ cancel: vi.fn(), abandoned: true }));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const cleanup = subscribeReconnectingRunSnapshots(connect, () => undefined, schedule);

    expect(connect).toHaveBeenCalledOnce();
    expect(schedule).toHaveBeenCalledOnce();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("刷新页面") as unknown as string);
    warn.mockRestore();
    cleanup();
  });

  it("validates snapshots and disconnects the runtime port during cleanup", () => {
    const { onMessage, port } = createPort();
    const disconnect = vi.fn();
    const snapshots: unknown[] = [];
    const run = AgentRunSchema.parse({
      id: createId("run"),
      sessionId: createId("session"),
      conversationId: createId("conversation"),
      mode: "guarded",
      status: "paused",
      revision: 1,
      eventSequence: 0,
      createdAt: 1,
      updatedAt: 1,
    });

    const cleanup = subscribeRunSnapshots(
      () => ({ ...port, disconnect }),
      (snapshot) => snapshots.push(snapshot),
    );
    onMessage.emit({ version: 1, type: "run.snapshot", run: { id: "invalid" } });
    onMessage.emit({ version: 1, type: "run.snapshot", run });

    expect(snapshots).toEqual([run]);
    cleanup();
    expect(disconnect).toHaveBeenCalledOnce();
    expect(onMessage.listeners.size).toBe(0);
  });
});

describe("settings access", () => {
  it("allows extension pages opened in tabs and rejects content-script senders", () => {
    const extensionId = "abcdefghijklmnop";

    expect(
      isTrustedExtensionPage(
        {
          id: extensionId,
          url: `chrome-extension://${extensionId}/options.html`,
          tab: { id: 8 } as chrome.tabs.Tab,
        },
        extensionId,
      ),
    ).toBe(true);
    expect(
      isTrustedExtensionPage(
        {
          id: extensionId,
          url: "https://example.test/",
          tab: { id: 7 } as chrome.tabs.Tab,
        },
        extensionId,
      ),
    ).toBe(false);
  });
});
