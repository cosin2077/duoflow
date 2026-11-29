import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { AppError, isNodeError } from "../../shared/errors.js";
import type { RouteContext } from "../route-context.js";

export const MAX_CONFIG_SYNC_BODY_BYTES = 2 * 1024 * 1024;
const CONFIG_SYNC_DIRNAME = "config-sync";
const CONFIG_SYNC_FILENAME = "config-sync.v1.json";

export const ConfigSyncSummarySchema = z
  .object({
    providerCount: z.number().int().nonnegative(),
    memoryCount: z.number().int().nonnegative(),
    skillCount: z.number().int().nonnegative(),
    hookCount: z.number().int().nonnegative().default(0),
    automationCount: z.number().int().nonnegative().default(0),
    deviceName: z.string().max(120).optional(),
    extensionVersion: z.string().max(40).optional(),
  })
  .strict();

export const ConfigSyncEnvelopeSchema = z
  .object({
    version: z.literal(1),
    kdf: z.literal("PBKDF2-SHA256"),
    iterations: z.number().int().min(100_000).max(1_000_000),
    cipher: z.literal("AES-256-GCM"),
    salt: z.string().min(16).max(256),
    iv: z.string().min(12).max(128),
    ciphertext: z.string().min(16).max(1_800_000),
    updatedAt: z.number().int().positive(),
    summary: ConfigSyncSummarySchema,
  })
  .strict();

export type ConfigSyncEnvelope = z.infer<typeof ConfigSyncEnvelopeSchema>;

const ConfigSyncGetQuerySchema = z.object({
  metaOnly: z.enum(["0", "1", "true", "false"]).optional(),
});

const ConfigSyncGetResponseSchema = z.discriminatedUnion("found", [
  z
    .object({
      ok: z.literal(true),
      found: z.literal(false),
    })
    .strict(),
  z
    .object({
      ok: z.literal(true),
      found: z.literal(true),
      updatedAt: z.number().int().positive(),
      sizeBytes: z.number().int().nonnegative(),
      summary: ConfigSyncSummarySchema,
      envelope: ConfigSyncEnvelopeSchema.optional(),
    })
    .strict(),
]);

const ConfigSyncPutResponseSchema = z
  .object({
    ok: z.literal(true),
    updatedAt: z.number().int().positive(),
    sizeBytes: z.number().int().nonnegative(),
    summary: ConfigSyncSummarySchema,
  })
  .strict();

const ConfigSyncDeleteResponseSchema = z
  .object({
    ok: z.literal(true),
    deleted: z.boolean(),
  })
  .strict();

function configSyncFilePath(tenantBase: string): string {
  return path.join(tenantBase, CONFIG_SYNC_DIRNAME, CONFIG_SYNC_FILENAME);
}

async function atomicWriteUtf8(targetPath: string, content: string): Promise<void> {
  const dir = path.dirname(targetPath);
  await fs.promises.mkdir(dir, { recursive: true, mode: 0o700 });
  const tempPath = `${targetPath}.tmp-${crypto.randomUUID()}`;
  try {
    await fs.promises.writeFile(tempPath, content, { encoding: "utf8", mode: 0o600 });
    await fs.promises.rename(tempPath, targetPath);
  } catch (error) {
    await fs.promises.unlink(tempPath).catch(() => undefined);
    throw error;
  }
}

export async function registerConfigSyncRoutes(
  app: FastifyInstance,
  context: RouteContext,
): Promise<void> {
  const api = app.withTypeProvider<ZodTypeProvider>();
  const { apiMount } = context;

  api.get(
    `${apiMount}/config-sync`,
    {
      schema: {
        querystring: ConfigSyncGetQuerySchema,
        response: { 200: ConfigSyncGetResponseSchema },
      },
    },
    async (request) => {
      const tenant = context.getTenant(request);
      const targetPath = configSyncFilePath(tenant.paths.base);
      let raw: string;
      try {
        raw = await fs.promises.readFile(targetPath, "utf8");
      } catch (error) {
        if (isNodeError(error) && error.code === "ENOENT") {
          return { ok: true as const, found: false as const };
        }
        throw error;
      }

      let parsedJson: unknown;
      try {
        parsedJson = JSON.parse(raw);
      } catch {
        throw new AppError(500, "CONFIG_SYNC_CORRUPTED", "云端加密配置已损坏，请重新上传覆盖");
      }
      const parsed = ConfigSyncEnvelopeSchema.safeParse(parsedJson);
      if (!parsed.success) {
        throw new AppError(500, "CONFIG_SYNC_CORRUPTED", "云端加密配置格式不兼容，请重新上传覆盖");
      }

      const metaOnly = request.query.metaOnly === "1" || request.query.metaOnly === "true";
      const sizeBytes = Buffer.byteLength(raw, "utf8");
      return {
        ok: true as const,
        found: true as const,
        updatedAt: parsed.data.updatedAt,
        sizeBytes,
        summary: parsed.data.summary,
        ...(metaOnly ? {} : { envelope: parsed.data }),
      };
    },
  );

  api.put(
    `${apiMount}/config-sync`,
    {
      bodyLimit: MAX_CONFIG_SYNC_BODY_BYTES,
      schema: {
        body: ConfigSyncEnvelopeSchema,
        response: { 200: ConfigSyncPutResponseSchema },
      },
    },
    async (request) => {
      const tenant = context.getTenant(request);
      const envelope = request.body;
      const serialized = JSON.stringify(envelope);
      const sizeBytes = Buffer.byteLength(serialized, "utf8");
      const targetPath = configSyncFilePath(tenant.paths.base);

      await tenant.storagePolicy.withWrites([{ target: targetPath, nextBytes: sizeBytes }], () =>
        atomicWriteUtf8(targetPath, serialized),
      );

      return {
        ok: true as const,
        updatedAt: envelope.updatedAt,
        sizeBytes,
        summary: envelope.summary,
      };
    },
  );

  api.delete(
    `${apiMount}/config-sync`,
    {
      schema: {
        response: { 200: ConfigSyncDeleteResponseSchema },
      },
    },
    async (request) => {
      const tenant = context.getTenant(request);
      const targetPath = configSyncFilePath(tenant.paths.base);
      let deleted = false;
      await tenant.storagePolicy.withWrites([{ target: targetPath, nextBytes: 0 }], async () => {
        try {
          await fs.promises.unlink(targetPath);
          deleted = true;
        } catch (error) {
          if (!(isNodeError(error) && error.code === "ENOENT")) throw error;
        }
      });
      return { ok: true as const, deleted };
    },
  );
}
