import { domainError, type SettingsSnapshot } from "@web-assist/contracts";
import { z } from "zod";

import type { RpcRouter } from "../../platform/messaging/router";
import type { ServerClient } from "./client";
import { applyServerConfigPayload, buildServerConfigPayload } from "./config";
import { ServerHealthSchema, ServerHttpError } from "./types";

export interface ServerRouteSettings {
  getSnapshot(): Promise<SettingsSnapshot>;
  replaceSnapshot(input: unknown): Promise<SettingsSnapshot>;
}

async function withServerRequest<T>(operation: () => Promise<T>): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    if (error instanceof ServerHttpError && error.status === 401) {
      throw domainError("PERMISSION_DENIED", "Server authentication failed");
    }
    throw error;
  }
}

function bytesToBase64(bytes: ArrayBuffer): string {
  let binary = "";
  for (const byte of new Uint8Array(bytes)) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function parseTtsBytes(bytes: ArrayBuffer): string {
  if (bytes.byteLength === 0) throw new Error("Server TTS 未返回音频");
  try {
    const value: unknown = JSON.parse(new TextDecoder().decode(bytes));
    if (value && typeof value === "object" && !Array.isArray(value)) {
      const response = value as { ok?: unknown; error?: unknown };
      if (response.ok === false && typeof response.error === "string") {
        throw new Error(response.error);
      }
    }
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
  }
  return `data:audio/mpeg;base64,${bytesToBase64(bytes)}`;
}

export function registerServerRoutes<T extends RpcRouter>(
  router: T,
  client: ServerClient,
  settings: ServerRouteSettings,
): T {
  return router
    .register("server.health", z.object({}).strict(), async () => {
      const snapshot = await settings.getSnapshot();
      return withServerRequest(async () =>
        ServerHealthSchema.parse(await client.health(snapshot.services.server)),
      );
    })
    .register("server.status", z.object({}).strict(), async () => {
      const snapshot = await settings.getSnapshot();
      return withServerRequest(async () => {
        const connection = await client.probe(snapshot.services.server);
        return {
          health: connection.health,
          toolCount: connection.tools.length,
          toolDiagnostics: connection.toolDiagnostics ?? [],
          generation: connection.generation,
        };
      });
    })
    .register("server.config.dump", z.object({}).strict(), async () => {
      const snapshot = await settings.getSnapshot();
      return withServerRequest(() =>
        client.json(snapshot.services.server, "/config/dump", {
          payload: buildServerConfigPayload(snapshot),
        }),
      );
    })
    .register("server.config.load", z.object({}).strict(), async () => {
      const snapshot = await settings.getSnapshot();
      return withServerRequest(async () => {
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
    })
    .register(
      "server.tts",
      z
        .object({
          text: z.string().trim().min(1).max(20_000),
          voice: z.string().trim().max(80).optional(),
          rate: z.number().int().min(90).max(500).optional(),
        })
        .strict(),
      async ({ text, voice, rate }) => {
        const snapshot = await settings.getSnapshot();
        return withServerRequest(async () => ({
          dataUrl: parseTtsBytes(
            await client.binary(snapshot.services.server, "/tts/edge", {
              text,
              ...(voice === undefined ? {} : { voice }),
              ...(rate === undefined ? {} : { rate }),
            }),
          ),
        }));
      },
    );
}
