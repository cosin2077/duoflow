import { estimateTextTokens } from "@duoflow/agent-core";
import {
  domainError,
  getToolImageResult,
  MAX_IMAGE_OBSERVATION_BYTES,
  ScreenshotToolMetadataSchema,
} from "@duoflow/contracts";
import {
  conversationFileSystemWorkspaceId,
  type FileContext,
  type FileSystemService,
} from "../agent/file-system";
import type { ToolExecutionContext, ToolExecutionResult } from "../tools/registry";
import { assetOriginAllowed } from "../tools/registry";
import type { ArtifactService } from "./service";

const MAX_IMAGE_BYTES = 15 * 1024 * 1024;
const MAX_OBSERVATION_CHARS = 200_000;
const TOOL_RESULT_EXTERNALIZE_BYTES = 12 * 1024;
const TOOL_RESULT_EXTERNALIZE_TOKENS = 2_200;
// page_snapshot is already strictly self-bounded (80/20 head/tail outline); keep it inline up to
// 18 KiB / 4,200 tokens so bottom Save/Submit/Pagination controls are never chopped off by spill preview.
const PAGE_SNAPSHOT_INLINE_BYTES = 18 * 1024;
const PAGE_SNAPSHOT_INLINE_TOKENS = 4_200;
// 预览预算控制在适度范围内，兼顾中等落盘结果直接可用与长任务上下文瘦身。
const TOOL_RESULT_PREVIEW_BYTES = 8 * 1024;
const TOOL_RESULT_PREVIEW_TOKENS = 1_800;
const RESULT_SEMANTIC_KEYS = [
  "ok",
  "error",
  "code",
  "status",
  "need_confirmation",
  "cancelled",
  "message",
  "reason",
  "warning",
  "completionUnknown",
  "retryRecommended",
  "accepted",
  "completed",
  "state",
  "action",
  "count",
  "total",
  "truncated",
  "partial",
  "saved",
  "storageError",
  "resultRef",
  "snapshotRef",
  "complete",
  "returnedChars",
  "totalChars",
] as const;
const SENSITIVE_RESULT_KEY =
  /^(?:authorization|cookie|set-cookie|password|passwd|secret|token|api[_-]?key|access[_-]?token|refresh[_-]?token|id[_-]?token|credentials?|approval(?:[_-]?id)?|commandhash|headers?)$/iu;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isPlainJson(value: unknown, seen = new WeakSet<object>(), depth = 0): boolean {
  if (value === null || typeof value === "string" || typeof value === "boolean") return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (typeof value !== "object" || depth > 64 || seen.has(value)) return false;
  if (
    !Array.isArray(value) &&
    Object.getPrototypeOf(value) !== Object.prototype &&
    Object.getPrototypeOf(value) !== null
  )
    return false;
  seen.add(value);
  const entries = Array.isArray(value) ? value : Object.values(value);
  const valid = entries.every((entry) => isPlainJson(entry, seen, depth + 1));
  seen.delete(value);
  return valid;
}

function hasSensitiveToolResult(
  value: unknown,
  toolName: string,
  seen = new WeakSet<object>(),
): boolean {
  if (/(?:cookie|credential|approval)/iu.test(toolName)) return true;
  if (typeof value === "string")
    return /(?:\b(?:bearer|basic)\s+[A-Za-z0-9._~+/=-]+|(?:^|\n)cookie\s*:)/iu.test(value);
  if (!value || typeof value !== "object" || seen.has(value)) return false;
  seen.add(value);
  const entries = Array.isArray(value)
    ? value.map((entry) => ["", entry] as const)
    : Object.entries(value);
  for (const [key, entry] of entries) {
    if (key && SENSITIVE_RESULT_KEY.test(key)) {
      seen.delete(value);
      return true;
    }
    if (hasSensitiveToolResult(entry, "", seen)) {
      seen.delete(value);
      return true;
    }
  }
  seen.delete(value);
  return false;
}

function hasDeclaredAssetToolResult(value: unknown, seen = new WeakSet<object>()): boolean {
  if (!value || typeof value !== "object" || seen.has(value)) return false;
  if (isRecord(value) && ["asset", "screenshot"].includes(String(value.resultType))) return true;
  seen.add(value);
  const entries = Array.isArray(value)
    ? value.map((entry) => ["", entry] as const)
    : Object.entries(value);
  for (const [, entry] of entries) {
    if (hasDeclaredAssetToolResult(entry, seen)) {
      seen.delete(value);
      return true;
    }
  }
  seen.delete(value);
  return false;
}

function boundedResultPreview(value: string, maxTokens = TOOL_RESULT_PREVIEW_TOKENS): string {
  const encoder = new TextEncoder();
  let preview = "";
  let bytes = 0;
  for (const character of value) {
    const characterBytes = encoder.encode(character).byteLength;
    const candidate = preview + character;
    if (
      bytes + characterBytes > TOOL_RESULT_PREVIEW_BYTES ||
      estimateTextTokens(candidate) > maxTokens
    )
      break;
    preview = candidate;
    bytes += characterBytes;
  }
  return preview;
}

function semanticResultProjection(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) return {};
  const projected: Record<string, unknown> = {};
  for (const key of RESULT_SEMANTIC_KEYS) {
    if (!Object.hasOwn(value, key)) continue;
    const entry = value[key];
    if (key === "error" && isRecord(entry)) {
      const error: Record<string, unknown> = {};
      for (const nestedKey of ["code", "message", "retryable"] as const) {
        const nestedValue = entry[nestedKey];
        if (nestedKey === "retryable" && typeof nestedValue === "boolean")
          error.retryable = nestedValue;
        else if (typeof nestedValue === "string")
          error[nestedKey] = nestedValue.slice(0, nestedKey === "code" ? 128 : 512);
      }
      if (Object.keys(error).length) projected.error = error;
    } else if (typeof entry === "string") {
      projected[key] = entry.slice(
        0,
        key === "error" || key === "message" || key === "reason" || key === "warning" ? 512 : 256,
      );
    } else if (typeof entry === "number" || typeof entry === "boolean" || entry === null) {
      projected[key] = entry;
    }
  }
  return projected;
}

function resultCapture(value: unknown): { complete: boolean; reason?: string } {
  const source = isRecord(value) ? value : {};
  const capture = isRecord(source.capture) ? source.capture : {};
  const status = String(source.status ?? capture.status ?? "").toLowerCase();
  const incomplete =
    source.complete === false ||
    source.truncated === true ||
    source.partial === true ||
    source.cancelled === true ||
    capture.complete === false ||
    capture.truncated === true ||
    capture.partial === true ||
    status === "partial" ||
    status === "cancelled" ||
    status === "canceled";
  if (!incomplete) return { complete: true };
  const reason = String(
    capture.reason ??
      source.reason ??
      (status === "cancelled" || status === "canceled"
        ? "cancelled"
        : source.truncated === true || capture.truncated === true
          ? "truncated"
          : "partial"),
  ).slice(0, 200);
  return { complete: false, ...(reason ? { reason } : {}) };
}

function existingFileReference(
  value: Record<string, unknown>,
): { fileRef: string; file: Record<string, unknown> } | undefined {
  const candidates = [
    { value, file: value.file },
    { value: value.file, file: value.file },
    { value: value.output, file: isRecord(value.output) ? value.output.file : undefined },
    {
      value: isRecord(value.output) ? value.output.file : undefined,
      file: isRecord(value.output) ? value.output.file : undefined,
    },
  ];
  for (const candidate of candidates) {
    if (!isRecord(candidate.value)) continue;
    const fileRef = candidate.value.fileRef;
    if (typeof fileRef === "string" && fileRef.trim()) {
      return {
        fileRef: fileRef.trim(),
        file: isRecord(candidate.file) ? candidate.file : candidate.value,
      };
    }
  }
  return undefined;
}

function fileProjection(
  value: unknown,
  payload: string,
  contentType: string,
  path: string,
  fallbackBytes: number,
  saved: { fileRef: string; path: string; revision: string; bytes: number } | undefined,
  storageError?: string,
  budget?: ToolExecutionContext["fileReadBudgetState"],
): Record<string, unknown> {
  const source = isRecord(value) ? value : {};
  const file = existingFileReference(source)?.file;
  const pageNextCursor =
    typeof source.nextCursor === "string" && /^cursor_[0-9a-f-]+$/iu.test(source.nextCursor)
      ? source.nextCursor
      : undefined;
  const base: Record<string, unknown> = {
    ...semanticResultProjection(source),
    ...(pageNextCursor === undefined ? {} : { pageNextCursor }),
    resultType: "file",
    filename: saved?.path ?? String(source.filename ?? file?.path ?? path),
    path: saved?.path ?? String(source.path ?? file?.path ?? path),
    bytes: saved?.bytes ?? fallbackBytes,
    contentType,
    preview: "",
    previewTruncated: payload.length > 0,
    capture: resultCapture(source),
    ...(saved === undefined
      ? { saved: false, toolReturned: true, retryRecommended: false }
      : {
          saved: true,
          fileRef: saved.fileRef,
          revision: saved.revision,
          readHint: pageNextCursor
            ? '完整内容已落盘；可用 file_system read 分段读取本文件（action:"read"，path 见上，文件内续读只传 file_system 自身返回的 nextCursor），或用 action:"search" 按关键词定位；如需读取页面下一页剩余正文，请把 pageNextCursor 传给 get_page_text(cursor)'
            : '完整内容已落盘；可用 file_system read 分段读取（action:"read"，path 见上，续读只传 nextCursor），或用 action:"search" 按关键词定位',
        }),
    ...(storageError === undefined ? {} : { storageError: storageError.slice(0, 512) }),
  };
  const available = budget === undefined ? null : Math.max(0, Math.floor(budget.remaining));
  const metadataTokens = estimateTextTokens(JSON.stringify(base));
  const previewTokens =
    available === null
      ? TOOL_RESULT_PREVIEW_TOKENS
      : Math.max(0, Math.min(TOOL_RESULT_PREVIEW_TOKENS, available - metadataTokens - 16));
  const preview = boundedResultPreview(payload, previewTokens);
  base.preview = preview;
  base.previewTruncated = preview.length < payload.length;
  const controlResult =
    source.ok === false ||
    source.need_confirmation === true ||
    source.cancelled === true ||
    source.status === "failed" ||
    source.status === "error";
  if (budget !== undefined && available !== null && !controlResult) {
    const projectedTokens = Math.ceil(estimateTextTokens(JSON.stringify(base)));
    if (projectedTokens > available) {
      base.preview = "";
      base.previewTruncated = payload.length > 0;
      const minimumProjectionTokens = Math.ceil(estimateTextTokens(JSON.stringify(base)));
      base.projectionBudgetExceeded = true;
      base.projectionAvailableTokens = available;
      base.projectionRequiredTokens = minimumProjectionTokens;
      // A missing preview does not mean an already-saved file result was lost.
      if (saved === undefined) {
        base.ok = false;
        base.code = "file_projection_budget_exceeded";
        base.error = "工具结果未能保存，且本轮模型预算不足以传递完整回执；请缩小上下文或稍后重试";
        base.toolReturned = true;
        base.retryRecommended = false;
      }
    }
    const consumed = Math.min(available, Math.ceil(estimateTextTokens(JSON.stringify(base))));
    budget.consumed += consumed;
    budget.remaining = Math.max(0, available - consumed);
  }
  if (!Object.hasOwn(base, "ok")) base.ok = true;
  return base;
}

function truncateObservation(observation: string): string {
  if (observation.length <= MAX_OBSERVATION_CHARS) return observation;
  return `${observation.slice(0, MAX_OBSERVATION_CHARS)}\n…(结果已截断)`;
}

async function externalizeOrdinaryToolResult(
  result: ToolExecutionResult,
  context: ToolExecutionContext,
  dependencies: { fileSystem?: Pick<FileSystemService, "execute"> },
): Promise<ToolExecutionResult> {
  const toolName = String(context.toolName ?? "");
  if (
    ["global_store", "memo"].includes(toolName) ||
    (toolName === "file_system" && context.toolAction === "read")
  )
    return result;
  let parsed: unknown = result.observation;
  let parsedJson = false;
  try {
    parsed = JSON.parse(result.observation);
    parsedJson = true;
  } catch {
    // Plain-text observations are valid results and can also be externalized.
  }
  if (
    toolName === "llm_process" &&
    isRecord(parsed) &&
    parsed.resultRef &&
    Array.isArray(parsed.items)
  )
    return result;
  if (parsedJson && !isPlainJson(parsed))
    return { ...result, observation: truncateObservation(result.observation) };
  if (parsedJson && hasDeclaredAssetToolResult(parsed)) {
    return {
      ...result,
      observation: JSON.stringify({
        ok: false,
        code: "invalid_asset",
        error: "工具返回了无法验证的媒体资产，内容已从工具结果中移除",
        retryRecommended: false,
      }),
    };
  }
  if (isRecord(parsed) && parsed.resultType === "file") {
    const reference = existingFileReference(parsed);
    const file = reference?.file ?? (isRecord(parsed.file) ? parsed.file : {});
    const previewSource = String(parsed.preview ?? file.preview ?? parsed.content ?? "");
    const path = String(parsed.path ?? file.path ?? "tool-result.txt");
    const bytes = Number(parsed.bytes ?? parsed.size ?? file.bytes) || previewSource.length;
    const saved =
      reference === undefined
        ? undefined
        : {
            fileRef: reference.fileRef,
            path,
            revision: String(parsed.revision ?? file.revision ?? ""),
            bytes,
          };
    return {
      ...result,
      observation: JSON.stringify({
        ...fileProjection(
          parsed,
          previewSource,
          String(parsed.contentType ?? file.contentType ?? "text/plain"),
          path,
          bytes,
          saved,
          undefined,
          context.fileReadBudgetState,
        ),
        filename: String(parsed.filename ?? path),
      }),
    };
  }
  if (hasSensitiveToolResult(parsed, toolName))
    return { ...result, observation: truncateObservation(result.observation) };
  const payload =
    parsedJson && typeof parsed !== "string" ? JSON.stringify(parsed) : result.observation;
  const byteLength = new TextEncoder().encode(payload).byteLength;
  const maxInlineBytes =
    toolName === "page_snapshot" ? PAGE_SNAPSHOT_INLINE_BYTES : TOOL_RESULT_EXTERNALIZE_BYTES;
  const maxInlineTokens =
    toolName === "page_snapshot" ? PAGE_SNAPSHOT_INLINE_TOKENS : TOOL_RESULT_EXTERNALIZE_TOKENS;
  if (byteLength <= maxInlineBytes && estimateTextTokens(payload) <= maxInlineTokens) return result;

  const callId = String(context.toolCallId ?? "").trim();
  const conversationId = String(context.conversationId ?? "").trim();
  const runId = String(context.parentRunId ?? "").trim();
  let origin = "";
  try {
    const url = new URL(context.workspaceOrigin ?? context.site);
    if (["http:", "https:"].includes(url.protocol) && !url.username && !url.password)
      origin = url.origin;
  } catch {
    // Non-HTTP tools still receive a bounded failure receipt below.
  }
  const safeCallId =
    callId
      .replace(/[^A-Za-z0-9._-]+/gu, "_")
      .replace(/^\.+/u, "")
      .slice(0, 120) || "call";
  const extension = parsedJson && typeof parsed !== "string" ? "json" : "txt";
  const path = `artifacts/tool-results/${safeCallId}.${extension}`;
  let saved: { fileRef: string; path: string; revision: string; bytes: number } | undefined;
  let storageError: string | undefined;
  if (dependencies.fileSystem && callId && conversationId && runId && origin) {
    try {
      const fileContext: FileContext = {
        workspaceId: conversationFileSystemWorkspaceId(conversationId, origin),
        ownerConvId: conversationId,
        operationId: `tool-result:${safeCallId}`,
        provenance: {
          runId,
          callId,
          ...(context.taskCycleId === undefined ? {} : { taskCycleId: context.taskCycleId }),
        },
        ...(context.verifyLease === undefined ? {} : { verifyLease: context.verifyLease }),
        ...(context.verifyWriteLease === undefined
          ? {}
          : { verifyWriteLease: context.verifyWriteLease }),
        ...(context.signal === undefined ? {} : { signal: context.signal }),
        ...(context.target === undefined ? {} : { target: context.target }),
      };
      const spilledContent =
        extension === "json" && parsedJson && typeof parsed !== "string"
          ? JSON.stringify(parsed, null, 2)
          : payload;
      const written = await dependencies.fileSystem.execute(
        {
          action: "write",
          path,
          content: spilledContent,
          contentType: extension === "json" ? "application/json" : "text/plain",
          mode: "create",
        },
        fileContext,
      );
      const file = isRecord(written) && isRecord(written.file) ? written.file : undefined;
      if (typeof file?.fileRef !== "string" || !file.fileRef)
        throw new Error("FileSystem 未返回文件引用");
      saved = {
        fileRef: file.fileRef,
        path: String(file.path ?? path),
        revision: String(file.revision ?? ""),
        bytes: Number(file.bytes) || byteLength,
      };
    } catch (error) {
      storageError =
        error instanceof Error ? error.message.slice(0, 512) : String(error).slice(0, 512);
    }
  } else {
    storageError = "当前运行没有可用的会话 FileSystem 引用";
  }
  return {
    ...result,
    observation: JSON.stringify(
      fileProjection(
        parsed,
        payload,
        extension === "json" ? "application/json" : "text/plain",
        path,
        byteLength,
        saved,
        storageError,
        context.fileReadBudgetState,
      ),
    ),
  };
}

function asciiEquals(bytes: Uint8Array, offset: number, value: string): boolean {
  return Array.from(value).every(
    (character, index) => bytes[offset + index] === character.charCodeAt(0),
  );
}

function asciiRange(bytes: Uint8Array, offset: number, length: number): string {
  return String.fromCharCode(...bytes.subarray(offset, offset + length));
}

function imageMimeType(bytes: Uint8Array): string | undefined {
  if ([137, 80, 78, 71, 13, 10, 26, 10].every((value, index) => bytes[index] === value))
    return "image/png";
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return "image/jpeg";
  if (/^GIF8[79]a$/u.test(asciiRange(bytes, 0, 6))) return "image/gif";
  if (asciiEquals(bytes, 0, "RIFF") && asciiEquals(bytes, 8, "WEBP")) return "image/webp";
  if (asciiEquals(bytes, 0, "BM")) return "image/bmp";
  if (asciiEquals(bytes, 4, "ftyp") && /avif|avis/u.test(asciiRange(bytes, 8, 24)))
    return "image/avif";
  const prefix = new TextDecoder().decode(bytes);
  if (/^\s*(?:<\?xml[^>]*>\s*)?<svg[\s>]/iu.test(prefix)) return "image/svg+xml";
  return undefined;
}

function imageSource(value: Record<string, unknown>): string {
  if (String(value.kind || "image").toLowerCase() !== "image")
    throw domainError("INVALID_MESSAGE", "资产只支持图片；其他内容请通过 create_file 交付");
  const dataUrl = typeof value.dataUrl === "string" ? value.dataUrl : "";
  if (dataUrl) {
    if (!/^data:image\/[a-z0-9.+-]+(?:;[^,]*)?,/iu.test(dataUrl))
      throw domainError("INVALID_MESSAGE", "资产 dataUrl 必须是图片 Data URL");
    return dataUrl;
  }
  if (typeof value.url !== "string" || !value.url)
    throw domainError("INVALID_MESSAGE", "图片资产缺少 dataUrl 或 HTTP(S) url");
  let url: URL;
  try {
    url = new URL(value.url);
  } catch {
    throw domainError("INVALID_MESSAGE", "图片资产地址不是有效的HTTP(S) URL");
  }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password)
    throw domainError("INVALID_MESSAGE", "图片资产地址必须是不含登录凭据的 HTTP(S) URL");
  return url.href;
}

async function imageBlob(response: Response, signal?: AbortSignal): Promise<Blob> {
  if (!response.ok) {
    await response.body?.cancel();
    throw domainError("INVALID_MESSAGE", "图片资产读取失败");
  }
  const mimeType =
    (response.headers.get("content-type") ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
  const declaredImage = /^image\/[a-z0-9.+-]+$/u.test(mimeType);
  if (
    !declaredImage &&
    !["", "application/octet-stream", "binary/octet-stream", "text/plain"].includes(mimeType)
  ) {
    await response.body?.cancel();
    throw domainError("INVALID_MESSAGE", "资产地址未返回图片类型");
  }
  if (Number(response.headers.get("content-length")) > MAX_IMAGE_BYTES) {
    await response.body?.cancel();
    throw domainError("QUOTA_EXCEEDED", "图片资产超过15MiB，请缩小图片后重试");
  }
  const reader = response.body?.getReader();
  if (!reader) throw domainError("INVALID_MESSAGE", "图片资产没有可读取内容");
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let bytes = 0;
  const abort = () => {
    void reader.cancel().catch(() => undefined);
  };
  signal?.addEventListener("abort", abort, { once: true });
  try {
    signal?.throwIfAborted();
    for (;;) {
      const part = await reader.read();
      signal?.throwIfAborted();
      if (part.done) break;
      bytes += part.value.byteLength;
      if (chunks.length >= 10_000)
        throw domainError("QUOTA_EXCEEDED", "图片响应分片过多，请提供完整图片Data URL");
      if (bytes > MAX_IMAGE_BYTES)
        throw domainError("QUOTA_EXCEEDED", "图片资产超过15MiB，请缩小图片后重试");
      chunks.push(new Uint8Array(part.value));
    }
    if (!bytes) throw domainError("INVALID_MESSAGE", "图片资产为空");
    const prefix = new Uint8Array(Math.min(bytes, 512));
    let offset = 0;
    for (const chunk of chunks) {
      const part = chunk.subarray(0, prefix.length - offset);
      prefix.set(part, offset);
      offset += part.length;
      if (offset === prefix.length) break;
    }
    const resolvedType = imageMimeType(prefix);
    if (!resolvedType) throw domainError("INVALID_MESSAGE", "资产地址没有返回可识别图片");
    return new Blob(chunks, { type: resolvedType });
  } finally {
    signal?.removeEventListener("abort", abort);
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

/** Converts the upstream asset protocol into durable, UI-only extension artifacts. */
export function createToolResultNormalizer(dependencies: {
  artifacts: Pick<ArtifactService, "create" | "discard">;
  fileSystem?: Pick<FileSystemService, "execute">;
  fetch: typeof fetch;
  shouldInterpretScreenshot?: (site: string) => Promise<boolean>;
  interpretScreenshot?: (input: {
    blob: Blob;
    question: string;
    signal: AbortSignal;
    site: string;
    sessionId?: string;
  }) => Promise<string | undefined>;
  visionTimeoutMs?: number;
}) {
  return async (
    result: ToolExecutionResult,
    context: ToolExecutionContext,
  ): Promise<ToolExecutionResult> => {
    if (!/"resultType"\s*:\s*"(?:asset|screenshot)"/u.test(result.observation))
      return externalizeOrdinaryToolResult(result, context, dependencies);
    let value: unknown;
    try {
      value = JSON.parse(result.observation);
    } catch {
      return externalizeOrdinaryToolResult(result, context, dependencies);
    }
    const asset = getToolImageResult(value);
    if (!asset) return externalizeOrdinaryToolResult(result, context, dependencies);
    const screenshot = asset.resultType === "screenshot";
    const receipt = value as Record<string, unknown>;
    const observation = (image: Record<string, unknown>) =>
      JSON.stringify(
        asset === value
          ? image
          : {
              ok: receipt.ok !== false && image.ok !== false,
              id: receipt.id,
              revision: receipt.revision,
              result: image,
            },
      );
    const failure = (code: string, error: string): ToolExecutionResult => ({
      observation: observation({
        ok: false,
        resultType: screenshot ? "screenshot" : "asset",
        kind: "image",
        toolReturned: true,
        code,
        error,
        retryRecommended: false,
      }),
      artifactIds: result.artifactIds ?? [],
      modelArtifactIds: [],
    });
    if (asset.ok === false || receipt.ok === false)
      return failure("asset_generation_failed", "工具返回资产生成失败，请检查生成工具的结果");
    if (new TextEncoder().encode(result.observation).byteLength > MAX_IMAGE_OBSERVATION_BYTES)
      return failure("asset_too_large", "资产超过20MiB序列化上限，请缩小图片后重试");
    const storedImages: Awaited<ReturnType<ArtifactService["create"]>>[] = [];
    try {
      context.signal?.throwIfAborted();
      const metadata = screenshot ? ScreenshotToolMetadataSchema.parse(asset) : {};
      const load = async (image: Record<string, unknown>) => {
        const source = imageSource(image);
        const url = new URL(source);
        // 三态：来源列表逐项校验，"all" 是显式全授权；undefined 表示未声明，一律拒绝。
        // 缺省拒绝而不是跳过：未声明来源时后台 Worker 会去 fetch 回执里的任意地址。
        const origins = result.assetConnectOrigins ?? context.assetConnectOrigins;
        if (url.protocol !== "data:" && !assetOriginAllowed(origins, url.origin))
          throw domainError(
            "PERMISSION_DENIED",
            "图片来源未在connectOrigins中声明；请为该工具声明 connectOrigins，或改用 data: URL 返回图片",
          );
        return imageBlob(
          await dependencies.fetch(source, {
            credentials: "omit",
            redirect: "error",
            referrerPolicy: "no-referrer",
            signal: context.signal ?? null,
          }),
          context.signal,
        );
      };
      const blob = await load(asset);
      context.signal?.throwIfAborted();
      const extension =
        blob.type === "image/svg+xml"
          ? "svg"
          : blob.type.split("/")[1]?.replace(/[^a-z0-9]/gu, "") || "png";
      const name =
        typeof asset.filename === "string" && asset.filename.trim()
          ? asset.filename
              .split("")
              .map((character) =>
                character.charCodeAt(0) < 32 ||
                character.charCodeAt(0) === 127 ||
                character === "/" ||
                character === "\\"
                  ? "_"
                  : character,
              )
              .join("")
              .trim()
              .slice(0, 255)
          : `${screenshot ? "screenshot" : "generated-image"}.${extension}`;
      const stored = await dependencies.artifacts.create(
        { kind: screenshot ? "screenshot" : "file", mimeType: blob.type, name, blob },
        context.signal,
      );
      storedImages.push(stored);
      let display = stored;
      if (
        screenshot &&
        typeof asset.hdUrl === "string" &&
        asset.hdUrl &&
        asset.hdUrl !== asset.dataUrl &&
        asset.hdUrl !== asset.url
      ) {
        const hd = await load(
          /^data:/iu.test(asset.hdUrl) ? { dataUrl: asset.hdUrl } : { url: asset.hdUrl },
        );
        display = await dependencies.artifacts.create(
          { kind: "screenshot", mimeType: hd.type, name: `hd-${name}`, blob: hd },
          context.signal,
        );
        storedImages.push(display);
      }
      let interpretation = "visionSummary" in metadata ? metadata.visionSummary : undefined;
      let visionError = "visionError" in metadata ? metadata.visionError : undefined;
      let shouldInterpret = false;
      if (screenshot && !interpretation && dependencies.shouldInterpretScreenshot) {
        try {
          shouldInterpret = await dependencies.shouldInterpretScreenshot(context.site);
        } catch (error) {
          context.signal?.throwIfAborted();
          const detail = error instanceof Error ? error.message : String(error);
          visionError = `辅助视觉解读失败；截图已保留供用户查看（${detail.slice(0, 500)}）`;
        }
      }
      if (screenshot && !interpretation && shouldInterpret) {
        const visionController = new AbortController();
        let visionTimedOut = false;
        const onParentAbort = () => visionController.abort(context.signal?.reason);
        if (context.signal?.aborted) {
          visionController.abort(context.signal.reason);
        } else {
          context.signal?.addEventListener("abort", onParentAbort, { once: true });
        }
        const visionTimer = setTimeout(() => {
          visionTimedOut = true;
          visionController.abort(new DOMException("Vision interpretation timed out", "AbortError"));
        }, dependencies.visionTimeoutMs ?? 45_000);
        try {
          interpretation = await dependencies.interpretScreenshot?.({
            blob,
            question:
              "question" in metadata
                ? (metadata.question ?? "请描述截图的可见内容和关键文字")
                : "请描述截图的可见内容和关键文字",
            signal: visionController.signal,
            site: context.site,
            ...(context.sessionId === undefined ? {} : { sessionId: context.sessionId }),
          });
          if (!interpretation) visionError = "当前模型不支持图片，且未配置可用视觉模型";
        } catch (error) {
          context.signal?.throwIfAborted();
          if (visionTimedOut) {
            visionError = "辅助视觉模型分析超时（45s）；截图已保留供用户查看";
          } else {
            const detail = error instanceof Error ? error.message : String(error);
            visionError = `辅助视觉解读失败；截图已保留供用户查看（${detail.slice(0, 500)}）`;
          }
        } finally {
          clearTimeout(visionTimer);
          context.signal?.removeEventListener("abort", onParentAbort);
        }
      }
      if (screenshot && display.id !== stored.id && interpretation) {
        await dependencies.artifacts.discard(stored.id).catch(() => false);
      }
      context.signal?.throwIfAborted();
      return {
        ...result,
        observation: observation({
          ok: true,
          resultType: screenshot ? "screenshot" : "asset",
          ...metadata,
          ...(interpretation ? { visionSummary: interpretation.slice(0, 20000) } : {}),
          ...(visionError ? { visionError } : {}),
          kind: "image",
          filename: display.name ?? name,
          bytes: display.size,
          artifactId: display.id,
          saved: true,
        }),
        artifactIds: [...new Set([...(result.artifactIds ?? []), display.id])],
        modelArtifactIds: screenshot && !interpretation ? [stored.id] : [],
      };
    } catch (error) {
      await Promise.all(
        storedImages.map((image) => dependencies.artifacts.discard(image.id).catch(() => false)),
      );
      if (context.signal?.aborted) throw context.signal.reason;
      if (
        error &&
        typeof error === "object" &&
        "code" in error &&
        error.code === "PERMISSION_DENIED"
      )
        return failure(
          "asset_origin_not_allowed",
          "图片来源未在connectOrigins中声明；请为该工具声明 connectOrigins，或改用 data: URL 返回图片",
        );
      if (
        error &&
        typeof error === "object" &&
        "code" in error &&
        (error.code === "INVALID_MESSAGE" || error.code === "QUOTA_EXCEEDED") &&
        "message" in error &&
        typeof error.message === "string"
      )
        return failure("invalid_asset", error.message);
      return failure(
        "asset_delivery_failed",
        "工具已返回图片资产，但读取或保存未完成；请检查原生成结果，勿自动重放生成操作",
      );
    }
  };
}
