import {
  AgentStorageContentTypeSchema,
  AgentStorageListPathSchema,
  AgentStoragePathSchema,
  domainError,
  type SettingsSnapshot,
} from "@duoflow/contracts";
import { z } from "zod";

import type { RpcRouter } from "../../platform/messaging/router";
import { SERVER_TTS_TIMEOUT_MS, type ServerClient } from "./client";
import {
  ConfigSyncPullModeSchema,
  ConfigSyncVersionIdSchema,
  type ServerConfigSyncService,
} from "./config-sync";
import { ServerHealthSchema, ServerHttpError } from "./types";

export interface ServerRouteSettings {
  getSnapshot(): Promise<SettingsSnapshot>;
  replaceSnapshot(
    input: unknown,
    options?: {
      includeIncomingSiteApiKeys?: boolean;
      includeIncomingSecretsAndPermissions?: boolean;
    },
  ): Promise<SettingsSnapshot>;
}

const AgentStorageIfMatchSchema = z.string().regex(/^[a-f0-9]{64}$/u);
const AgentStorageConditionSchema = z
  .object({
    ifMatch: AgentStorageIfMatchSchema.optional(),
    ifNoneMatch: z.literal(true).optional(),
  })
  .superRefine((value, context) => {
    if (value.ifMatch !== undefined && value.ifNoneMatch === true) {
      context.addIssue({ code: "custom", message: "ifMatch 与 ifNoneMatch 不能同时使用" });
    }
  });

const AgentStorageListRouteSchema = z
  .object({
    path: AgentStorageListPathSchema.optional(),
    recursive: z.boolean().optional(),
    limit: z.number().int().min(1).max(100).optional(),
    cursor: z.string().max(16_384).optional(),
  })
  .strict();

const AgentStorageGetRouteSchema = z.object({ path: AgentStoragePathSchema }).strict();

const AgentStoragePutRouteSchema = z
  .object({
    path: AgentStoragePathSchema,
    content: z.string(),
    contentType: AgentStorageContentTypeSchema,
  })
  .merge(AgentStorageConditionSchema)
  .strict();

const AgentStorageDeleteRouteSchema = z
  .object({ path: AgentStoragePathSchema })
  .merge(AgentStorageConditionSchema)
  .strict();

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
  configSync?: ServerConfigSyncService,
): T {
  const registered = router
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
    .register("server.storage.list", AgentStorageListRouteSchema, async (input) => {
      const snapshot = await settings.getSnapshot();
      return withServerRequest(() =>
        client.getJson(
          snapshot.services.server,
          `/storage/files?${new URLSearchParams(
            Object.entries(input)
              .filter(([, value]) => value !== undefined)
              .map(([key, value]) => [key, String(value)]),
          )}`,
        ),
      );
    })
    .register("server.storage.get", AgentStorageGetRouteSchema, async ({ path }) => {
      const snapshot = await settings.getSnapshot();
      return withServerRequest(() =>
        client.getJson(snapshot.services.server, `/storage/file?path=${encodeURIComponent(path)}`),
      );
    })
    .register("server.storage.put", AgentStoragePutRouteSchema, async (input) => {
      const snapshot = await settings.getSnapshot();
      return withServerRequest(() =>
        client.requestJson(snapshot.services.server, "/storage/file", "PUT", input),
      );
    })
    .register("server.storage.delete", AgentStorageDeleteRouteSchema, async (input) => {
      const snapshot = await settings.getSnapshot();
      return withServerRequest(() =>
        client.requestJson(snapshot.services.server, "/storage/file", "DELETE", input),
      );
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
            await client.binary(
              snapshot.services.server,
              "/tts/edge",
              {
                text,
                ...(voice === undefined ? {} : { voice }),
                ...(rate === undefined ? {} : { rate }),
              },
              undefined,
              { timeoutMs: SERVER_TTS_TIMEOUT_MS },
            ),
          ),
        }));
      },
    );
  if (configSync) {
    registered
      .register("server.config-sync.status", z.object({}).strict(), () =>
        withServerRequest(() => configSync.status()),
      )
      .register(
        "server.config-sync.push",
        z
          .object({
            expectedUpdatedAt: z.number().int().positive().optional(),
          })
          .strict(),
        (input) => withServerRequest(() => configSync.push(input)),
      )
      .register(
        "server.config-sync.pull",
        z
          .object({
            mode: ConfigSyncPullModeSchema.optional(),
            version: ConfigSyncVersionIdSchema.optional(),
          })
          .strict(),
        (input) => withServerRequest(() => configSync.pull(input)),
      )
      .register(
        "server.config-sync.delete",
        z
          .object({
            version: ConfigSyncVersionIdSchema.optional(),
          })
          .strict(),
        (input) => withServerRequest(() => configSync.delete(input)),
      );
  }
  return registered;
}
