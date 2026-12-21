import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { AppError, isNodeError } from "../../shared/errors.js";
import type { RouteContext } from "../route-context.js";

export const MAX_TRAJECTORY_BODY_BYTES = 12 * 1024 * 1024;
export const MAX_TRAJECTORY_FILES = 500;
const TRAJECTORIES_DIRNAME = "trajectories";
const TRAJECTORIES_INDEX_FILENAME = ".index.json";
const TRAJECTORY_ID_REGEX =
  /^(?:[0-9]{8}T[0-9]{6}Z-[a-zA-Z0-9_-]{1,64}|conv-[a-zA-Z0-9_-]{1,120})$/;

export const TrajectoryUploadMetaSchema = z
  .object({
    uploadMode: z.enum(["run", "conversation-overwrite"]).optional(),
    schemaVersion: z.number().int().positive().optional(),
    runId: z.string().trim().min(1).max(120).optional(),
    traceId: z.string().trim().min(1).max(160).optional(),
    conversationId: z.string().trim().min(1).max(160).optional(),
    title: z.string().max(300).optional(),
    origin: z.string().max(300).optional(),
    siteUrl: z.string().max(1000).optional(),
    clientName: z.string().trim().max(120).optional(),
    extensionVersion: z.string().trim().max(40).optional(),
    provider: z
      .object({
        model: z.string().max(200).optional(),
        kind: z.string().max(80).optional(),
      })
      .passthrough()
      .optional(),
  })
  .passthrough();

export const TrajectoryDiagnosticsSchema = z
  .object({
    turnCount: z.number().int().nonnegative().optional(),
    runCount: z.number().int().nonnegative().optional(),
    messageCount: z.number().int().nonnegative().optional(),
    modelCalls: z.number().int().nonnegative().optional(),
    toolCalls: z.number().int().nonnegative().optional(),
    totalTokens: z.number().int().nonnegative().optional(),
    peakInputTokens: z.number().int().nonnegative().optional(),
    toolFailureCount: z.number().int().nonnegative().optional(),
    compactionCount: z.number().int().nonnegative().optional(),
    signals: z.array(z.string().max(64)).max(32).optional(),
    hasIssues: z.boolean().optional(),
  })
  .passthrough();

export const TrajectoryReportRunSummarySchema = z
  .object({
    runId: z.string().min(1).max(120),
    traceId: z.string().min(1).max(160),
    scriptVersion: z.string().max(40).nullable().optional(),
    origin: z.string().max(300).nullable().optional(),
    mode: z.string().max(60).nullable().optional(),
    source: z.string().max(60).nullable().optional(),
    startedAt: z.number().nullable().optional(),
    endedAt: z.number().nullable().optional(),
    durationMs: z.number().nullable().optional(),
    outcome: z.string().max(120).optional(),
    taskOutcome: z.string().max(60).optional(),
    recordingComplete: z.boolean().optional(),
    calls: z.array(z.unknown()).optional(),
    tools: z.array(z.unknown()).optional(),
    errors: z.array(z.unknown()).optional(),
    metrics: z
      .object({
        durationMs: z.number().nullable().optional(),
        modelWorkMs: z.number().optional(),
        modelCalls: z.number().int().nonnegative().optional(),
        toolCalls: z.number().int().nonnegative().optional(),
        inputTokens: z.number().nullable().optional(),
        outputTokens: z.number().nullable().optional(),
        totalTokens: z.number().nullable().optional(),
      })
      .passthrough()
      .optional(),
  })
  .passthrough();

export const TrajectoryUploadBodySchema = z
  .object({
    format: z.literal("duoflow-trajectory-report"),
    version: z.literal(1),
    taskOutcome: z.string().max(60).default("unknown"),
    runs: z.array(TrajectoryReportRunSummarySchema).min(1).max(256),
    diagnostics: TrajectoryDiagnosticsSchema.optional(),
    meta: TrajectoryUploadMetaSchema.optional(),
  })
  .passthrough();

export type TrajectoryUploadBody = z.infer<typeof TrajectoryUploadBodySchema>;

export const TrajectoryIndexItemSchema = z
  .object({
    id: z.string().regex(TRAJECTORY_ID_REGEX),
    receivedAt: z.number().int().positive(),
    uploadMode: z.enum(["run", "conversation-overwrite"]).optional(),
    runId: z.string().max(120),
    traceId: z.string().max(160),
    conversationId: z.string().max(160).optional(),
    title: z.string().max(300).optional(),
    origin: z.string().max(300).optional(),
    model: z.string().max(200).optional(),
    outcome: z.string().max(120),
    taskOutcome: z.string().max(60),
    recordingComplete: z.boolean(),
    runCount: z.number().int().nonnegative().optional(),
    turnCount: z.number().int().nonnegative().optional(),
    messageCount: z.number().int().nonnegative().optional(),
    modelCalls: z.number().int().nonnegative(),
    toolCalls: z.number().int().nonnegative(),
    totalTokens: z.number().int().nonnegative().optional(),
    peakInputTokens: z.number().int().nonnegative().optional(),
    toolFailures: z.number().int().nonnegative().optional(),
    compactionCount: z.number().int().nonnegative().optional(),
    hasIssues: z.boolean().optional(),
    signals: z.array(z.string().max(64)).max(32).optional(),
    durationMs: z.number().nullable().optional(),
    clientName: z.string().max(120).optional(),
    extensionVersion: z.string().max(40).optional(),
    sizeBytes: z.number().int().nonnegative(),
  })
  .strict();

export type TrajectoryIndexItem = z.infer<typeof TrajectoryIndexItemSchema>;

const TrajectoryIndexFileSchema = z.object({
  version: z.literal(1),
  items: z.array(TrajectoryIndexItemSchema),
});

const TrajectoryUploadResponseSchema = z
  .object({
    ok: z.literal(true),
    id: z.string().regex(TRAJECTORY_ID_REGEX),
    receivedAt: z.number().int().positive(),
    sizeBytes: z.number().int().nonnegative(),
    runId: z.string().max(120),
    traceId: z.string().max(160),
    overwritten: z.boolean().optional(),
    runCount: z.number().int().nonnegative().optional(),
  })
  .strict();

const TrajectoryListQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
  runId: z.string().trim().min(1).max(120).optional(),
  conversationId: z.string().trim().min(1).max(160).optional(),
  outcome: z.string().trim().min(1).max(120).optional(),
  hasIssues: z.enum(["true", "false"]).optional(),
});

const TrajectoryListResponseSchema = z
  .object({
    ok: z.literal(true),
    total: z.number().int().nonnegative(),
    items: z.array(TrajectoryIndexItemSchema),
  })
  .strict();

const TrajectoryIdParamsSchema = z.object({
  id: z.string().regex(TRAJECTORY_ID_REGEX),
});

const TrajectoryDeleteResponseSchema = z
  .object({
    ok: z.literal(true),
    deleted: z.boolean(),
  })
  .strict();

function trajectoriesDir(tenantBase: string): string {
  return path.join(tenantBase, TRAJECTORIES_DIRNAME);
}

function trajectoryIndexPath(tenantBase: string): string {
  return path.join(trajectoriesDir(tenantBase), TRAJECTORIES_INDEX_FILENAME);
}

function trajectoryFilePath(tenantBase: string, id: string): string {
  return path.join(trajectoriesDir(tenantBase), `${id}.json`);
}

function formatUtcTimestampSlug(timestampMs: number): string {
  const iso = new Date(timestampMs).toISOString();
  // "2026-12-20T06:15:30.123Z" -> "20261220T061530Z"
  return `${iso.slice(0, 4)}${iso.slice(5, 7)}${iso.slice(8, 10)}T${iso.slice(11, 13)}${iso.slice(14, 16)}${iso.slice(17, 19)}Z`;
}

function sanitizeIdFragment(raw: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 36);
  return cleaned.length > 0 ? cleaned : "run";
}

function createTrajectoryId(timestampMs: number, runId: string): string {
  const suffix = crypto.randomBytes(4).toString("hex");
  return `${formatUtcTimestampSlug(timestampMs)}-${sanitizeIdFragment(runId)}-${suffix}`;
}

function createConversationTrajectoryId(conversationId: string): string {
  const cleaned = conversationId.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 120);
  return `conv-${cleaned.length > 0 ? cleaned : "unknown"}`;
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

function summarizeTrajectory(
  id: string,
  receivedAt: number,
  sizeBytes: number,
  body: TrajectoryUploadBody,
): TrajectoryIndexItem {
  const latestRun = body.runs[body.runs.length - 1];
  const runId = body.meta?.runId ?? latestRun?.runId ?? "unknown";
  const traceId = body.meta?.traceId ?? latestRun?.traceId ?? "unknown";
  const origin = body.meta?.origin ?? latestRun?.origin ?? undefined;
  const extensionVersion = body.meta?.extensionVersion ?? latestRun?.scriptVersion ?? undefined;
  const modelCalls =
    body.diagnostics?.modelCalls ??
    body.runs.reduce((sum, run) => sum + (run.metrics?.modelCalls ?? run.calls?.length ?? 0), 0);
  const toolCalls =
    body.diagnostics?.toolCalls ??
    body.runs.reduce((sum, run) => sum + (run.metrics?.toolCalls ?? run.tools?.length ?? 0), 0);
  const totalDuration = body.runs.reduce(
    (sum, run) => sum + (run.metrics?.durationMs ?? run.durationMs ?? 0),
    0,
  );
  const durationMs =
    body.runs.length > 1
      ? totalDuration
      : (latestRun?.metrics?.durationMs ?? latestRun?.durationMs ?? null);
  const outcome = latestRun?.outcome ?? "unknown";
  const recordingComplete = body.runs.every((run) => run.recordingComplete !== false);
  const totalTokens =
    body.diagnostics?.totalTokens ??
    body.runs.reduce((sum, run) => sum + (run.metrics?.totalTokens ?? 0), 0);
  const model = body.meta?.provider?.model;

  return {
    id,
    receivedAt,
    ...(body.meta?.uploadMode ? { uploadMode: body.meta.uploadMode } : {}),
    runId,
    traceId,
    ...(body.meta?.conversationId ? { conversationId: body.meta.conversationId } : {}),
    ...(body.meta?.title ? { title: body.meta.title } : {}),
    ...(origin ? { origin } : {}),
    ...(model ? { model } : {}),
    outcome,
    taskOutcome: body.taskOutcome,
    recordingComplete,
    runCount: body.diagnostics?.runCount ?? body.runs.length,
    ...(body.diagnostics?.turnCount !== undefined ? { turnCount: body.diagnostics.turnCount } : {}),
    ...(body.diagnostics?.messageCount !== undefined
      ? { messageCount: body.diagnostics.messageCount }
      : {}),
    modelCalls,
    toolCalls,
    ...(totalTokens > 0 ? { totalTokens } : {}),
    ...(body.diagnostics?.peakInputTokens !== undefined
      ? { peakInputTokens: body.diagnostics.peakInputTokens }
      : {}),
    ...(body.diagnostics?.toolFailureCount !== undefined
      ? { toolFailures: body.diagnostics.toolFailureCount }
      : {}),
    ...(body.diagnostics?.compactionCount !== undefined
      ? { compactionCount: body.diagnostics.compactionCount }
      : {}),
    ...(body.diagnostics?.hasIssues !== undefined ? { hasIssues: body.diagnostics.hasIssues } : {}),
    ...(body.diagnostics?.signals?.length ? { signals: body.diagnostics.signals } : {}),
    durationMs,
    ...(body.meta?.clientName ? { clientName: body.meta.clientName } : {}),
    ...(extensionVersion ? { extensionVersion } : {}),
    sizeBytes,
  };
}

async function readIndexItems(tenantBase: string): Promise<TrajectoryIndexItem[] | undefined> {
  try {
    const raw = await fs.promises.readFile(trajectoryIndexPath(tenantBase), "utf8");
    const parsed = TrajectoryIndexFileSchema.safeParse(JSON.parse(raw));
    if (!parsed.success) return undefined;
    return parsed.data.items;
  } catch (error) {
    if (isNodeError(error) && error.code === "ENOENT") return undefined;
    return undefined;
  }
}

async function rebuildIndexFromDisk(tenantBase: string): Promise<TrajectoryIndexItem[]> {
  const dir = trajectoriesDir(tenantBase);
  let entries: string[];
  try {
    entries = await fs.promises.readdir(dir);
  } catch (error) {
    if (isNodeError(error) && error.code === "ENOENT") return [];
    throw error;
  }
  const files = entries
    .filter((name) => name.endsWith(".json") && name !== TRAJECTORIES_INDEX_FILENAME)
    .sort()
    .reverse();

  const items: TrajectoryIndexItem[] = [];
  for (const filename of files.slice(0, MAX_TRAJECTORY_FILES)) {
    const id = filename.slice(0, -".json".length);
    if (!TRAJECTORY_ID_REGEX.test(id)) continue;
    const filePath = path.join(dir, filename);
    try {
      const [raw, stat] = await Promise.all([
        fs.promises.readFile(filePath, "utf8"),
        fs.promises.stat(filePath),
      ]);
      const parsed = TrajectoryUploadBodySchema.safeParse(JSON.parse(raw));
      if (!parsed.success) continue;
      const metaReceivedAt =
        parsed.data.meta && typeof parsed.data.meta.receivedAt === "number"
          ? parsed.data.meta.receivedAt
          : Math.max(1, Math.floor(stat.mtimeMs));
      items.push(
        summarizeTrajectory(id, metaReceivedAt, Buffer.byteLength(raw, "utf8"), parsed.data),
      );
    } catch {
      // Skip unreadable or partially written files.
    }
  }
  return items.sort((a, b) => b.receivedAt - a.receivedAt || b.id.localeCompare(a.id));
}

async function loadIndexItems(tenantBase: string): Promise<TrajectoryIndexItem[]> {
  const cached = await readIndexItems(tenantBase);
  if (cached !== undefined) return cached;
  return rebuildIndexFromDisk(tenantBase);
}

export async function registerTrajectoryRoutes(
  app: FastifyInstance,
  context: RouteContext,
): Promise<void> {
  const api = app.withTypeProvider<ZodTypeProvider>();
  const { apiMount } = context;

  api.post(
    `${apiMount}/trajectories`,
    {
      bodyLimit: MAX_TRAJECTORY_BODY_BYTES,
      schema: {
        body: TrajectoryUploadBodySchema,
        response: { 200: TrajectoryUploadResponseSchema },
      },
    },
    async (request) => {
      const tenant = context.getTenant(request);
      const receivedAt = Date.now();
      const body = request.body;
      const latestRun = body.runs[body.runs.length - 1];
      const primaryRunId = body.meta?.runId ?? latestRun?.runId ?? "run";
      const isConversationOverwrite =
        body.meta?.uploadMode === "conversation-overwrite" &&
        typeof body.meta.conversationId === "string" &&
        body.meta.conversationId.trim().length > 0;
      const id = isConversationOverwrite
        ? createConversationTrajectoryId(body.meta?.conversationId ?? primaryRunId)
        : createTrajectoryId(receivedAt, primaryRunId);
      const storedDocument = {
        ...body,
        meta: {
          ...body.meta,
          id,
          receivedAt,
        },
      };
      const serialized = `${JSON.stringify(storedDocument, null, 2)}\n`;
      const sizeBytes = Buffer.byteLength(serialized, "utf8");
      const summary = summarizeTrajectory(id, receivedAt, sizeBytes, body);

      const targetPath = trajectoryFilePath(tenant.paths.base, id);
      const indexPath = trajectoryIndexPath(tenant.paths.base);
      const existingIndexStat = await fs.promises.stat(indexPath).catch(() => undefined);
      const estimatedIndexBytes = (existingIndexStat?.size ?? 64) + 1024;
      let overwritten = false;

      await tenant.storagePolicy.withWrites(
        [
          { target: targetPath, nextBytes: sizeBytes },
          { target: indexPath, nextBytes: estimatedIndexBytes },
        ],
        async () => {
          const existingItems = await loadIndexItems(tenant.paths.base);
          const conversationId = body.meta?.conversationId;
          const supersededLegacyItems = isConversationOverwrite
            ? existingItems.filter(
                (item) =>
                  item.id !== id &&
                  conversationId !== undefined &&
                  item.conversationId === conversationId,
              )
            : [];
          overwritten =
            existingItems.some((item) => item.id === id) || supersededLegacyItems.length > 0;
          const remaining = existingItems.filter(
            (item) =>
              item.id !== id &&
              !(
                isConversationOverwrite &&
                conversationId !== undefined &&
                item.conversationId === conversationId
              ),
          );
          const nextItems = [summary, ...remaining];
          const keptItems = nextItems.slice(0, MAX_TRAJECTORY_FILES);
          const evictedItems = [...nextItems.slice(MAX_TRAJECTORY_FILES), ...supersededLegacyItems];
          const serializedIndex = JSON.stringify({ version: 1 as const, items: keptItems });

          await atomicWriteUtf8(targetPath, serialized);
          await atomicWriteUtf8(indexPath, serializedIndex);
          await Promise.all(
            evictedItems.map((item) =>
              fs.promises
                .unlink(trajectoryFilePath(tenant.paths.base, item.id))
                .catch(() => undefined),
            ),
          );
        },
      );

      request.log.info(
        {
          trajectoryId: id,
          uploadMode: isConversationOverwrite ? "conversation-overwrite" : "run",
          overwritten,
          runCount: summary.runCount,
          turnCount: summary.turnCount,
          runId: summary.runId,
          traceId: summary.traceId,
          conversationId: summary.conversationId,
          outcome: summary.outcome,
          taskOutcome: summary.taskOutcome,
          modelCalls: summary.modelCalls,
          toolCalls: summary.toolCalls,
          hasIssues: summary.hasIssues,
          sizeBytes,
          extensionVersion: summary.extensionVersion,
        },
        "client trajectory saved",
      );

      return {
        ok: true as const,
        id,
        receivedAt,
        sizeBytes,
        runId: summary.runId,
        traceId: summary.traceId,
        overwritten,
        runCount: summary.runCount,
      };
    },
  );

  api.get(
    `${apiMount}/trajectories`,
    {
      schema: {
        querystring: TrajectoryListQuerySchema,
        response: { 200: TrajectoryListResponseSchema },
      },
    },
    async (request) => {
      const tenant = context.getTenant(request);
      const all = await loadIndexItems(tenant.paths.base);
      const filtered = all.filter((item) => {
        if (request.query.runId && item.runId !== request.query.runId) return false;
        if (request.query.conversationId && item.conversationId !== request.query.conversationId) {
          return false;
        }
        if (request.query.outcome && item.outcome !== request.query.outcome) return false;
        if (request.query.hasIssues !== undefined) {
          const wantIssues = request.query.hasIssues === "true";
          if (Boolean(item.hasIssues) !== wantIssues) return false;
        }
        return true;
      });
      return {
        ok: true as const,
        total: filtered.length,
        items: filtered.slice(0, request.query.limit),
      };
    },
  );

  api.get(
    `${apiMount}/trajectories/:id`,
    {
      schema: {
        params: TrajectoryIdParamsSchema,
        response: { 200: TrajectoryUploadBodySchema },
      },
    },
    async (request) => {
      const tenant = context.getTenant(request);
      const filePath = trajectoryFilePath(tenant.paths.base, request.params.id);
      let raw: string;
      try {
        raw = await fs.promises.readFile(filePath, "utf8");
      } catch (error) {
        if (isNodeError(error) && error.code === "ENOENT") {
          throw new AppError(404, "TRAJECTORY_NOT_FOUND", "指定的运行轨迹不存在");
        }
        throw error;
      }
      let parsedJson: unknown;
      try {
        parsedJson = JSON.parse(raw);
      } catch {
        throw new AppError(500, "TRAJECTORY_CORRUPTED", "保存的运行轨迹 JSON 已损坏");
      }
      const parsed = TrajectoryUploadBodySchema.safeParse(parsedJson);
      if (!parsed.success) {
        throw new AppError(500, "TRAJECTORY_CORRUPTED", "保存的运行轨迹格式无效");
      }
      return parsed.data;
    },
  );

  api.delete(
    `${apiMount}/trajectories/:id`,
    {
      schema: {
        params: TrajectoryIdParamsSchema,
        response: { 200: TrajectoryDeleteResponseSchema },
      },
    },
    async (request) => {
      const tenant = context.getTenant(request);
      const id = request.params.id;
      const targetPath = trajectoryFilePath(tenant.paths.base, id);
      const indexPath = trajectoryIndexPath(tenant.paths.base);
      let deleted = false;

      const existingIndexStat = await fs.promises.stat(indexPath).catch(() => undefined);
      const estimatedIndexBytes = existingIndexStat?.size ?? 64;

      await tenant.storagePolicy.withWrites(
        [
          { target: targetPath, nextBytes: 0 },
          { target: indexPath, nextBytes: estimatedIndexBytes },
        ],
        async () => {
          const existingItems = await loadIndexItems(tenant.paths.base);
          const nextItems = existingItems.filter((item) => item.id !== id);
          const serializedIndex = JSON.stringify({ version: 1 as const, items: nextItems });
          try {
            await fs.promises.unlink(targetPath);
            deleted = true;
          } catch (error) {
            if (!(isNodeError(error) && error.code === "ENOENT")) throw error;
          }
          if (deleted || nextItems.length !== existingItems.length) {
            await atomicWriteUtf8(indexPath, serializedIndex);
          }
        },
      );

      return { ok: true as const, deleted };
    },
  );
}
