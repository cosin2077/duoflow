import "fake-indexeddb/auto";

import { createId, type RuntimeTask } from "@web-assist/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";

import { WebAssistDatabase } from "../../platform/storage/database";
import { RuntimePluginManager } from "./plugins";
import { RUNTIME_TASK_ALARM, RuntimeScheduler, type RuntimeTaskOutcome } from "./scheduler";

const databases: WebAssistDatabase[] = [];

function setup() {
  const database = new WebAssistDatabase(`web-assist-plugins-${crypto.randomUUID()}`);
  databases.push(database);
  const alarms = { create: vi.fn(async () => undefined), clear: vi.fn(async () => true) };
  const execute = vi.fn<(task: RuntimeTask, signal: AbortSignal) => Promise<RuntimeTaskOutcome>>(
    async () => ({ status: "handled" }),
  );
  const scheduler = RuntimeScheduler.open(database, {
    alarms,
    execute,
    owner: "worker-a",
    now: () => 10_000,
  });
  return {
    database,
    execute,
    scheduler,
    manager: new RuntimePluginManager(database, scheduler, () => 10_000),
  };
}

afterEach(async () => {
  await Promise.all(databases.splice(0).map((database) => database.delete()));
});

describe("RuntimePluginManager", () => {
  it("persists only declarative subscriptions and converts a matching event into a task", async () => {
    const { database, manager } = setup();
    const conversationId = createId("conversation");
    await manager.register({
      id: "daily-review",
      name: "每日检查",
      subscriptions: [
        { event: "document.ready", conversationId, instruction: "总结页面", trigger: "queue" },
      ],
    });

    await manager.emit(
      "document.ready",
      { documentId: "doc-1", conversationId },
      { source: "content", host: "example.com", conversationId },
    );

    expect(await database.runtimePlugins.get("daily-review")).toMatchObject({
      id: "daily-review",
      subscriptions: [{ event: "document.ready", instruction: "总结页面" }],
    });
    const tasks = await database.runtimeTasks.where("pluginId").equals("daily-review").toArray();
    expect(tasks).toHaveLength(1);
    expect(tasks[0]).toMatchObject({
      conversationId,
      action: { type: "agent", instruction: "总结页面", trigger: "queue" },
    });
  });

  it("rejects a conflicting plugin name instead of silently replacing it", async () => {
    const { manager } = setup();
    await manager.register({ id: "same", name: "First", subscriptions: [] });

    await expect(
      manager.register({ id: "same", name: "Second", subscriptions: [] }),
    ).rejects.toThrow("插件已注册");
  });

  it("isolates page plugin events by host and conversation scope", async () => {
    const { database, manager } = setup();
    const conversationId = createId("conversation");
    const foreignConversationId = createId("conversation");
    await manager.register({
      id: "page-review",
      name: "页面检查",
      owner: { kind: "page", origin: "https://example.com" },
      subscriptions: [
        { event: "document.ready", conversationId, instruction: "检查页面", trigger: "queue" },
      ],
    });

    await expect(
      manager.emit(
        "document.ready",
        { conversationId },
        { source: "content", host: "other.example", conversationId },
      ),
    ).resolves.toEqual([]);
    await expect(
      manager.emit(
        "document.ready",
        { conversationId: foreignConversationId },
        { source: "content", host: "example.com", conversationId },
      ),
    ).resolves.toEqual([]);
    await expect(
      manager.emit(
        "document.ready",
        { conversationId },
        { source: "content", host: "https://example.com/article", conversationId },
      ),
    ).resolves.toHaveLength(1);

    const tasks = await database.runtimeTasks.where("pluginId").equals("page-review").toArray();
    expect(tasks).toHaveLength(1);
    expect(tasks[0]?.conversationId).toBe(conversationId);
  });

  it("uses the event conversation when a trusted subscription has no fixed conversation", async () => {
    const { database, manager } = setup();
    const conversationId = createId("conversation");
    await manager.register({
      id: "conversation-aware",
      name: "会话事件",
      subscriptions: [{ event: "agent.completed", instruction: "总结本轮", trigger: "queue" }],
    });

    await manager.emit(
      "agent.completed",
      { conversationId },
      { source: "supervisor", conversationId },
    );

    const tasks = await database.runtimeTasks
      .where("pluginId")
      .equals("conversation-aware")
      .toArray();
    expect(tasks[0]?.conversationId).toBe(conversationId);
  });

  it("unregisters a plugin and all tasks it owns", async () => {
    const { database, manager, scheduler } = setup();
    await manager.register({ id: "temporary", name: "Temporary", subscriptions: [] });
    await scheduler.schedule({
      id: "owned-task",
      pluginId: "temporary",
      schedule: { type: "once", runAt: 20_000 },
      action: { type: "event", event: "document.ready" },
      misfire: "coalesce",
      enabled: true,
    });

    await expect(manager.unregister("temporary")).resolves.toBe(true);
    await expect(database.runtimePlugins.get("temporary")).resolves.toBeUndefined();
    await expect(database.runtimeTasks.get("owned-task")).resolves.toBeUndefined();
  });

  it("does not leave a task when its plugin is unregistered during scheduling", async () => {
    const { database, manager, scheduler } = setup();
    const conversationId = createId("conversation");
    await manager.register({
      id: "racing-plugin",
      name: "Racing plugin",
      subscriptions: [
        { event: "document.ready", conversationId, instruction: "检查页面", trigger: "queue" },
      ],
    });
    const schedule = scheduler.schedule.bind(scheduler);
    vi.spyOn(scheduler, "schedule").mockImplementation(async (input) => {
      await manager.unregister("racing-plugin");
      return schedule(input);
    });

    await expect(
      manager.emit(
        "document.ready",
        { conversationId },
        { source: "content", host: "example.com", conversationId },
      ),
    ).resolves.toEqual([]);
    await expect(database.runtimePlugins.get("racing-plugin")).resolves.toBeUndefined();
    await expect(
      database.runtimeTasks.where("pluginId").equals("racing-plugin").toArray(),
    ).resolves.toEqual([]);
  });

  it("aborts an in-flight plugin task when the plugin is unregistered", async () => {
    const { database, execute, manager, scheduler } = setup();
    const conversationId = createId("conversation");
    let signal: AbortSignal | undefined;
    let release: () => void = () => undefined;
    execute.mockImplementation(
      (_task, currentSignal) =>
        new Promise((resolve) => {
          signal = currentSignal;
          release = () => resolve({ status: "handled" });
        }),
    );
    await manager.register({
      id: "active-plugin",
      name: "Active plugin",
      subscriptions: [
        { event: "document.ready", conversationId, instruction: "检查页面", trigger: "queue" },
      ],
    });
    await manager.emit(
      "document.ready",
      { conversationId },
      { source: "content", host: "example.com", conversationId },
    );
    const alarm = scheduler.handleAlarm(RUNTIME_TASK_ALARM);
    await vi.waitFor(() => expect(signal).toBeDefined());

    try {
      await expect(manager.unregister("active-plugin")).resolves.toBe(true);
      expect(signal?.aborted).toBe(true);
      await expect(database.runtimeTasks.count()).resolves.toBe(0);
    } finally {
      release();
      await alarm;
    }
  });

  it("does not attach a stale subscription to a replacement plugin with the same id", async () => {
    const { database, manager, scheduler } = setup();
    const conversationId = createId("conversation");
    await manager.register({
      id: "replaced-plugin",
      name: "Old plugin",
      subscriptions: [
        { event: "document.ready", conversationId, instruction: "旧指令", trigger: "queue" },
      ],
    });
    const schedule = scheduler.schedule.bind(scheduler);
    vi.spyOn(scheduler, "schedule").mockImplementation(async (input) => {
      await manager.unregister("replaced-plugin");
      await manager.register({
        id: "replaced-plugin",
        name: "New plugin",
        subscriptions: [
          { event: "document.ready", conversationId, instruction: "新指令", trigger: "queue" },
        ],
      });
      return schedule(input);
    });

    await expect(
      manager.emit(
        "document.ready",
        { conversationId },
        { source: "content", host: "example.com", conversationId },
      ),
    ).resolves.toEqual([]);
    await expect(database.runtimePlugins.get("replaced-plugin")).resolves.toMatchObject({
      name: "New plugin",
      subscriptions: [{ instruction: "新指令" }],
      taskIds: [],
    });
    await expect(
      database.runtimeTasks.where("pluginId").equals("replaced-plugin").toArray(),
    ).resolves.toEqual([]);
  });
});
