import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { PassThrough, Transform } from "node:stream";
import { promisify } from "node:util";
import zlib from "node:zlib";
import type { FastifyInstance, FastifyReply } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { AppError, isNodeError } from "../../shared/errors.js";
import type { RouteContext } from "../route-context.js";
import {
  buildTrajectoryEventsPageResponse,
  buildTrajectoryOverviewResponse,
  buildTrajectorySectionResponse,
  invalidateParsedTrajectoryCache,
  loadParsedTrajectoryEntry,
  removeBrotliCacheFile,
  trajectoryBrotliCachePath,
  writeBrotliCacheFile,
} from "./trajectory-projection.js";

const gzipAsync = promisify(zlib.gzip);
const brotliCompressAsync = promisify(zlib.brotliCompress);
const MIN_COMPRESS_BYTES = 1024;

function matchesIfNoneMatch(headerValue: string | string[] | undefined, etag: string): boolean {
  if (!headerValue) return false;
  const raw = Array.isArray(headerValue) ? headerValue.join(",") : headerValue;
  const normalizedTarget = etag.replace(/^W\//, "");
  for (const part of raw.split(",")) {
    const candidate = part.trim();
    if (!candidate) continue;
    if (
      candidate === "*" ||
      candidate === etag ||
      candidate.replace(/^W\//, "") === normalizedTarget
    ) {
      return true;
    }
  }
  return false;
}

function isPlausibleJsonObjectBuffer(buf: Buffer): boolean {
  let start = 0;
  let end = buf.length - 1;
  while (
    start <= end &&
    (buf[start] === 0x20 || buf[start] === 0x0a || buf[start] === 0x0d || buf[start] === 0x09)
  ) {
    start += 1;
  }
  while (
    end >= start &&
    (buf[end] === 0x20 || buf[end] === 0x0a || buf[end] === 0x0d || buf[end] === 0x09)
  ) {
    end -= 1;
  }
  return start < end && buf[start] === 0x7b && buf[end] === 0x7d;
}

export const MAX_TRAJECTORY_BODY_BYTES = 128 * 1024 * 1024;
export const MAX_TRAJECTORY_COMPRESSED_BYTES = 32 * 1024 * 1024;

function normalizeContentEncoding(header: string | string[] | undefined): string {
  if (!header) return "";
  const raw = Array.isArray(header) ? header.join(",") : header;
  return raw.trim().toLowerCase();
}

function createByteLimitTransform(maxBytes: number, errorMessage: string): Transform {
  let seen = 0;
  return new Transform({
    transform(chunk, _encoding, callback) {
      seen += Buffer.isBuffer(chunk) ? chunk.length : Buffer.byteLength(chunk);
      if (seen > maxBytes) {
        callback(new AppError(413, "PAYLOAD_TOO_LARGE", errorMessage));
        return;
      }
      callback(null, chunk);
    },
  });
}

function decompressGzipTrajectoryStream(
  payload: NodeJS.ReadableStream,
  maxDecompressedBytes: number,
  maxCompressedBytes = MAX_TRAJECTORY_COMPRESSED_BYTES,
): PassThrough {
  const output = new PassThrough();
  const compressedGuard = createByteLimitTransform(
    maxCompressedBytes,
    "Trajectory 压缩包体积超过上限",
  );
  const gunzip = zlib.createGunzip();
  const decompressedGuard = createByteLimitTransform(
    maxDecompressedBytes,
    "Trajectory 解压后体积超过上限",
  );
  let settled = false;

  const fail = (error: unknown): void => {
    if (settled) return;
    settled = true;
    const normalized =
      error instanceof AppError
        ? error
        : new AppError(400, "INVALID_REQUEST", "无效的 gzip 压缩轨迹负载");
    if ("unpipe" in payload && typeof payload.unpipe === "function") {
      payload.unpipe(compressedGuard);
    }
    compressedGuard.destroy();
    gunzip.destroy();
    decompressedGuard.destroy();
    output.destroy(normalized);
  };

  payload.on("error", fail);
  compressedGuard.on("error", fail);
  gunzip.on("error", fail);
  decompressedGuard.on("error", fail);
  output.on("close", () => {
    settled = true;
    if ("unpipe" in payload && typeof payload.unpipe === "function") {
      payload.unpipe(compressedGuard);
    }
    compressedGuard.destroy();
    gunzip.destroy();
    decompressedGuard.destroy();
  });

  payload.pipe(compressedGuard).pipe(gunzip).pipe(decompressedGuard).pipe(output);
  return output;
}
export const MAX_TRAJECTORY_FILES = 500;
const TRAJECTORIES_DIRNAME = "trajectories";
const TRAJECTORIES_INDEX_FILENAME = ".index.json";
const TRAJECTORIES_ANNOTATIONS_FILENAME = ".annotations.json";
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
    clientId: z.string().trim().min(1).max(200).optional(),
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
    totalInputTokens: z.number().int().nonnegative().optional(),
    totalOutputTokens: z.number().int().nonnegative().optional(),
    totalTokens: z.number().int().nonnegative().optional(),
    totalCacheReadTokens: z.number().int().nonnegative().optional(),
    totalReasoningTokens: z.number().int().nonnegative().optional(),
    peakInputTokens: z.number().int().nonnegative().optional(),
    avgCacheHitRatio: z.number().nullable().optional(),
    warmCacheHitRatio: z.number().nullable().optional(),
    totalDurationMs: z.number().nonnegative().optional(),
    totalModelWorkMs: z.number().nonnegative().optional(),
    toolFailureCount: z.number().int().nonnegative().optional(),
    modelErrorCount: z.number().int().nonnegative().optional(),
    repeatedToolCallCount: z.number().int().nonnegative().optional(),
    autoSteeringCount: z.number().int().nonnegative().optional(),
    compactionCount: z.number().int().nonnegative().optional(),
    distinctSystemPrompts: z.number().int().nonnegative().optional(),
    distinctToolDefinitionSets: z.number().int().nonnegative().optional(),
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
    runs: z.array(TrajectoryReportRunSummarySchema).min(1).max(4096),
    diagnostics: TrajectoryDiagnosticsSchema.optional(),
    meta: TrajectoryUploadMetaSchema.optional(),
  })
  .passthrough();

export type TrajectoryUploadBody = z.infer<typeof TrajectoryUploadBodySchema>;

export const TrajectoryToolStatSchema = z
  .object({
    name: z.string().min(1).max(120),
    calls: z.number().int().nonnegative(),
    failures: z.number().int().nonnegative(),
    totalDurationMs: z.number().nonnegative(),
    timedCalls: z.number().int().nonnegative().optional(),
  })
  .strict();

export type TrajectoryToolStat = z.infer<typeof TrajectoryToolStatSchema>;

export const TrajectoryTriageStatusSchema = z.enum([
  "untriaged",
  "investigating",
  "identified",
  "resolved",
  "ignored",
]);

export type TrajectoryTriageStatus = z.infer<typeof TrajectoryTriageStatusSchema>;

export const TrajectoryAnnotationSchema = z
  .object({
    triageStatus: TrajectoryTriageStatusSchema,
    tags: z.array(z.string().trim().min(1).max(40)).max(12),
    note: z.string().max(2000),
    updatedAt: z.number().int().positive(),
    updatedBy: z.string().max(120).optional(),
  })
  .strict();

export type TrajectoryAnnotation = z.infer<typeof TrajectoryAnnotationSchema>;

const TrajectoryAnnotationUpdateBodySchema = z
  .object({
    triageStatus: TrajectoryTriageStatusSchema.optional(),
    tags: z.array(z.string().trim().min(1).max(40)).max(12).optional(),
    note: z.string().max(2000).optional(),
  })
  .strict();

const TrajectoryAnnotationResponseSchema = z
  .object({
    ok: z.literal(true),
    id: z.string().regex(TRAJECTORY_ID_REGEX),
    annotation: TrajectoryAnnotationSchema,
  })
  .strict();

const TrajectoryAnnotationsFileSchema = z.object({
  version: z.literal(1),
  items: z.record(z.string(), TrajectoryAnnotationSchema),
});

export const TrajectoryIndexItemSchema = z
  .object({
    id: z.string().regex(TRAJECTORY_ID_REGEX),
    receivedAt: z.number().int().positive(),
    uploadMode: z.enum(["run", "conversation-overwrite"]).optional(),
    runId: z.string().max(120),
    runSources: z.array(z.string().max(60)).max(16).optional(),
    traceId: z.string().max(160),
    conversationId: z.string().max(160).optional(),
    title: z.string().max(300).optional(),
    origin: z.string().max(300).optional(),
    model: z.string().max(200).optional(),
    providerKind: z.string().max(80).optional(),
    outcome: z.string().max(120),
    taskOutcome: z.string().max(60),
    recordingComplete: z.boolean(),
    runCount: z.number().int().nonnegative().optional(),
    turnCount: z.number().int().nonnegative().optional(),
    messageCount: z.number().int().nonnegative().optional(),
    modelCalls: z.number().int().nonnegative(),
    toolCalls: z.number().int().nonnegative(),
    totalInputTokens: z.number().int().nonnegative().optional(),
    totalOutputTokens: z.number().int().nonnegative().optional(),
    totalTokens: z.number().int().nonnegative().optional(),
    totalCacheReadTokens: z.number().int().nonnegative().optional(),
    totalReasoningTokens: z.number().int().nonnegative().optional(),
    peakInputTokens: z.number().int().nonnegative().optional(),
    avgCacheHitRatio: z.number().nullable().optional(),
    warmCacheHitRatio: z.number().nullable().optional(),
    totalModelWorkMs: z.number().nonnegative().optional(),
    toolFailures: z.number().int().nonnegative().optional(),
    modelErrors: z.number().int().nonnegative().optional(),
    repeatedToolCalls: z.number().int().nonnegative().optional(),
    autoSteeringCount: z.number().int().nonnegative().optional(),
    compactionCount: z.number().int().nonnegative().optional(),
    distinctSystemPrompts: z.number().int().nonnegative().optional(),
    distinctToolDefinitionSets: z.number().int().nonnegative().optional(),
    toolStats: z.array(TrajectoryToolStatSchema).max(40).optional(),
    hasIssues: z.boolean().optional(),
    signals: z.array(z.string().max(64)).max(32).optional(),
    durationMs: z.number().nullable().optional(),
    clientId: z.string().max(200).optional(),
    clientName: z.string().max(120).optional(),
    extensionVersion: z.string().max(40).optional(),
    sizeBytes: z.number().int().nonnegative(),
    triageStatus: TrajectoryTriageStatusSchema.optional(),
    triageTags: z.array(z.string().max(40)).max(12).optional(),
    triageNote: z.string().max(2000).optional(),
    triageUpdatedAt: z.number().int().positive().optional(),
  })
  .strict();

export type TrajectoryIndexItem = z.infer<typeof TrajectoryIndexItemSchema>;

const TrajectoryIndexFileSchema = z.object({
  version: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4), z.literal(5)]),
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
  limit: z.coerce.number().int().min(1).max(500).default(50),
  runId: z.string().trim().min(1).max(120).optional(),
  conversationId: z.string().trim().min(1).max(160).optional(),
  outcome: z.string().trim().min(1).max(120).optional(),
  hasIssues: z.enum(["true", "false"]).optional(),
  model: z.string().trim().min(1).max(200).optional(),
  origin: z.string().trim().min(1).max(300).optional(),
  extensionVersion: z.string().trim().min(1).max(40).optional(),
  clientId: z.string().trim().min(1).max(200).optional(),
  client: z.string().trim().min(1).max(200).optional(),
  signal: z.string().trim().min(1).max(64).optional(),
  triageStatus: TrajectoryTriageStatusSchema.optional(),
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

const TrajectoryGetQuerySchema = z
  .object({
    download: z
      .union([z.literal("1"), z.literal("true"), z.literal("0"), z.literal("false")])
      .optional(),
  })
  .strict();

const TrajectoryEventsQuerySchema = z
  .object({
    filter: z.enum(["all", "conv", "runs", "errors"]).default("all"),
    offset: z.coerce.number().int().min(0).default(0),
    limit: z.coerce.number().int().min(1).max(100).default(40),
    tail: z
      .union([z.literal("1"), z.literal("true"), z.literal("0"), z.literal("false")])
      .optional(),
  })
  .strict();

const TrajectorySectionParamsSchema = z
  .object({
    id: z.string().regex(TRAJECTORY_ID_REGEX),
    section: z.enum(["defs", "payload", "diagnostics"]),
  })
  .strict();

const TrajectoryDeleteResponseSchema = z
  .object({
    ok: z.literal(true),
    deleted: z.boolean(),
  })
  .strict();

async function sendCompressedJsonReply(
  acceptEncodingHeader: string | string[] | undefined,
  rawReply: FastifyReply,
  payload: unknown,
): Promise<FastifyReply> {
  const rawBuf = Buffer.from(JSON.stringify(payload), "utf8");
  rawReply.type("application/json; charset=utf-8");
  const acceptEncoding = String(acceptEncodingHeader ?? "").toLowerCase();
  if (rawBuf.byteLength >= MIN_COMPRESS_BYTES) {
    if (/\bbr\b/.test(acceptEncoding)) {
      const compressed = await brotliCompressAsync(rawBuf, {
        params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 4 },
      });
      rawReply.header("content-encoding", "br");
      return rawReply.send(compressed);
    }
    if (/\bgzip\b/.test(acceptEncoding)) {
      const compressed = await gzipAsync(rawBuf, { level: 5 });
      rawReply.header("content-encoding", "gzip");
      return rawReply.send(compressed);
    }
  }
  return rawReply.send(rawBuf);
}

function trajectoriesDir(tenantBase: string): string {
  return path.join(tenantBase, TRAJECTORIES_DIRNAME);
}

function trajectoryIndexPath(tenantBase: string): string {
  return path.join(trajectoriesDir(tenantBase), TRAJECTORIES_INDEX_FILENAME);
}

function trajectoryAnnotationsPath(tenantBase: string): string {
  return path.join(trajectoriesDir(tenantBase), TRAJECTORIES_ANNOTATIONS_FILENAME);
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

function parseJsonObjectString(raw: unknown): Record<string, unknown> | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed.startsWith("{") || !trimmed.endsWith("}")) return null;
  try {
    const parsed = JSON.parse(trimmed);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function hasJsonOkFalse(raw: unknown): boolean {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    return (raw as Record<string, unknown>).ok === false;
  }
  if (typeof raw !== "string") return false;
  const trimmed = raw.trim();
  if (!trimmed.startsWith("{")) return false;
  const parsed = parseJsonObjectString(trimmed);
  if (parsed) return parsed.ok === false;
  return /^\{\s*"ok"\s*:\s*false(?:\s*[,}])/u.test(trimmed);
}

interface ReconciledServerToolEntry {
  runId: string;
  internalId: string;
  externalId: string;
  name: string;
  isFailure: boolean;
  durationMs: number | null;
  hasMessage: boolean;
}

function validToolDurationMs(raw: unknown): number | null {
  return typeof raw === "number" && Number.isFinite(raw) && raw >= 0 ? Math.round(raw) : null;
}

function extractToolStats(body: TrajectoryUploadBody): {
  toolStats: TrajectoryToolStat[];
  computedToolCalls: number;
  computedToolFailures: number;
  hasToolEvidence: boolean;
} {
  const entries: ReconciledServerToolEntry[] = [];
  const byScopedInternal = new Map<string, ReconciledServerToolEntry>();
  const byScopedExternal = new Map<string, Set<ReconciledServerToolEntry>>();
  const byUnscopedInternal = new Map<string, Set<ReconciledServerToolEntry>>();
  const byUnscopedExternal = new Map<string, Set<ReconciledServerToolEntry>>();
  const callNameById = new Map<string, string>();

  const addToSetMap = (
    map: Map<string, Set<ReconciledServerToolEntry>>,
    key: string,
    entry: ReconciledServerToolEntry,
  ): void => {
    let set = map.get(key);
    if (!set) {
      set = new Set();
      map.set(key, set);
    }
    set.add(entry);
  };

  const indexEntryIds = (
    entry: ReconciledServerToolEntry,
    internalId: string,
    externalId: string,
  ): void => {
    if (internalId) {
      if (entry.runId) {
        byScopedInternal.set(`${entry.runId}\0${internalId}`, entry);
      }
      addToSetMap(byUnscopedInternal, internalId, entry);
    }
    if (externalId) {
      if (entry.runId) {
        addToSetMap(byScopedExternal, `${entry.runId}\0${externalId}`, entry);
      }
      addToSetMap(byUnscopedExternal, externalId, entry);
    }
  };

  const isCompatibleEntry = (
    entry: ReconciledServerToolEntry,
    runId: string,
    internalId: string,
  ): boolean => {
    if (runId && entry.runId && entry.runId !== runId) return false;
    if (internalId && entry.internalId && entry.internalId !== internalId) return false;
    return true;
  };

  const pickUniqueCompatible = (
    candidates: Set<ReconciledServerToolEntry> | undefined,
    runId: string,
    internalId: string,
    requireEmptyInternal = false,
  ): ReconciledServerToolEntry | undefined => {
    if (!candidates || candidates.size === 0) return undefined;
    const matched: ReconciledServerToolEntry[] = [];
    for (const entry of candidates) {
      if (!isCompatibleEntry(entry, runId, internalId)) continue;
      if (requireEmptyInternal && entry.internalId) continue;
      matched.push(entry);
    }
    return matched.length === 1 ? matched[0] : undefined;
  };

  const findEntry = (opts: {
    runId: string;
    internalId: string;
    externalId: string;
  }): ReconciledServerToolEntry | undefined => {
    const { runId, internalId, externalId } = opts;

    if (runId) {
      if (internalId) {
        const hit = byScopedInternal.get(`${runId}\0${internalId}`);
        if (hit) return hit;
        if (externalId) {
          return pickUniqueCompatible(
            byScopedExternal.get(`${runId}\0${externalId}`),
            runId,
            internalId,
            true,
          );
        }
        return undefined;
      }
      if (externalId) {
        const extHit = pickUniqueCompatible(
          byScopedExternal.get(`${runId}\0${externalId}`),
          runId,
          "",
        );
        if (extHit) return extHit;
        const intFallback = byScopedInternal.get(`${runId}\0${externalId}`);
        if (intFallback && isCompatibleEntry(intFallback, runId, "")) return intFallback;
      }
      return undefined;
    }

    if (internalId) {
      const intHits = byUnscopedInternal.get(internalId);
      if (intHits && intHits.size > 0) {
        const uniqueInt = pickUniqueCompatible(intHits, "", internalId);
        if (uniqueInt) return uniqueInt;
        if (externalId) {
          const extHits = byUnscopedExternal.get(externalId);
          if (extHits) {
            const narrowed = [...intHits].filter(
              (entry) => extHits.has(entry) && isCompatibleEntry(entry, "", internalId),
            );
            if (narrowed.length === 1) return narrowed[0];
          }
        }
        return undefined;
      }
      if (externalId) {
        return pickUniqueCompatible(byUnscopedExternal.get(externalId), "", internalId, true);
      }
      return undefined;
    }

    if (externalId) {
      const extHits = byUnscopedExternal.get(externalId);
      const uniqueExt = pickUniqueCompatible(extHits, "", "");
      if (uniqueExt) return uniqueExt;
      if (!extHits || extHits.size === 0) {
        return pickUniqueCompatible(byUnscopedInternal.get(externalId), "", "");
      }
    }
    return undefined;
  };

  const mergeEvidence = (opts: {
    runId?: unknown;
    internalId?: unknown;
    externalId?: unknown;
    name?: string;
    isFailure: boolean;
    durationMs?: unknown;
    fromMessage?: boolean;
  }): ReconciledServerToolEntry => {
    const cleanRun = typeof opts.runId === "string" ? opts.runId.trim() : "";
    const cleanInternal = typeof opts.internalId === "string" ? opts.internalId.trim() : "";
    const cleanExternal = typeof opts.externalId === "string" ? opts.externalId.trim() : "";
    const cleanName = (opts.name || "").trim().slice(0, 120);
    const dur = validToolDurationMs(opts.durationMs);
    const fromMessage = Boolean(opts.fromMessage);

    let entry = findEntry({
      runId: cleanRun,
      internalId: cleanInternal,
      externalId: cleanExternal,
    });
    if (!entry) {
      entry = {
        runId: cleanRun,
        internalId: cleanInternal,
        externalId: cleanExternal,
        name: cleanName,
        isFailure: opts.isFailure,
        durationMs: dur,
        hasMessage: fromMessage,
      };
      entries.push(entry);
    } else {
      if (!entry.runId && cleanRun) entry.runId = cleanRun;
      if (!entry.internalId && cleanInternal) entry.internalId = cleanInternal;
      if (!entry.externalId && cleanExternal) entry.externalId = cleanExternal;
      if (!entry.name && cleanName) entry.name = cleanName;
      if (opts.isFailure) entry.isFailure = true;
      if (entry.durationMs === null && dur !== null) entry.durationMs = dur;
      if (fromMessage) entry.hasMessage = true;
    }
    indexEntryIds(entry, entry.internalId, entry.externalId);
    indexEntryIds(entry, cleanInternal, cleanExternal);
    return entry;
  };

  const rawRecord = body as Record<string, unknown>;
  const rawMessages = Array.isArray(rawRecord.messages)
    ? rawRecord.messages
    : Array.isArray((rawRecord.conversation as Record<string, unknown> | undefined)?.messages)
      ? ((rawRecord.conversation as Record<string, unknown>).messages as unknown[])
      : [];

  // Index assistant toolCalls names so tool messages missing toolResult.name resolve cleanly.
  for (const rawMsg of rawMessages) {
    if (!rawMsg || typeof rawMsg !== "object" || Array.isArray(rawMsg)) continue;
    const msg = rawMsg as Record<string, unknown>;
    if (Array.isArray(msg.toolCalls)) {
      for (const tc of msg.toolCalls) {
        if (!tc || typeof tc !== "object" || Array.isArray(tc)) continue;
        const rec = tc as Record<string, unknown>;
        const id =
          typeof rec.id === "string" ? rec.id : typeof rec.callId === "string" ? rec.callId : "";
        const fn =
          rec.function && typeof rec.function === "object" && !Array.isArray(rec.function)
            ? (rec.function as Record<string, unknown>)
            : null;
        const name =
          typeof rec.name === "string"
            ? rec.name.trim()
            : typeof fn?.name === "string"
              ? fn.name.trim()
              : "";
        if (id && name && !callNameById.has(id)) callNameById.set(id, name);
      }
    }
  }

  for (const run of body.runs) {
    for (const rawTool of run.tools ?? []) {
      if (!rawTool || typeof rawTool !== "object" || Array.isArray(rawTool)) continue;
      const rec = rawTool as Record<string, unknown>;
      const callId =
        typeof rec.callId === "string" ? rec.callId : typeof rec.id === "string" ? rec.id : "";
      const externalId =
        typeof rec.idempotencyKey === "string"
          ? rec.idempotencyKey
          : typeof rec.toolCallId === "string"
            ? rec.toolCallId
            : "";
      const rawName =
        typeof rec.name === "string"
          ? rec.name.trim()
          : typeof rec.toolName === "string"
            ? rec.toolName.trim()
            : "";
      if (callId && rawName) callNameById.set(callId, rawName);
      if (externalId && rawName) callNameById.set(externalId, rawName);
      if (!rawName && !callId && !externalId) continue;
      const status = typeof rec.status === "string" ? rec.status.toLowerCase() : "";
      const isFailure =
        rec.ok === false ||
        status === "failed" ||
        status === "error" ||
        status === "uncertain" ||
        hasJsonOkFalse(rec.result) ||
        hasJsonOkFalse(rec.observation) ||
        Boolean(rec.error) ||
        (Array.isArray(rec.errors) && rec.errors.length > 0);
      mergeEvidence({
        runId: run.runId,
        internalId: callId,
        externalId,
        name: rawName || callNameById.get(callId) || callNameById.get(externalId) || "tool",
        isFailure,
        durationMs: rec.durationMs,
      });
    }
  }

  const rawToolCallRecords = Array.isArray(rawRecord.toolCallRecords)
    ? rawRecord.toolCallRecords
    : [];
  for (const rawTc of rawToolCallRecords) {
    if (!rawTc || typeof rawTc !== "object" || Array.isArray(rawTc)) continue;
    const rec = rawTc as Record<string, unknown>;
    const callId =
      typeof rec.id === "string" ? rec.id : typeof rec.callId === "string" ? rec.callId : "";
    const externalId = typeof rec.idempotencyKey === "string" ? rec.idempotencyKey : "";
    const name = typeof rec.name === "string" ? rec.name.trim() : "";
    if (callId && name && !callNameById.has(callId)) callNameById.set(callId, name);
    if (externalId && name && !callNameById.has(externalId)) callNameById.set(externalId, name);
    const status = typeof rec.status === "string" ? rec.status.toLowerCase() : "";
    const isFailure =
      status === "failed" ||
      status === "error" ||
      status === "uncertain" ||
      hasJsonOkFalse(rec.observation) ||
      Boolean(rec.error);
    mergeEvidence({
      runId: rec.runId,
      internalId: callId,
      externalId,
      name: name || callNameById.get(callId) || callNameById.get(externalId) || "tool",
      isFailure,
      durationMs: rec.durationMs,
    });
  }

  interface PendingLegacyMessage {
    runId: string;
    externalId: string;
    name: string;
    isFailure: boolean;
    durationMs: number | null;
  }
  const pendingLegacyMessages: PendingLegacyMessage[] = [];

  for (const rawMsg of rawMessages) {
    if (!rawMsg || typeof rawMsg !== "object" || Array.isArray(rawMsg)) continue;
    const msg = rawMsg as Record<string, unknown>;
    if (msg.role !== "tool") continue;
    const toolResult =
      msg.toolResult && typeof msg.toolResult === "object" && !Array.isArray(msg.toolResult)
        ? (msg.toolResult as Record<string, unknown>)
        : null;
    const toolCallIds = Array.isArray(msg.toolCallIds)
      ? msg.toolCallIds.filter((id): id is string => typeof id === "string" && id.trim().length > 0)
      : [];
    const internalId = toolCallIds[0]?.trim() ?? "";
    const externalId = (
      typeof toolResult?.toolCallId === "string"
        ? toolResult.toolCallId
        : typeof toolResult?.callId === "string"
          ? toolResult.callId
          : typeof msg.toolCallId === "string"
            ? msg.toolCallId
            : ""
    ).trim();
    const runId = typeof msg.runId === "string" ? msg.runId.trim() : "";
    const toolName = (
      (typeof toolResult?.name === "string" && toolResult.name.trim()) ||
      (typeof toolResult?.toolName === "string" && toolResult.toolName.trim()) ||
      (typeof msg.name === "string" && msg.name.trim()) ||
      callNameById.get(internalId) ||
      callNameById.get(externalId) ||
      "tool"
    ).slice(0, 120);
    const toolResultStatus = String(toolResult?.status ?? "").toLowerCase();
    const outerStatus = String(msg.status ?? "").toLowerCase();
    const isFailure =
      toolResult?.isError === true ||
      toolResultStatus === "failed" ||
      toolResultStatus === "error" ||
      toolResultStatus === "uncertain" ||
      Boolean(msg.traceError) ||
      outerStatus === "failed" ||
      outerStatus === "error" ||
      outerStatus === "aborted" ||
      outerStatus === "uncertain" ||
      hasJsonOkFalse(toolResult?.result) ||
      hasJsonOkFalse(msg.content);
    const dur = validToolDurationMs(toolResult?.durationMs);
    const matched = findEntry({ runId, internalId, externalId });
    if (matched || internalId) {
      mergeEvidence({
        runId,
        internalId,
        externalId,
        name: toolName,
        isFailure,
        durationMs: dur,
        fromMessage: true,
      });
    } else {
      pendingLegacyMessages.push({
        runId,
        externalId,
        name: toolName,
        isFailure,
        durationMs: dur,
      });
    }
  }

  // Reconcile unlinked legacy messages (no internal toolCallIds, provider ID unmapped to run.tools)
  // by source cardinality per (runScope, name, isFailure) without fabricating ID links.
  if (pendingLegacyMessages.length > 0) {
    const legacyBuckets = new Map<string, PendingLegacyMessage[]>();
    for (const msg of pendingLegacyMessages) {
      const key = `${msg.runId}\0${msg.name}\0${msg.isFailure ? "1" : "0"}`;
      const list = legacyBuckets.get(key) ?? [];
      list.push(msg);
      legacyBuckets.set(key, list);
    }
    for (const bucket of legacyBuckets.values()) {
      const sample = bucket[0]!;
      const candidates = entries.filter(
        (entry) =>
          !entry.hasMessage &&
          !entry.externalId &&
          entry.name === sample.name &&
          entry.isFailure === sample.isFailure &&
          (!sample.runId || entry.runId === sample.runId),
      );
      const pairedCount = Math.min(candidates.length, bucket.length);
      for (let i = 0; i < pairedCount; i += 1) {
        candidates[i]!.hasMessage = true;
      }
      if (candidates.length === 1 && bucket.length === 1) {
        if (candidates[0]!.durationMs === null && bucket[0]!.durationMs !== null) {
          candidates[0]!.durationMs = bucket[0]!.durationMs;
        }
      }
      for (let i = pairedCount; i < bucket.length; i += 1) {
        const excess = bucket[i]!;
        const entry: ReconciledServerToolEntry = {
          runId: excess.runId,
          internalId: "",
          externalId: excess.externalId,
          name: excess.name,
          isFailure: excess.isFailure,
          durationMs: excess.durationMs,
          hasMessage: true,
        };
        entries.push(entry);
        indexEntryIds(entry, "", excess.externalId);
      }
    }
  }

  const byTool = new Map<string, TrajectoryToolStat>();
  let computedToolCalls = 0;
  let computedToolFailures = 0;
  for (const entry of entries) {
    computedToolCalls += 1;
    if (entry.isFailure) computedToolFailures += 1;
    const cleanName = (entry.name || "tool").trim().slice(0, 120);
    if (!cleanName) continue;
    const existing = byTool.get(cleanName) ?? {
      name: cleanName,
      calls: 0,
      failures: 0,
      totalDurationMs: 0,
      timedCalls: 0,
    };
    existing.calls += 1;
    if (entry.isFailure) existing.failures += 1;
    if (entry.durationMs !== null) {
      existing.totalDurationMs += entry.durationMs;
      existing.timedCalls = (existing.timedCalls ?? 0) + 1;
    }
    byTool.set(cleanName, existing);
  }

  const toolStats = [...byTool.values()]
    .sort((a, b) => b.failures - a.failures || b.calls - a.calls || a.name.localeCompare(b.name))
    .slice(0, 40);
  return {
    toolStats,
    computedToolCalls,
    computedToolFailures,
    hasToolEvidence: entries.length > 0,
  };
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
  const { toolStats, computedToolCalls, computedToolFailures, hasToolEvidence } =
    extractToolStats(body);
  const baseToolCalls =
    body.diagnostics?.toolCalls ??
    body.runs.reduce((sum, run) => sum + (run.metrics?.toolCalls ?? run.tools?.length ?? 0), 0);
  const toolCalls = hasToolEvidence ? computedToolCalls : baseToolCalls;
  const totalDuration = body.runs.reduce(
    (sum, run) => sum + (run.metrics?.durationMs ?? run.durationMs ?? 0),
    0,
  );
  const durationMs =
    body.diagnostics?.totalDurationMs ??
    (body.runs.length > 1
      ? totalDuration
      : (latestRun?.metrics?.durationMs ?? latestRun?.durationMs ?? null));
  const totalModelWorkMs =
    body.diagnostics?.totalModelWorkMs ??
    body.runs.reduce((sum, run) => sum + (run.metrics?.modelWorkMs ?? 0), 0);
  const outcome = latestRun?.outcome || latestRun?.taskOutcome || body.taskOutcome || "unknown";
  const recordingComplete = body.runs.every((run) => run.recordingComplete !== false);
  const totalInputTokens =
    body.diagnostics?.totalInputTokens ??
    body.runs.reduce((sum, run) => sum + (run.metrics?.inputTokens ?? 0), 0);
  const totalOutputTokens =
    body.diagnostics?.totalOutputTokens ??
    body.runs.reduce((sum, run) => sum + (run.metrics?.outputTokens ?? 0), 0);
  const totalTokens =
    body.diagnostics?.totalTokens ??
    body.runs.reduce((sum, run) => sum + (run.metrics?.totalTokens ?? 0), 0);
  const model = body.meta?.provider?.model;
  const providerKind = body.meta?.provider?.kind;
  const toolFailures = hasToolEvidence
    ? computedToolFailures
    : (body.diagnostics?.toolFailureCount ?? 0);
  const rawSignals = Array.isArray(body.diagnostics?.signals) ? [...body.diagnostics.signals] : [];
  if (toolFailures > 0 && !rawSignals.includes("tool_failures")) {
    rawSignals.push("tool_failures");
  }
  const hasIssues =
    toolFailures > 0
      ? true
      : body.diagnostics?.hasIssues !== undefined
        ? body.diagnostics.hasIssues
        : undefined;
  const defs = (body as Record<string, unknown>).contextDefinitions as
    | { systemPrompts?: Record<string, unknown>; toolDefinitions?: Record<string, unknown> }
    | undefined;
  const distinctSystemPrompts =
    body.diagnostics?.distinctSystemPrompts ??
    (defs?.systemPrompts ? Object.keys(defs.systemPrompts).length : undefined);
  const distinctToolDefinitionSets =
    body.diagnostics?.distinctToolDefinitionSets ??
    (defs?.toolDefinitions ? Object.keys(defs.toolDefinitions).length : undefined);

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
    ...(providerKind ? { providerKind } : {}),
    outcome,
    taskOutcome: body.taskOutcome,
    recordingComplete,
    runCount: body.diagnostics?.runCount ?? body.runs.length,
    runSources: [...new Set(body.runs.flatMap((run) => (run.source ? [run.source] : [])))].slice(
      0,
      16,
    ),
    ...(body.diagnostics?.turnCount !== undefined ? { turnCount: body.diagnostics.turnCount } : {}),
    ...(body.diagnostics?.messageCount !== undefined
      ? { messageCount: body.diagnostics.messageCount }
      : {}),
    modelCalls,
    toolCalls,
    ...(totalInputTokens > 0 ? { totalInputTokens: Math.round(totalInputTokens) } : {}),
    ...(totalOutputTokens > 0 ? { totalOutputTokens: Math.round(totalOutputTokens) } : {}),
    ...(totalTokens > 0 ? { totalTokens: Math.round(totalTokens) } : {}),
    ...(body.diagnostics?.totalCacheReadTokens !== undefined
      ? { totalCacheReadTokens: body.diagnostics.totalCacheReadTokens }
      : {}),
    ...(body.diagnostics?.totalReasoningTokens !== undefined
      ? { totalReasoningTokens: body.diagnostics.totalReasoningTokens }
      : {}),
    ...(body.diagnostics?.peakInputTokens !== undefined
      ? { peakInputTokens: body.diagnostics.peakInputTokens }
      : {}),
    ...(body.diagnostics?.avgCacheHitRatio !== undefined
      ? { avgCacheHitRatio: body.diagnostics.avgCacheHitRatio }
      : {}),
    ...(body.diagnostics?.warmCacheHitRatio !== undefined
      ? { warmCacheHitRatio: body.diagnostics.warmCacheHitRatio }
      : {}),
    ...(totalModelWorkMs > 0 ? { totalModelWorkMs: Math.round(totalModelWorkMs) } : {}),
    ...(toolFailures > 0 || body.diagnostics?.toolFailureCount !== undefined
      ? { toolFailures }
      : {}),
    ...(body.diagnostics?.modelErrorCount !== undefined
      ? { modelErrors: body.diagnostics.modelErrorCount }
      : {}),
    ...(body.diagnostics?.repeatedToolCallCount !== undefined
      ? { repeatedToolCalls: body.diagnostics.repeatedToolCallCount }
      : {}),
    ...(body.diagnostics?.autoSteeringCount !== undefined
      ? { autoSteeringCount: body.diagnostics.autoSteeringCount }
      : {}),
    ...(body.diagnostics?.compactionCount !== undefined
      ? { compactionCount: body.diagnostics.compactionCount }
      : {}),
    ...(distinctSystemPrompts !== undefined ? { distinctSystemPrompts } : {}),
    ...(distinctToolDefinitionSets !== undefined ? { distinctToolDefinitionSets } : {}),
    ...(toolStats.length > 0 ? { toolStats } : {}),
    ...(hasIssues !== undefined ? { hasIssues } : {}),
    ...(rawSignals.length ? { signals: rawSignals } : {}),
    durationMs,
    ...(body.meta?.clientId ? { clientId: body.meta.clientId } : {}),
    ...(body.meta?.clientName ? { clientName: body.meta.clientName } : {}),
    ...(extensionVersion ? { extensionVersion } : {}),
    sizeBytes,
  };
}

async function readIndexFile(
  tenantBase: string,
): Promise<{ version: 1 | 2 | 3 | 4 | 5; items: TrajectoryIndexItem[] } | undefined> {
  try {
    const raw = await fs.promises.readFile(trajectoryIndexPath(tenantBase), "utf8");
    const parsed = TrajectoryIndexFileSchema.safeParse(JSON.parse(raw));
    if (!parsed.success) return undefined;
    return parsed.data;
  } catch (error) {
    if (isNodeError(error) && error.code === "ENOENT") return undefined;
    return undefined;
  }
}

async function readAnnotationsMap(
  tenantBase: string,
): Promise<Record<string, TrajectoryAnnotation>> {
  try {
    const raw = await fs.promises.readFile(trajectoryAnnotationsPath(tenantBase), "utf8");
    const parsed = TrajectoryAnnotationsFileSchema.safeParse(JSON.parse(raw));
    if (!parsed.success) return {};
    return parsed.data.items;
  } catch {
    return {};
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
    .filter((name) => name.endsWith(".json") && !name.startsWith("."))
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
  const cached = await readIndexFile(tenantBase);
  if (cached && cached.version === 5) return cached.items;
  const rebuilt = await rebuildIndexFromDisk(tenantBase);
  if (
    (cached?.version === 1 ||
      cached?.version === 2 ||
      cached?.version === 3 ||
      cached?.version === 4) &&
    rebuilt.length > 0
  ) {
    // Upgrade legacy v1/v2/v3/v4 index on disk once so reconciled tool stats & timedCalls are ready immediately
    await atomicWriteUtf8(
      trajectoryIndexPath(tenantBase),
      JSON.stringify({ version: 5 as const, items: rebuilt }),
    ).catch(() => undefined);
  }
  return rebuilt;
}

function hydrateTrajectoryItem(
  item: TrajectoryIndexItem,
  ann: TrajectoryAnnotation | undefined,
): TrajectoryIndexItem {
  if (!ann) return item;
  return {
    ...item,
    triageStatus: ann.triageStatus,
    ...(ann.tags.length > 0 ? { triageTags: ann.tags } : {}),
    ...(ann.note ? { triageNote: ann.note } : {}),
    triageUpdatedAt: ann.updatedAt,
  };
}

export async function loadHydratedTrajectoryItems(
  tenantBase: string,
): Promise<TrajectoryIndexItem[]> {
  const [items, annotations] = await Promise.all([
    loadIndexItems(tenantBase),
    readAnnotationsMap(tenantBase),
  ]);
  return items.map((item) => hydrateTrajectoryItem(item, annotations[item.id]));
}

function percentile(sortedAsc: readonly number[], p: number): number | null {
  if (sortedAsc.length === 0) return null;
  const idx = Math.min(
    sortedAsc.length - 1,
    Math.max(0, Math.ceil((p / 100) * sortedAsc.length) - 1),
  );
  return sortedAsc[idx] ?? null;
}

export function parsePlatformFromUserAgent(ua: string | undefined): string | undefined {
  if (!ua) return undefined;
  const s = ua.toLowerCase();
  if (s.includes("mac os x") || s.includes("macintosh")) return "macOS";
  if (s.includes("windows")) return "Windows";
  if (s.includes("cros")) return "ChromeOS";
  if (s.includes("linux")) return "Linux";
  return undefined;
}

export function trajectoryClientKey(
  item: Pick<TrajectoryIndexItem, "clientId" | "clientName">,
): string {
  if (item.clientId) return item.clientId;
  if (item.clientName) return `name:${item.clientName}`;
  return "";
}

export function trajectoryMatchesClientFilter(
  item: Pick<TrajectoryIndexItem, "clientId" | "clientName">,
  filter: string,
): boolean {
  const f = filter.trim();
  if (!f) return true;
  if (f.startsWith("name:")) {
    const expectedName = f.slice(5);
    return item.clientName === expectedName;
  }
  return item.clientId === f || item.clientName === f;
}

export function computeTrajectoryAnalytics(
  allItems: readonly TrajectoryIndexItem[],
  filters: {
    days?: number;
    model?: string;
    origin?: string;
    extensionVersion?: string;
    client?: string;
    outcome?: string;
    hasIssues?: boolean;
  } = {},
) {
  const now = Date.now();
  const cutoffMs = filters.days && filters.days > 0 ? now - filters.days * 86_400_000 : 0;

  const modelsSet = new Set<string>();
  const originsSet = new Set<string>();
  const versionsSet = new Set<string>();
  const clientsSet = new Set<string>();
  const signalsSet = new Set<string>();

  for (const item of allItems) {
    if (item.model) modelsSet.add(item.model);
    if (item.origin) originsSet.add(item.origin);
    if (item.extensionVersion) versionsSet.add(item.extensionVersion);
    if (item.clientName) clientsSet.add(item.clientName);
    for (const s of item.signals ?? []) signalsSet.add(s);
  }

  const filtered = allItems.filter((item) => {
    if (cutoffMs > 0 && item.receivedAt < cutoffMs) return false;
    if (filters.model && item.model !== filters.model) return false;
    if (filters.origin && item.origin !== filters.origin) return false;
    if (filters.extensionVersion && item.extensionVersion !== filters.extensionVersion)
      return false;
    if (filters.client && !trajectoryMatchesClientFilter(item, filters.client)) return false;
    if (filters.outcome && item.outcome !== filters.outcome) return false;
    if (filters.hasIssues !== undefined) {
      const hasIss =
        item.hasIssues === true || item.outcome === "failed" || item.outcome === "aborted";
      if (hasIss !== filters.hasIssues) return false;
    }
    return true;
  });

  let completedCount = 0;
  let failedCount = 0;
  let abortedCount = 0;
  let issueCount = 0;
  let untriagedIssues = 0;
  let triageEligibleCount = 0;
  let totalTokens = 0;
  let totalInputTokens = 0;
  let totalOutputTokens = 0;
  let totalCacheReadTokens = 0;
  let totalReasoningTokens = 0;
  let totalToolCalls = 0;
  let totalToolFailures = 0;
  let totalRepeatedToolCalls = 0;
  let totalCompactions = 0;
  let totalModelWorkMs = 0;
  let modelWorkCount = 0;
  let cacheRatioSum = 0;
  let cacheRatioCount = 0;
  let warmCacheRatioSum = 0;
  let warmCacheRatioCount = 0;
  const durations: number[] = [];

  const trendMap = new Map<
    string,
    {
      date: string;
      total: number;
      completed: number;
      failed: number;
      aborted: number;
      issues: number;
      totalTokens: number;
      durationSum: number;
      durationCount: number;
    }
  >();
  const signalCounts = new Map<string, number>();
  const toolMap = new Map<
    string,
    { name: string; calls: number; failures: number; totalDurationMs: number; timedCalls: number }
  >();
  const modelMap = new Map<
    string,
    {
      model: string;
      count: number;
      completedCount: number;
      issueCount: number;
      durationSum: number;
      durationCount: number;
      tokenSum: number;
      cacheSum: number;
      cacheCount: number;
      stepsSum: number;
    }
  >();
  const versionMap = new Map<
    string,
    {
      version: string;
      count: number;
      completedCount: number;
      issueCount: number;
      durationSum: number;
      durationCount: number;
      tokenSum: number;
      toolFailures: number;
    }
  >();
  const originMap = new Map<
    string,
    {
      origin: string;
      count: number;
      issueCount: number;
      failedCount: number;
      durationSum: number;
      durationCount: number;
      totalTokens: number;
    }
  >();
  const clientMap = new Map<
    string,
    {
      clientKey: string;
      clientId: string | null;
      clientName: string;
      count: number;
      completedCount: number;
      issueCount: number;
      durationSum: number;
      durationCount: number;
      tokenSum: number;
      cacheSum: number;
      cacheCount: number;
      warmCacheSum: number;
      warmCacheCount: number;
      extensionVersion: string;
      latestReceivedAt: number;
    }
  >();
  const triageBreakdown: Record<TrajectoryTriageStatus, number> = {
    untriaged: 0,
    investigating: 0,
    identified: 0,
    resolved: 0,
    ignored: 0,
  };

  for (const item of filtered) {
    const out = item.outcome.toLowerCase();
    const isIssue = item.hasIssues === true || out === "failed" || out === "aborted";
    if (out === "completed") completedCount += 1;
    else if (out === "failed") failedCount += 1;
    else if (out === "aborted" || out === "cancelled") abortedCount += 1;
    if (isIssue) issueCount += 1;

    const triage = item.triageStatus ?? "untriaged";
    if (isIssue || triage !== "untriaged") {
      triageEligibleCount += 1;
      triageBreakdown[triage] += 1;
    }
    if (isIssue && triage === "untriaged") untriagedIssues += 1;

    const tok = item.totalTokens ?? 0;
    totalTokens += tok;
    totalInputTokens += item.totalInputTokens ?? 0;
    totalOutputTokens += item.totalOutputTokens ?? 0;
    totalCacheReadTokens += item.totalCacheReadTokens ?? 0;
    totalReasoningTokens += item.totalReasoningTokens ?? 0;
    totalToolCalls += item.toolCalls ?? 0;
    totalToolFailures += item.toolFailures ?? 0;
    totalRepeatedToolCalls += item.repeatedToolCalls ?? 0;
    totalCompactions += item.compactionCount ?? 0;

    if (typeof item.totalModelWorkMs === "number" && item.totalModelWorkMs > 0) {
      totalModelWorkMs += item.totalModelWorkMs;
      modelWorkCount += 1;
    }
    if (typeof item.avgCacheHitRatio === "number" && Number.isFinite(item.avgCacheHitRatio)) {
      cacheRatioSum += item.avgCacheHitRatio;
      cacheRatioCount += 1;
    }
    if (typeof item.warmCacheHitRatio === "number" && Number.isFinite(item.warmCacheHitRatio)) {
      warmCacheRatioSum += item.warmCacheHitRatio;
      warmCacheRatioCount += 1;
    }
    const dur =
      typeof item.durationMs === "number" &&
      Number.isFinite(item.durationMs) &&
      item.durationMs >= 0
        ? item.durationMs
        : null;
    if (dur !== null) durations.push(dur);

    // Daily trend bucket (UTC YYYY-MM-DD)
    const dayKey = new Date(item.receivedAt).toISOString().slice(0, 10);
    const dayBucket = trendMap.get(dayKey) ?? {
      date: dayKey,
      total: 0,
      completed: 0,
      failed: 0,
      aborted: 0,
      issues: 0,
      totalTokens: 0,
      durationSum: 0,
      durationCount: 0,
    };
    dayBucket.total += 1;
    if (out === "completed") dayBucket.completed += 1;
    else if (out === "failed") dayBucket.failed += 1;
    else if (out === "aborted" || out === "cancelled") dayBucket.aborted += 1;
    if (isIssue) dayBucket.issues += 1;
    dayBucket.totalTokens += tok;
    if (dur !== null) {
      dayBucket.durationSum += dur;
      dayBucket.durationCount += 1;
    }
    trendMap.set(dayKey, dayBucket);

    for (const sig of item.signals ?? []) {
      signalCounts.set(sig, (signalCounts.get(sig) ?? 0) + 1);
    }

    for (const ts of item.toolStats ?? []) {
      const agg = toolMap.get(ts.name) ?? {
        name: ts.name,
        calls: 0,
        failures: 0,
        totalDurationMs: 0,
        timedCalls: 0,
      };
      agg.calls += ts.calls;
      agg.failures += ts.failures;
      agg.totalDurationMs += ts.totalDurationMs;
      agg.timedCalls += ts.timedCalls ?? (ts.totalDurationMs > 0 ? ts.calls : 0);
      toolMap.set(ts.name, agg);
    }

    const modelKey = item.model || "(unknown)";
    const mAgg = modelMap.get(modelKey) ?? {
      model: modelKey,
      count: 0,
      completedCount: 0,
      issueCount: 0,
      durationSum: 0,
      durationCount: 0,
      tokenSum: 0,
      cacheSum: 0,
      cacheCount: 0,
      stepsSum: 0,
    };
    mAgg.count += 1;
    if (out === "completed") mAgg.completedCount += 1;
    if (isIssue) mAgg.issueCount += 1;
    if (dur !== null) {
      mAgg.durationSum += dur;
      mAgg.durationCount += 1;
    }
    mAgg.tokenSum += tok;
    if (typeof item.avgCacheHitRatio === "number" && Number.isFinite(item.avgCacheHitRatio)) {
      mAgg.cacheSum += item.avgCacheHitRatio;
      mAgg.cacheCount += 1;
    }
    mAgg.stepsSum += (item.modelCalls ?? 0) + (item.toolCalls ?? 0);
    modelMap.set(modelKey, mAgg);

    const verKey = item.extensionVersion || "(unknown)";
    const vAgg = versionMap.get(verKey) ?? {
      version: verKey,
      count: 0,
      completedCount: 0,
      issueCount: 0,
      durationSum: 0,
      durationCount: 0,
      tokenSum: 0,
      toolFailures: 0,
    };
    vAgg.count += 1;
    if (out === "completed") vAgg.completedCount += 1;
    if (isIssue) vAgg.issueCount += 1;
    if (dur !== null) {
      vAgg.durationSum += dur;
      vAgg.durationCount += 1;
    }
    vAgg.tokenSum += tok;
    vAgg.toolFailures += item.toolFailures ?? 0;
    versionMap.set(verKey, vAgg);

    const originKey = item.origin || "(unknown)";
    const oAgg = originMap.get(originKey) ?? {
      origin: originKey,
      count: 0,
      issueCount: 0,
      failedCount: 0,
      durationSum: 0,
      durationCount: 0,
      totalTokens: 0,
    };
    oAgg.count += 1;
    if (isIssue) oAgg.issueCount += 1;
    if (out === "failed") oAgg.failedCount += 1;
    if (dur !== null) {
      oAgg.durationSum += dur;
      oAgg.durationCount += 1;
    }
    oAgg.totalTokens += tok;
    originMap.set(originKey, oAgg);

    const cKey = trajectoryClientKey(item) || "(unknown)";
    const cAgg = clientMap.get(cKey) ?? {
      clientKey: cKey,
      clientId: item.clientId ?? null,
      clientName: item.clientName || item.clientId || "(unknown)",
      count: 0,
      completedCount: 0,
      issueCount: 0,
      durationSum: 0,
      durationCount: 0,
      tokenSum: 0,
      cacheSum: 0,
      cacheCount: 0,
      warmCacheSum: 0,
      warmCacheCount: 0,
      extensionVersion: item.extensionVersion || "",
      latestReceivedAt: 0,
    };
    cAgg.count += 1;
    if (out === "completed") cAgg.completedCount += 1;
    if (isIssue) cAgg.issueCount += 1;
    if (dur !== null) {
      cAgg.durationSum += dur;
      cAgg.durationCount += 1;
    }
    cAgg.tokenSum += tok;
    if (typeof item.avgCacheHitRatio === "number" && Number.isFinite(item.avgCacheHitRatio)) {
      cAgg.cacheSum += item.avgCacheHitRatio;
      cAgg.cacheCount += 1;
    }
    if (typeof item.warmCacheHitRatio === "number" && Number.isFinite(item.warmCacheHitRatio)) {
      cAgg.warmCacheSum += item.warmCacheHitRatio;
      cAgg.warmCacheCount += 1;
    }
    if (item.receivedAt >= cAgg.latestReceivedAt) {
      cAgg.latestReceivedAt = item.receivedAt;
      if (item.clientName) cAgg.clientName = item.clientName;
      if (item.extensionVersion) cAgg.extensionVersion = item.extensionVersion;
    }
    clientMap.set(cKey, cAgg);
  }

  durations.sort((a, b) => a - b);
  const avgDurationMs =
    durations.length > 0
      ? Math.round(durations.reduce((s, d) => s + d, 0) / durations.length)
      : null;

  return {
    ok: true as const,
    summary: {
      total: allItems.length,
      filtered: filtered.length,
      completedCount,
      failedCount,
      abortedCount,
      issueCount,
      untriagedIssues,
      triageEligibleCount,
      successRate: filtered.length > 0 ? completedCount / filtered.length : null,
      avgDurationMs,
      p50DurationMs: percentile(durations, 50),
      p90DurationMs: percentile(durations, 90),
      avgModelWorkMs: modelWorkCount > 0 ? Math.round(totalModelWorkMs / modelWorkCount) : null,
      totalTokens,
      totalInputTokens,
      totalOutputTokens,
      totalCacheReadTokens,
      totalReasoningTokens,
      avgCacheHitRatio: cacheRatioCount > 0 ? cacheRatioSum / cacheRatioCount : null,
      avgWarmCacheHitRatio:
        warmCacheRatioCount > 0 ? warmCacheRatioSum / warmCacheRatioCount : null,
      totalToolCalls,
      totalToolFailures,
      toolFailureRate: totalToolCalls > 0 ? totalToolFailures / totalToolCalls : 0,
      totalRepeatedToolCalls,
      totalCompactions,
    },
    trend: [...trendMap.values()]
      .sort((a, b) => a.date.localeCompare(b.date))
      .slice(-30)
      .map((b) => ({
        date: b.date,
        total: b.total,
        completed: b.completed,
        failed: b.failed,
        aborted: b.aborted,
        issues: b.issues,
        totalTokens: b.totalTokens,
        avgDurationMs: b.durationCount > 0 ? Math.round(b.durationSum / b.durationCount) : null,
      })),
    signalBreakdown: [...signalCounts.entries()]
      .map(([signal, count]) => ({ signal, count }))
      .sort((a, b) => b.count - a.count || a.signal.localeCompare(b.signal)),
    toolBreakdown: [...toolMap.values()]
      .map((t) => ({
        name: t.name,
        calls: t.calls,
        failures: t.failures,
        failureRate: t.calls > 0 ? t.failures / t.calls : 0,
        avgDurationMs: t.timedCalls > 0 ? Math.round(t.totalDurationMs / t.timedCalls) : null,
        totalDurationMs: t.totalDurationMs,
        timedCalls: t.timedCalls,
      }))
      .sort((a, b) => b.failures - a.failures || b.calls - a.calls || a.name.localeCompare(b.name))
      .slice(0, 20),
    modelBreakdown: [...modelMap.values()]
      .map((m) => ({
        model: m.model,
        count: m.count,
        completedCount: m.completedCount,
        issueCount: m.issueCount,
        successRate: m.count > 0 ? m.completedCount / m.count : 0,
        avgDurationMs: m.durationCount > 0 ? Math.round(m.durationSum / m.durationCount) : null,
        avgTokens: m.count > 0 ? Math.round(m.tokenSum / m.count) : 0,
        avgCacheHitRatio: m.cacheCount > 0 ? m.cacheSum / m.cacheCount : null,
        avgSteps: m.count > 0 ? Math.round((m.stepsSum / m.count) * 10) / 10 : 0,
      }))
      .sort((a, b) => b.count - a.count || a.model.localeCompare(b.model)),
    versionBreakdown: [...versionMap.values()]
      .map((v) => ({
        version: v.version,
        count: v.count,
        completedCount: v.completedCount,
        issueCount: v.issueCount,
        successRate: v.count > 0 ? v.completedCount / v.count : 0,
        avgDurationMs: v.durationCount > 0 ? Math.round(v.durationSum / v.durationCount) : null,
        avgTokens: v.count > 0 ? Math.round(v.tokenSum / v.count) : 0,
        toolFailures: v.toolFailures,
      }))
      .sort((a, b) => b.version.localeCompare(a.version, undefined, { numeric: true })),
    originBreakdown: [...originMap.values()]
      .map((o) => ({
        origin: o.origin,
        count: o.count,
        issueCount: o.issueCount,
        failedCount: o.failedCount,
        avgDurationMs: o.durationCount > 0 ? Math.round(o.durationSum / o.durationCount) : null,
        totalTokens: o.totalTokens,
      }))
      .sort(
        (a, b) =>
          b.issueCount - a.issueCount || b.count - a.count || a.origin.localeCompare(b.origin),
      )
      .slice(0, 15),
    clientBreakdown: [...clientMap.values()]
      .map((c) => ({
        clientKey: c.clientKey,
        clientId: c.clientId,
        clientName: c.clientName,
        count: c.count,
        completedCount: c.completedCount,
        issueCount: c.issueCount,
        successRate: c.count > 0 ? c.completedCount / c.count : 0,
        avgDurationMs: c.durationCount > 0 ? Math.round(c.durationSum / c.durationCount) : null,
        avgTokens: c.count > 0 ? Math.round(c.tokenSum / c.count) : 0,
        avgCacheHitRatio: c.cacheCount > 0 ? c.cacheSum / c.cacheCount : null,
        avgWarmCacheHitRatio: c.warmCacheCount > 0 ? c.warmCacheSum / c.warmCacheCount : null,
        extensionVersion: c.extensionVersion || null,
        latestReceivedAt: c.latestReceivedAt || null,
      }))
      .sort(
        (a, b) =>
          b.count - a.count ||
          (b.latestReceivedAt ?? 0) - (a.latestReceivedAt ?? 0) ||
          a.clientName.localeCompare(b.clientName),
      ),
    triageBreakdown,
    facets: {
      models: [...modelsSet].sort(),
      origins: [...originsSet].sort(),
      versions: [...versionsSet].sort((a, b) => b.localeCompare(a, undefined, { numeric: true })),
      clients: [...clientsSet].sort(),
      signals: [...signalsSet].sort(),
    },
  };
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
      preParsing: async (request, _reply, payload) => {
        const encoding = normalizeContentEncoding(request.headers["content-encoding"]);
        if (!encoding || encoding === "identity") {
          return payload;
        }
        if (encoding !== "gzip") {
          throw new AppError(
            415,
            "UNSUPPORTED_MEDIA_TYPE",
            `不支持的 Content-Encoding: ${encoding}，仅支持 gzip 或未压缩 JSON`,
          );
        }
        // Fastify's JSON parser validates received bytes against content-length when present.
        // Remove the compressed content-length before returning the decompressed stream while
        // keeping route bodyLimit and byte-limit guards enforced.
        delete request.headers["content-length"];
        return decompressGzipTrajectoryStream(
          payload,
          MAX_TRAJECTORY_BODY_BYTES,
          MAX_TRAJECTORY_COMPRESSED_BYTES,
        );
      },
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
      const serialized = `${JSON.stringify(storedDocument)}\n`;
      const sizeBytes = Buffer.byteLength(serialized, "utf8");
      const summary = summarizeTrajectory(id, receivedAt, sizeBytes, body);

      const targetPath = trajectoryFilePath(tenant.paths.base, id);
      const indexPath = trajectoryIndexPath(tenant.paths.base);
      const existingIndexStat = await fs.promises.stat(indexPath).catch(() => undefined);
      const estimatedIndexBytes = (existingIndexStat?.size ?? 64) + 1024;
      let overwritten = false;
      let evictedIds: string[] = [];

      await tenant.storagePolicy.withWrites(
        [
          { target: targetPath, nextBytes: sizeBytes },
          { target: indexPath, nextBytes: estimatedIndexBytes },
        ],
        async () => {
          const existingItems = await loadIndexItems(tenant.paths.base);
          const conversationId = body.meta?.conversationId;
          const traceId = body.meta?.traceId;
          const isCanonicalParentTrace =
            isConversationOverwrite &&
            conversationId !== undefined &&
            traceId === `trace_${conversationId}`;
          const isSupersededItem = (item: TrajectoryIndexItem): boolean =>
            item.id !== id &&
            ((isConversationOverwrite &&
              conversationId !== undefined &&
              item.conversationId === conversationId) ||
              (isCanonicalParentTrace && item.traceId === traceId));
          const supersededLegacyItems = existingItems.filter(isSupersededItem);
          overwritten =
            existingItems.some((item) => item.id === id) || supersededLegacyItems.length > 0;
          const remaining = existingItems.filter(
            (item) => item.id !== id && !isSupersededItem(item),
          );
          const nextItems = [summary, ...remaining];
          const keptItems = nextItems.slice(0, MAX_TRAJECTORY_FILES);
          const evictedItems = [...nextItems.slice(MAX_TRAJECTORY_FILES), ...supersededLegacyItems];
          evictedIds = evictedItems.map((item) => item.id);
          const serializedIndex = JSON.stringify({ version: 5 as const, items: keptItems });

          await atomicWriteUtf8(targetPath, serialized);
          await atomicWriteUtf8(indexPath, serializedIndex);
          invalidateParsedTrajectoryCache(targetPath);
          const trajDir = trajectoriesDir(tenant.paths.base);
          if (sizeBytes >= MIN_COMPRESS_BYTES) {
            await writeBrotliCacheFile(trajectoryBrotliCachePath(trajDir, id), serialized).catch(
              () => undefined,
            );
          } else {
            await removeBrotliCacheFile(trajDir, id);
          }
          await Promise.all(
            evictedItems.map(async (item) => {
              const evictedPath = trajectoryFilePath(tenant.paths.base, item.id);
              invalidateParsedTrajectoryCache(evictedPath);
              await Promise.all([
                fs.promises.unlink(evictedPath).catch(() => undefined),
                removeBrotliCacheFile(trajDir, item.id),
              ]);
            }),
          );
        },
      );

      if (summary.clientId) {
        const metaEnv = (body.meta as { environment?: { userAgent?: unknown } } | undefined)
          ?.environment;
        const platform = parsePlatformFromUserAgent(
          typeof metaEnv?.userAgent === "string" ? metaEnv.userAgent : undefined,
        );
        await tenant.remote
          .recordClient({
            clientId: summary.clientId,
            ...(summary.clientName ? { clientName: summary.clientName } : {}),
            ...(summary.extensionVersion ? { extensionVersion: summary.extensionVersion } : {}),
            ...(platform ? { platform } : {}),
            seenAt: receivedAt,
          })
          .catch(() => undefined);
      }

      const existingAnnotations = await readAnnotationsMap(tenant.paths.base).catch(
        () => ({}) as Record<string, TrajectoryAnnotation>,
      );
      const hydratedSummary = hydrateTrajectoryItem(summary, existingAnnotations[id]);
      tenant.consoleEvents.emitTrajectoryUpserted(id, hydratedSummary, overwritten);
      for (const evictedId of evictedIds) {
        tenant.consoleEvents.emitTrajectoryDeleted(evictedId);
      }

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
      const all = await loadHydratedTrajectoryItems(tenant.paths.base);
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
        if (request.query.model && item.model !== request.query.model) return false;
        if (request.query.origin && item.origin !== request.query.origin) return false;
        if (
          request.query.extensionVersion &&
          item.extensionVersion !== request.query.extensionVersion
        ) {
          return false;
        }
        if (request.query.clientId && item.clientId !== request.query.clientId) {
          return false;
        }
        if (request.query.client && !trajectoryMatchesClientFilter(item, request.query.client)) {
          return false;
        }
        if (request.query.signal && !(item.signals ?? []).includes(request.query.signal)) {
          return false;
        }
        if (request.query.triageStatus) {
          const current = item.triageStatus ?? "untriaged";
          if (current !== request.query.triageStatus) return false;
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
    `${apiMount}/trajectories/:id/overview`,
    {
      schema: {
        params: TrajectoryIdParamsSchema,
      },
    },
    async (request, reply) => {
      const tenant = context.getTenant(request);
      const id = request.params.id;
      const filePath = trajectoryFilePath(tenant.paths.base, id);
      const { entry, stat } = await loadParsedTrajectoryEntry(filePath);

      const rawReply = reply as unknown as FastifyReply;
      const etag = `"traj-ov-${stat.size.toString(36)}-${Math.trunc(stat.mtimeMs).toString(36)}"`;
      rawReply.header("etag", etag);
      rawReply.header("cache-control", "private, no-cache");
      rawReply.header("vary", "Accept-Encoding");
      if (matchesIfNoneMatch(request.headers["if-none-match"], etag)) {
        return rawReply.code(304).send();
      }

      const overview = buildTrajectoryOverviewResponse(id, entry);
      return sendCompressedJsonReply(request.headers["accept-encoding"], rawReply, overview);
    },
  );

  api.get(
    `${apiMount}/trajectories/:id/events`,
    {
      schema: {
        params: TrajectoryIdParamsSchema,
        querystring: TrajectoryEventsQuerySchema,
      },
    },
    async (request, reply) => {
      const tenant = context.getTenant(request);
      const id = request.params.id;
      const filePath = trajectoryFilePath(tenant.paths.base, id);
      const { entry, stat } = await loadParsedTrajectoryEntry(filePath);

      const { filter, offset, limit, tail } = request.query;
      const isTail = tail === "1" || tail === "true";
      const rawReply = reply as unknown as FastifyReply;
      const etag = `"traj-ev-${filter}-${isTail ? "tail" : offset}-${limit}-${stat.size.toString(36)}-${Math.trunc(stat.mtimeMs).toString(36)}"`;
      rawReply.header("etag", etag);
      rawReply.header("cache-control", "private, no-cache");
      rawReply.header("vary", "Accept-Encoding");
      if (matchesIfNoneMatch(request.headers["if-none-match"], etag)) {
        return rawReply.code(304).send();
      }

      const page = buildTrajectoryEventsPageResponse(id, entry, {
        filter,
        offset,
        limit,
        tail: isTail,
      });
      return sendCompressedJsonReply(request.headers["accept-encoding"], rawReply, page);
    },
  );

  api.get(
    `${apiMount}/trajectories/:id/section/:section`,
    {
      schema: {
        params: TrajectorySectionParamsSchema,
      },
    },
    async (request, reply) => {
      const tenant = context.getTenant(request);
      const { id, section } = request.params;
      const filePath = trajectoryFilePath(tenant.paths.base, id);
      const { entry, stat } = await loadParsedTrajectoryEntry(filePath);

      const rawReply = reply as unknown as FastifyReply;
      const etag = `"traj-sec-${section}-${stat.size.toString(36)}-${Math.trunc(stat.mtimeMs).toString(36)}"`;
      rawReply.header("etag", etag);
      rawReply.header("cache-control", "private, no-cache");
      rawReply.header("vary", "Accept-Encoding");
      if (matchesIfNoneMatch(request.headers["if-none-match"], etag)) {
        return rawReply.code(304).send();
      }

      const payload = buildTrajectorySectionResponse(id, entry, section);
      return sendCompressedJsonReply(request.headers["accept-encoding"], rawReply, payload);
    },
  );

  api.get(
    `${apiMount}/trajectories/:id`,
    {
      schema: {
        params: TrajectoryIdParamsSchema,
        querystring: TrajectoryGetQuerySchema,
        response: { 200: TrajectoryUploadBodySchema },
      },
    },
    async (request, reply) => {
      const tenant = context.getTenant(request);
      const id = request.params.id;
      const filePath = trajectoryFilePath(tenant.paths.base, id);
      let stat: fs.Stats;
      try {
        stat = await fs.promises.stat(filePath);
      } catch (error) {
        if (isNodeError(error) && error.code === "ENOENT") {
          throw new AppError(404, "TRAJECTORY_NOT_FOUND", "指定的运行轨迹不存在");
        }
        throw error;
      }

      const rawReply = reply as unknown as FastifyReply;
      const isDownload = request.query.download === "1" || request.query.download === "true";
      const etag = `"traj-${stat.size.toString(36)}-${Math.trunc(stat.mtimeMs).toString(36)}"`;
      rawReply.header("etag", etag);
      rawReply.header("cache-control", "private, no-cache");
      rawReply.header("vary", "Accept-Encoding");
      if (isDownload) {
        rawReply.header("content-disposition", `attachment; filename="${id}.json"`);
      }

      if (!isDownload && matchesIfNoneMatch(request.headers["if-none-match"], etag)) {
        return rawReply.code(304).send();
      }

      const acceptEncoding = String(request.headers["accept-encoding"] ?? "").toLowerCase();
      const trajDir = trajectoriesDir(tenant.paths.base);
      const brPath = trajectoryBrotliCachePath(trajDir, id);

      // Fast path: stream precompressed Brotli sidecar directly from disk without loading full JSON into RAM.
      if (stat.size >= MIN_COMPRESS_BYTES && /\bbr\b/.test(acceptEncoding)) {
        const brStat = await fs.promises.stat(brPath).catch(() => null);
        if (brStat && brStat.isFile() && brStat.size > 0 && brStat.mtimeMs >= stat.mtimeMs) {
          rawReply.type("application/json; charset=utf-8");
          rawReply.header("content-encoding", "br");
          rawReply.header("content-length", String(brStat.size));
          return rawReply.send(fs.createReadStream(brPath));
        }
      }

      let rawBuf: Buffer;
      try {
        rawBuf = await fs.promises.readFile(filePath);
      } catch (error) {
        if (isNodeError(error) && error.code === "ENOENT") {
          throw new AppError(404, "TRAJECTORY_NOT_FOUND", "指定的运行轨迹不存在");
        }
        throw error;
      }

      if (!isPlausibleJsonObjectBuffer(rawBuf)) {
        throw new AppError(500, "TRAJECTORY_CORRUPTED", "保存的运行轨迹 JSON 已损坏");
      }

      rawReply.type("application/json; charset=utf-8");

      if (rawBuf.byteLength >= MIN_COMPRESS_BYTES) {
        if (/\bbr\b/.test(acceptEncoding)) {
          const compressed = await writeBrotliCacheFile(brPath, rawBuf);
          rawReply.header("content-encoding", "br");
          rawReply.header("content-length", String(compressed.byteLength));
          return rawReply.send(compressed);
        }
        if (/\bgzip\b/.test(acceptEncoding)) {
          const compressed = await gzipAsync(rawBuf, { level: 5 });
          rawReply.header("content-encoding", "gzip");
          rawReply.header("content-length", String(compressed.byteLength));
          return rawReply.send(compressed);
        }
      }

      rawReply.header("content-length", String(rawBuf.byteLength));
      return rawReply.send(rawBuf);
    },
  );

  api.put(
    `${apiMount}/trajectories/:id/annotation`,
    {
      bodyLimit: 16 * 1024,
      schema: {
        params: TrajectoryIdParamsSchema,
        body: TrajectoryAnnotationUpdateBodySchema,
        response: { 200: TrajectoryAnnotationResponseSchema },
      },
    },
    async (request) => {
      const tenant = context.getTenant(request);
      const id = request.params.id;
      const targetPath = trajectoryFilePath(tenant.paths.base, id);
      try {
        await fs.promises.access(targetPath, fs.constants.F_OK);
      } catch (error) {
        if (isNodeError(error) && error.code === "ENOENT") {
          throw new AppError(404, "TRAJECTORY_NOT_FOUND", "指定的运行轨迹不存在");
        }
        throw error;
      }

      const annPath = trajectoryAnnotationsPath(tenant.paths.base);
      const existingMap = await readAnnotationsMap(tenant.paths.base);
      const prev = existingMap[id];
      const nextTags =
        request.body.tags !== undefined
          ? [...new Set(request.body.tags.map((t) => t.trim()).filter(Boolean))].slice(0, 12)
          : (prev?.tags ?? []);
      const annotation: TrajectoryAnnotation = {
        triageStatus: request.body.triageStatus ?? prev?.triageStatus ?? "untriaged",
        tags: nextTags,
        note: request.body.note !== undefined ? request.body.note : (prev?.note ?? ""),
        updatedAt: Date.now(),
        ...(tenant.user?.username ? { updatedBy: tenant.user.username } : {}),
      };

      const nextMap = { ...existingMap, [id]: annotation };
      const serialized = JSON.stringify({ version: 1 as const, items: nextMap });
      await tenant.storagePolicy.withWrites(
        [{ target: annPath, nextBytes: Buffer.byteLength(serialized, "utf8") }],
        async () => {
          await atomicWriteUtf8(annPath, serialized);
        },
      );

      const indexItems = await loadIndexItems(tenant.paths.base).catch(
        () => [] as TrajectoryIndexItem[],
      );
      const baseItem = indexItems.find((item) => item.id === id);
      if (baseItem) {
        tenant.consoleEvents.emitTrajectoryUpserted(
          id,
          hydrateTrajectoryItem(baseItem, annotation),
          true,
          { finalizeLiveRun: false },
        );
      }

      return { ok: true as const, id, annotation };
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
      const annPath = trajectoryAnnotationsPath(tenant.paths.base);
      let deleted = false;

      const existingIndexStat = await fs.promises.stat(indexPath).catch(() => undefined);
      const estimatedIndexBytes = existingIndexStat?.size ?? 64;
      const existingAnnStat = await fs.promises.stat(annPath).catch(() => undefined);

      await tenant.storagePolicy.withWrites(
        [
          { target: targetPath, nextBytes: 0 },
          { target: indexPath, nextBytes: estimatedIndexBytes },
          ...(existingAnnStat ? [{ target: annPath, nextBytes: existingAnnStat.size }] : []),
        ],
        async () => {
          const existingItems = await loadIndexItems(tenant.paths.base);
          const nextItems = existingItems.filter((item) => item.id !== id);
          const serializedIndex = JSON.stringify({ version: 5 as const, items: nextItems });
          try {
            await fs.promises.unlink(targetPath);
            deleted = true;
          } catch (error) {
            if (!(isNodeError(error) && error.code === "ENOENT")) throw error;
          }
          invalidateParsedTrajectoryCache(targetPath);
          await removeBrotliCacheFile(trajectoriesDir(tenant.paths.base), id);
          if (deleted || nextItems.length !== existingItems.length) {
            await atomicWriteUtf8(indexPath, serializedIndex);
          }
          if (existingAnnStat) {
            const annMap = await readAnnotationsMap(tenant.paths.base);
            if (Object.hasOwn(annMap, id)) {
              const { [id]: _removed, ...rest } = annMap;
              await atomicWriteUtf8(annPath, JSON.stringify({ version: 1 as const, items: rest }));
            }
          }
        },
      );

      if (deleted) {
        tenant.consoleEvents.emitTrajectoryDeleted(id);
      }

      return { ok: true as const, deleted };
    },
  );
}
