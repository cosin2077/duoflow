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
  /** @deprecated Legacy config synchronization is no longer provided by the Chrome source. */
  dump?(): Promise<unknown>;
  /** @deprecated Legacy config synchronization is no longer provided by the Chrome source. */
  load?(): Promise<{ found: boolean; settings?: SettingsSnapshot }>;
  tts?(input: { text: string; voice?: string; rate?: number }): Promise<string>;
}

/** @deprecated Server /config routes were retired; retained only for importing legacy fixtures. */
export function parseServerLoadResult(value: unknown): {
  found: boolean;
  settings?: SettingsSnapshot;
} {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Server 配置响应无效");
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
  tts: async (input) => {
    return parseServerTtsResult(await background.call("server.tts", input));
  },
};

export type { ServerHealth, ServerSettings };
