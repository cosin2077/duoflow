import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { AppError, isNodeError } from "../../shared/errors.js";
import type { RouteContext } from "../route-context.js";

export const MAX_CONFIG_SYNC_BODY_BYTES = 2 * 1024 * 1024;
export const MAX_CONFIG_SYNC_HISTORY = 5;
const CONFIG_SYNC_DIRNAME = "config-sync";
const CONFIG_SYNC_HISTORY_DIRNAME = "history";
const CONFIG_SYNC_FILENAME = "config-sync.v1.json";

export const ConfigSyncSummarySchema = z
  .object({
    providerCount: z.number().int().nonnegative(),
    memoryCount: z.number().int().nonnegative(),
    skillCount: z.number().int().nonnegative(),
    skillGuideCount: z.number().int().nonnegative().default(0),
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

const ConfigSyncHistoryItemSchema = z
  .object({
    updatedAt: z.number().int().positive(),
    sizeBytes: z.number().int().nonnegative(),
    summary: ConfigSyncSummarySchema,
  })
  .strict();

type ConfigSyncHistoryItem = z.infer<typeof ConfigSyncHistoryItemSchema>;

const ConfigSyncGetQuerySchema = z.object({
  metaOnly: z.enum(["0", "1", "true", "false"]).optional(),
  version: z
    .string()
    .regex(/^\d{1,16}$/)
    .optional(),
});

const ConfigSyncPutQuerySchema = z.object({
  expectedUpdatedAt: z
    .string()
    .regex(/^\d{1,16}$/)
    .optional(),
});

const ConfigSyncGetResponseSchema = z.discriminatedUnion("found", [
  z
    .object({
      ok: z.literal(true),
      found: z.literal(false),
      history: z.array(ConfigSyncHistoryItemSchema).default([]),
    })
    .strict(),
  z
    .object({
      ok: z.literal(true),
      found: z.literal(true),
      updatedAt: z.number().int().positive(),
      sizeBytes: z.number().int().nonnegative(),
      summary: ConfigSyncSummarySchema,
      history: z.array(ConfigSyncHistoryItemSchema).default([]),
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
    historyCount: z.number().int().nonnegative(),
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

function configSyncHistoryDir(tenantBase: string): string {
  return path.join(tenantBase, CONFIG_SYNC_DIRNAME, CONFIG_SYNC_HISTORY_DIRNAME);
}

function configSyncHistoryFilePath(tenantBase: string, updatedAt: number): string {
  return path.join(configSyncHistoryDir(tenantBase), `${updatedAt}.json`);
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

async function readEnvelopeFile(
  filePath: string,
): Promise<{ envelope: ConfigSyncEnvelope; sizeBytes: number; raw: string } | undefined> {
  let raw: string;
  try {
    raw = await fs.promises.readFile(filePath, "utf8");
  } catch (error) {
    if (isNodeError(error) && error.code === "ENOENT") return undefined;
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
  return {
    envelope: parsed.data,
    sizeBytes: Buffer.byteLength(raw, "utf8"),
    raw,
  };
}

async function listHistoryMeta(tenantBase: string): Promise<ConfigSyncHistoryItem[]> {
  const dir = configSyncHistoryDir(tenantBase);
  let entries: string[];
  try {
    entries = await fs.promises.readdir(dir);
  } catch (error) {
    if (isNodeError(error) && error.code === "ENOENT") return [];
    throw error;
  }
  const versions = entries
    .filter((name) => /^\d+\.json$/.test(name))
    .map((name) => Number(name.slice(0, -5)))
    .filter((n) => Number.isSafeInteger(n) && n > 0)
    .sort((a, b) => b - a);
  const items: ConfigSyncHistoryItem[] = [];
  for (const version of versions.slice(0, MAX_CONFIG_SYNC_HISTORY)) {
    try {
      const entry = await readEnvelopeFile(configSyncHistoryFilePath(tenantBase, version));
      if (entry) {
        items.push({
          updatedAt: entry.envelope.updatedAt,
          sizeBytes: entry.sizeBytes,
          summary: entry.envelope.summary,
        });
      }
    } catch {
      // Skip corrupted historical entry rather than blocking active config reads.
    }
  }
  return items;
}

async function pruneHistoryDir(tenantBase: string): Promise<number> {
  const dir = configSyncHistoryDir(tenantBase);
  let entries: string[];
  try {
    entries = await fs.promises.readdir(dir);
  } catch (error) {
    if (isNodeError(error) && error.code === "ENOENT") return 0;
    throw error;
  }
  const files = entries
    .filter((name) => /^\d+\.json$/.test(name))
    .sort((a, b) => Number(b.slice(0, -5)) - Number(a.slice(0, -5)));
  const stale = files.slice(MAX_CONFIG_SYNC_HISTORY);
  await Promise.all(
    stale.map((name) => fs.promises.unlink(path.join(dir, name)).catch(() => undefined)),
  );
  return Math.min(files.length, MAX_CONFIG_SYNC_HISTORY);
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
      const history = await listHistoryMeta(tenant.paths.base);
      const targetPath =
        request.query.version !== undefined
          ? configSyncHistoryFilePath(tenant.paths.base, Number(request.query.version))
          : configSyncFilePath(tenant.paths.base);
      const loaded = await readEnvelopeFile(targetPath);
      if (!loaded) {
        return { ok: true as const, found: false as const, history };
      }

      const metaOnly = request.query.metaOnly === "1" || request.query.metaOnly === "true";
      return {
        ok: true as const,
        found: true as const,
        updatedAt: loaded.envelope.updatedAt,
        sizeBytes: loaded.sizeBytes,
        summary: loaded.envelope.summary,
        history,
        ...(metaOnly ? {} : { envelope: loaded.envelope }),
      };
    },
  );

  api.put(
    `${apiMount}/config-sync`,
    {
      bodyLimit: MAX_CONFIG_SYNC_BODY_BYTES,
      schema: {
        querystring: ConfigSyncPutQuerySchema,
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
      const expectedUpdatedAt =
        request.query.expectedUpdatedAt !== undefined
          ? Number(request.query.expectedUpdatedAt)
          : undefined;

      let historyCount = 0;
      const writeTargets: Array<{ target: string; nextBytes: number }> = [
        { target: targetPath, nextBytes: sizeBytes },
      ];
      const existingBefore = await readEnvelopeFile(targetPath).catch(() => undefined);
      if (existingBefore && existingBefore.envelope.updatedAt !== envelope.updatedAt) {
        writeTargets.push({
          target: configSyncHistoryFilePath(tenant.paths.base, existingBefore.envelope.updatedAt),
          nextBytes: existingBefore.sizeBytes,
        });
      }

      await tenant.storagePolicy.withWrites(writeTargets, async () => {
        const current = await readEnvelopeFile(targetPath).catch(() => undefined);
        if (
          expectedUpdatedAt !== undefined &&
          current !== undefined &&
          current.envelope.updatedAt !== expectedUpdatedAt
        ) {
          throw new AppError(
            409,
            "CONFIG_SYNC_CONFLICT",
            "云端配置已被其他设备更新，请先刷新或还原后再上传",
          );
        }
        if (current && current.envelope.updatedAt !== envelope.updatedAt) {
          await atomicWriteUtf8(
            configSyncHistoryFilePath(tenant.paths.base, current.envelope.updatedAt),
            current.raw,
          );
        }
        await atomicWriteUtf8(targetPath, serialized);
        historyCount = await pruneHistoryDir(tenant.paths.base);
      });

      return {
        ok: true as const,
        updatedAt: envelope.updatedAt,
        sizeBytes,
        summary: envelope.summary,
        historyCount,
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
