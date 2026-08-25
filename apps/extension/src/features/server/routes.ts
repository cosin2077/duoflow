import type { SettingsSnapshot } from "@web-assist/contracts";
import { z } from "zod";

import type { RpcRouter } from "../../platform/messaging/router";
import type { ServerClient } from "./client";
import { applyServerConfigPayload, buildServerConfigPayload } from "./config";
import { ServerHealthSchema } from "./types";

export interface ServerRouteSettings {
  getSnapshot(): Promise<SettingsSnapshot>;
  replaceSnapshot(input: unknown): Promise<SettingsSnapshot>;
}

export function registerServerRoutes<T extends RpcRouter>(
  router: T,
  client: ServerClient,
  settings: ServerRouteSettings,
): T {
  return router
    .register("server.health", z.object({}).strict(), async () => {
      const snapshot = await settings.getSnapshot();
      return ServerHealthSchema.parse(await client.health(snapshot.services.server));
    })
    .register("server.config.dump", z.object({}).strict(), async () => {
      const snapshot = await settings.getSnapshot();
      return client.json(snapshot.services.server, "/config/dump", {
        payload: buildServerConfigPayload(snapshot),
      });
    })
    .register("server.config.load", z.object({}).strict(), async () => {
      const snapshot = await settings.getSnapshot();
      const response = (await client.json(snapshot.services.server, "/config/load", {})) as {
        ok?: boolean;
        found?: boolean;
        payload?: unknown;
      };
      if (!response.ok) throw new Error("Server 配置读取失败");
      if (response.found === false) return { found: false };
      if (response.payload === undefined) throw new Error("Server 配置响应缺少 payload");
      const next = applyServerConfigPayload(snapshot, response.payload);
      await settings.replaceSnapshot(next);
      return { found: true, settings: next };
    });
}
