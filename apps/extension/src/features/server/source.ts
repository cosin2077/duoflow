import {
  type ServerSettings,
  type SettingsSnapshot,
  SettingsSnapshotSchema,
} from "@web-assist/contracts";

import { createChromeRpcClient } from "../../platform/messaging/client";
import {
  type ServerConnectionStatus,
  ServerConnectionStatusSchema,
  type ServerHealth,
  ServerHealthSchema,
} from "./types";

export interface ServerSource {
  health(): Promise<ServerHealth>;
  status?(): Promise<ServerConnectionStatus>;
  dump(): Promise<unknown>;
  load(): Promise<{ found: boolean; settings?: SettingsSnapshot }>;
  tts?(input: { text: string; voice?: string; rate?: number }): Promise<string>;
}

export function parseServerLoadResult(value: unknown): {
  found: boolean;
  settings?: SettingsSnapshot;
} {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Server 配置响应无效");
  }
  const result = value as { found?: unknown; settings?: unknown };
  if (result.found !== true) return { found: false };
  if (result.settings === undefined) throw new Error("Server 配置响应缺少设置");
  return { found: true, settings: SettingsSnapshotSchema.parse(result.settings) };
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
  dump: () => background.call("server.config.dump", {}),
  load: async () => {
    return parseServerLoadResult(await background.call("server.config.load", {}));
  },
  tts: async (input) => {
    return parseServerTtsResult(await background.call("server.tts", input));
  },
};

export type { ServerHealth, ServerSettings };
