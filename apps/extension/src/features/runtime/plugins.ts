import {
  type RuntimePlugin,
  RuntimePluginSchema,
  type RuntimePluginSubscription,
} from "@web-assist/contracts";
import { z } from "zod";

import type { WebAssistDatabase } from "../../platform/storage/database";
import type { RuntimeScheduler } from "./scheduler";

const RuntimePluginDefinitionSchema = RuntimePluginSchema.omit({
  enabled: true,
  taskIds: true,
  createdAt: true,
  updatedAt: true,
}).extend({
  enabled: z.boolean().default(true),
  subscriptions: RuntimePluginSchema.shape.subscriptions.default([]),
  owner: RuntimePluginSchema.shape.owner.default({ kind: "trusted" }),
});

function hostName(value: string): string {
  try {
    return new URL(value.includes("://") ? value : `https://${value}`).hostname.toLowerCase();
  } catch {
    return "";
  }
}

function sameOwner(left: RuntimePlugin["owner"], right: RuntimePlugin["owner"]): boolean {
  if (left.kind !== right.kind) return false;
  return left.kind === "trusted" || (right.kind === "page" && left.origin === right.origin);
}

function sameSubscription(
  left: RuntimePluginSubscription,
  right: RuntimePluginSubscription,
): boolean {
  return (
    left.event === right.event &&
    left.conversationId === right.conversationId &&
    left.instruction === right.instruction &&
    left.trigger === right.trigger &&
    left.allowSteer === right.allowSteer
  );
}

export class RuntimePluginManager {
  constructor(
    private readonly database: WebAssistDatabase,
    private readonly scheduler: RuntimeScheduler,
    private readonly now: () => number = Date.now,
  ) {}

  async register(input: unknown): Promise<RuntimePlugin> {
    const definition = RuntimePluginDefinitionSchema.parse(input);
    if (await this.database.runtimePlugins.get(definition.id)) {
      throw new Error(`插件已注册: ${definition.id}`);
    }
    const now = this.now();
    const plugin = RuntimePluginSchema.parse({
      ...definition,
      taskIds: [],
      createdAt: now,
      updatedAt: now,
    });
    await this.database.runtimePlugins.add(plugin);
    return plugin;
  }

  async unregister(id: string): Promise<boolean> {
    const taskIds = await this.database.transaction(
      "rw",
      this.database.runtimePlugins,
      this.database.runtimeTasks,
      async () => {
        const plugin = await this.database.runtimePlugins.get(id);
        if (plugin === undefined) return undefined;
        const tasks = await this.database.runtimeTasks.where("pluginId").equals(id).toArray();
        await this.database.runtimeTasks.bulkDelete(tasks.map((task) => task.id));
        await this.database.runtimePlugins.delete(id);
        return tasks.map((task) => task.id);
      },
    );
    if (taskIds === undefined) return false;
    await Promise.all(taskIds.map((taskId) => this.scheduler.cancel(taskId)));
    await this.scheduler.arm();
    return true;
  }

  async list(): Promise<RuntimePlugin[]> {
    const plugins = await this.database.runtimePlugins.orderBy("updatedAt").reverse().toArray();
    return plugins.map((plugin) => RuntimePluginSchema.parse(plugin));
  }

  async emit(
    event: string,
    payload: unknown,
    options: { source: string; host?: string; conversationId?: string },
  ): Promise<string[]> {
    const payloadConversationId =
      typeof payload === "object" &&
      payload !== null &&
      "conversationId" in payload &&
      typeof payload.conversationId === "string"
        ? payload.conversationId
        : undefined;
    if (
      options.conversationId !== undefined &&
      payloadConversationId !== undefined &&
      options.conversationId !== payloadConversationId
    ) {
      return [];
    }
    const conversationId = options.conversationId ?? payloadConversationId;
    const eventHost = options.host === undefined ? "" : hostName(options.host);
    const plugins = (await this.list()).filter((plugin) => plugin.enabled);
    const scheduled: string[] = [];
    for (const plugin of plugins) {
      if (
        plugin.owner.kind === "page" &&
        (!eventHost || eventHost !== hostName(plugin.owner.origin))
      ) {
        continue;
      }
      for (const subscription of plugin.subscriptions.filter(
        (item) =>
          item.event === event &&
          (item.conversationId === undefined || item.conversationId === conversationId),
      )) {
        const task = await this.scheduleSubscription(plugin, subscription, conversationId);
        if (task !== undefined) scheduled.push(task.id);
      }
    }
    return scheduled;
  }

  private async scheduleSubscription(
    plugin: RuntimePlugin,
    subscription: RuntimePluginSubscription,
    eventConversationId?: string,
  ) {
    const conversationId = subscription.conversationId ?? eventConversationId;
    const task = await this.scheduler.schedule({
      pluginId: plugin.id,
      ...(conversationId === undefined ? {} : { conversationId }),
      schedule: { type: "delay", delayMs: 0 },
      action: {
        type: "agent",
        instruction: subscription.instruction,
        trigger: subscription.trigger,
        allowSteer: subscription.allowSteer,
      },
      misfire: "coalesce",
      enabled: true,
    });
    const linked = await this.database.transaction(
      "rw",
      this.database.runtimePlugins,
      this.database.runtimeTasks,
      async () => {
        const current = await this.database.runtimePlugins.get(plugin.id);
        if (
          current === undefined ||
          !current.enabled ||
          !sameOwner(current.owner, plugin.owner) ||
          !current.subscriptions.some((item) => sameSubscription(item, subscription))
        ) {
          await this.database.runtimeTasks.delete(task.id);
          return false;
        }
        await this.database.runtimePlugins.put(
          RuntimePluginSchema.parse({
            ...current,
            taskIds: [...new Set([...current.taskIds, task.id])].slice(-128),
            updatedAt: this.now(),
          }),
        );
        return true;
      },
    );
    if (!linked) {
      await this.scheduler.cancel(task.id);
      return undefined;
    }
    return task;
  }
}
