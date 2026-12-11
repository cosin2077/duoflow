import type { ServerSettings } from "@duoflow/contracts";

import { createChromeRpcClient } from "../../platform/messaging/client";
import {
  type ConfigSyncDeleteOptions,
  type ConfigSyncDeleteResult,
  ConfigSyncDeleteResultSchema,
  type ConfigSyncPullOptions,
  type ConfigSyncPullResult,
  ConfigSyncPullResultSchema,
  type ConfigSyncPushOptions,
  type ConfigSyncPushResult,
  ConfigSyncPushResultSchema,
  type ConfigSyncStatusResult,
  ConfigSyncStatusResultSchema,
} from "./config-sync";
import {
  type ServerConnectionStatus,
  ServerConnectionStatusSchema,
  type ServerHealth,
  ServerHealthSchema,
} from "./types";

export interface ServerSource {
  health(): Promise<ServerHealth>;
  status?(): Promise<ServerConnectionStatus>;
  configSyncStatus?(): Promise<ConfigSyncStatusResult>;
  configSyncPush?(options?: ConfigSyncPushOptions): Promise<ConfigSyncPushResult>;
  configSyncPull?(options?: ConfigSyncPullOptions): Promise<ConfigSyncPullResult>;
  configSyncDelete?(options?: ConfigSyncDeleteOptions): Promise<ConfigSyncDeleteResult>;
  tts?(input: { text: string; voice?: string; rate?: number }): Promise<string>;
}

export function parseServerStatusResult(value: unknown): ServerConnectionStatus {
  return ServerConnectionStatusSchema.parse(value);
}

export function parseServerTtsResult(value: unknown): string {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Server TTS 响应无效");
  }
  const dataUrl = (value as { dataUrl?: unknown }).dataUrl;
  if (typeof dataUrl !== "string" || !dataUrl.startsWith("data:audio/")) {
    throw new Error("Server TTS 未返回音频");
  }
  return dataUrl;
}

const background = createChromeRpcClient();

export const chromeServerSource: ServerSource = {
  health: async () => ServerHealthSchema.parse(await background.call("server.health", {})),
  status: async () => parseServerStatusResult(await background.call("server.status", {})),
  configSyncStatus: async () =>
    ConfigSyncStatusResultSchema.parse(await background.call("server.config-sync.status", {})),
  configSyncPush: async (options = {}) =>
    ConfigSyncPushResultSchema.parse(await background.call("server.config-sync.push", options)),
  configSyncPull: async (options = {}) =>
    ConfigSyncPullResultSchema.parse(await background.call("server.config-sync.pull", options)),
  configSyncDelete: async (options = {}) =>
    ConfigSyncDeleteResultSchema.parse(await background.call("server.config-sync.delete", options)),
  tts: async (input) => {
    return parseServerTtsResult(await background.call("server.tts", input));
  },
};

export type { ServerHealth, ServerSettings };
