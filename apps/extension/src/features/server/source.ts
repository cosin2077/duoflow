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

const background = createChromeRpcClient();

export const chromeServerSource: ServerSource = {
  health: async () => ServerHealthSchema.parse(await background.call("server.health", {})),
  status: async () => parseServerStatusResult(await background.call("server.status", {})),
  dump: () => background.call("server.config.dump", {}),
  load: async () => {
    return parseServerLoadResult(await background.call("server.config.load", {}));
  },
};

export type { ServerHealth, ServerSettings };
