import {
  getToolImageResult,
  ScreenshotToolMetadataSchema,
  type ToolOutputTrust,
} from "@web-assist/contracts";

import { sanitizeSystemReminderTags } from "./prompt-envelope";

export * from "./prompt-envelope";

export interface ToolOutputProjection {
  tool: string;
  trust: ToolOutputTrust;
  observation: string;
  /**
   * Trust declared by the dispatcher for the concrete observation. A static
   * `trusted-status` definition cannot vouch for data the tool actually read from a
   * page or a file, so the projection always keeps the weaker of the two.
   */
  observedTrust?: ToolOutputTrust;
}

const TRUST_STRENGTH: Readonly<Record<ToolOutputTrust, number>> = {
  "trusted-status": 0,
  server: 1,
  "generated-data": 2,
  attachment: 3,
  "cross-tab": 4,
  "local-file": 5,
  web: 6,
  page: 7,
};

/** The more untrusted of two declarations: trust may be weakened, never upgraded. */
export function weakerToolOutputTrust(
  declared: ToolOutputTrust,
  observed?: ToolOutputTrust,
): ToolOutputTrust {
  if (observed === undefined) return declared;
  return TRUST_STRENGTH[observed] > TRUST_STRENGTH[declared] ? observed : declared;
}

/**
 * `trusted-status` is a short machine receipt, not a channel for arbitrary text.
 * Anything multi-line or over the bound is downgraded to `generated-data` so it
 * enters the prompt inside the untrusted envelope instead of as trusted status.
 */
export const TRUSTED_STATUS_MAX_CHARS = 512;

export function isTrustedStatusObservation(observation: string): boolean {
  if (observation.length > TRUSTED_STATUS_MAX_CHARS) return false;
  return !observation.includes("\n") && !observation.includes("\r");
}

// 模型投影预算与落盘回执预览一致（6 KiB / 1500 tokens，接近 2000 tokens 内联预算），
// 中等结果不必再花几轮 file_system read 读回。持久 UI/历史缩略图另有 1 KiB/256 tokens 预算。
const FILE_RESULT_PREVIEW_BYTES = 6 * 1024;
const FILE_RESULT_PREVIEW_TOKENS = 1_500;
const TOOL_RESULT_SEMANTIC_KEYS = new Set([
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
]);
function utf8CodePointBytes(codePoint: number): number {
  if (codePoint <= 0x7f) return 1;
  if (codePoint <= 0x7ff) return 2;
  if (codePoint <= 0xffff) return 3;
  return 4;
}

function isPreviewCjkCodePoint(codePoint: number): boolean {
  return (
    (codePoint >= 0x4e00 && codePoint <= 0x9fff) ||
    (codePoint >= 0x3040 && codePoint <= 0x30ff) ||
    (codePoint >= 0xac00 && codePoint <= 0xd7af) ||
    (codePoint >= 0x3000 && codePoint <= 0x303f) ||
    (codePoint >= 0xff00 && codePoint <= 0xffef)
  );
}

function boundedFilePreview(value: unknown): string {
  const source = String(value ?? "");
  let bytes = 0;
  let utf16Length = 0;
  let cjkCharacters = 0;
  let endIndex = 0;
  while (endIndex < source.length) {
    const codePoint = source.codePointAt(endIndex)!;
    const step = codePoint > 0xffff ? 2 : 1;
    const characterBytes = utf8CodePointBytes(codePoint);
    const nextLength = utf16Length + step;
    const nextCjkCharacters = cjkCharacters + (isPreviewCjkCodePoint(codePoint) ? 1 : 0);
    const tokens = Math.ceil((nextLength - nextCjkCharacters) / 4 + nextCjkCharacters);
    if (bytes + characterBytes > FILE_RESULT_PREVIEW_BYTES || tokens > FILE_RESULT_PREVIEW_TOKENS) {
      break;
    }
    bytes += characterBytes;
    utf16Length = nextLength;
    cjkCharacters = nextCjkCharacters;
    endIndex += step;
  }
  return endIndex === source.length ? source : source.slice(0, endIndex);
}

function projectFileToolResultForApi(value: Record<string, unknown>): Record<string, unknown> {
  const file = isRecord(value.file) ? value.file : {};
  const previewText = String((value.preview ?? file.preview ?? "") || "");
  const preview = boundedFilePreview(previewText);
  const projected: Record<string, unknown> = {};
  let semanticStringBytes = 0;

  for (const key of TOOL_RESULT_SEMANTIC_KEYS) {
    if (!Object.hasOwn(value, key)) continue;
    const entry = value[key];
    if (key === "error" && isRecord(entry)) {
      const nested: Record<string, unknown> = {};
      for (const nestedKey of ["code", "message", "retryable"]) {
        const nestedValue = entry[nestedKey];
        if (nestedKey === "retryable") {
          if (typeof nestedValue === "boolean") nested.retryable = nestedValue;
          continue;
        }
        if (typeof nestedValue !== "string") continue;
        const limit = nestedKey === "code" ? 128 : 512;
        const bounded = boundedFilePreview(nestedValue).slice(0, limit);
        const availableBytes = Math.max(0, 2_048 - semanticStringBytes);
        const safeValue = truncateUtf8(bounded, availableBytes);
        if (!safeValue) continue;
        nested[nestedKey] = safeValue;
        semanticStringBytes += new TextEncoder().encode(safeValue).byteLength;
      }
      if (Object.keys(nested).length > 0) projected.error = nested;
    } else if (typeof entry === "string") {
      const limit = ["error", "message", "reason", "warning"].includes(key)
        ? 512
        : key === "code"
          ? 128
          : 256;
      const bounded = boundedFilePreview(entry).slice(0, limit);
      const safeValue = truncateUtf8(bounded, Math.max(0, 2_048 - semanticStringBytes));
      if (!safeValue) continue;
      projected[key] = safeValue;
      semanticStringBytes += new TextEncoder().encode(safeValue).byteLength;
    } else if (typeof entry === "number" || typeof entry === "boolean" || entry === null) {
      projected[key] = entry;
    }
  }
  if (!Object.hasOwn(projected, "ok")) projected.ok = true;

  const rawBytes = Number(value.bytes ?? value.size ?? file.bytes) || 0;
  const projectedFile: Record<string, unknown> = {
    ...projected,
    ok: value.ok !== false,
    resultType: "file",
    filename: String(value.filename || file.path || "未命名文件").slice(0, 256),
    fileRef: String(value.fileRef || file.fileRef || "").slice(0, 256),
    path: String(value.path || file.path || "").slice(0, 512),
    revision: String(value.revision || file.revision || "").slice(0, 128),
    bytes: rawBytes,
    preview,
    previewTruncated: value.previewTruncated === true || previewText.length > preview.length,
  };
  if (value.contentType || file.contentType)
    projectedFile.contentType = String(value.contentType || file.contentType).slice(0, 128);
  const capture = isRecord(value.capture)
    ? value.capture
    : isRecord(file.capture)
      ? file.capture
      : null;
  if (typeof capture?.complete === "boolean") {
    projectedFile.capture = {
      complete: capture.complete === true,
      ...(capture.reason ? { reason: String(capture.reason).slice(0, 256) } : {}),
    };
  }
  // 落盘回执的续读指引：告诉模型用 file_system read 分段读取，而不是把整个正文塞回上下文。
  if (typeof value.readHint === "string") projectedFile.readHint = value.readHint.slice(0, 256);
  return projectedFile;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function truncateUtf8(value: string, maxBytes: number): string {
  if (maxBytes <= 0) return "";
  let bytes = 0;
  let endIndex = 0;
  while (endIndex < value.length) {
    const codePoint = value.codePointAt(endIndex)!;
    const step = codePoint > 0xffff ? 2 : 1;
    const characterBytes = utf8CodePointBytes(codePoint);
    if (bytes + characterBytes > maxBytes) break;
    bytes += characterBytes;
    endIndex += step;
  }
  return endIndex === value.length ? value : value.slice(0, endIndex);
}

const MAX_RAW_OBSERVATION_CHARS = 205_000;

function boundRawObservation(observation: string): string {
  if (observation.length <= MAX_RAW_OBSERVATION_CHARS) return observation;
  const suffix = "\n...[工具输出过长，已截断保留前段]";
  return `${observation.slice(0, MAX_RAW_OBSERVATION_CHARS - suffix.length)}${suffix}`;
}

function projectToolObservation(observation: string): string {
  if (!observation.includes('"resultType"')) return boundRawObservation(observation);
  try {
    const value: unknown = JSON.parse(observation);
    if (!isRecord(value)) return boundRawObservation(observation);
    const asset = getToolImageResult(value);
    if (asset) {
      const image = projectAssetResult(asset);
      return JSON.stringify(
        asset === value
          ? image
          : {
              ok: value.ok !== false && asset.ok !== false,
              id: value.id,
              revision: value.revision,
              result: image,
            },
      );
    }
    if (value.resultType !== "file") return boundRawObservation(observation);
    return JSON.stringify(projectFileToolResultForApi(value));
  } catch {
    return boundRawObservation(observation);
  }
}

function projectAssetResult(value: Record<string, unknown>): Record<string, unknown> {
  // Asset pixels belong to the user-facing artifact, never to model history.
  return {
    ok: value.ok !== false,
    resultType: value.resultType,
    ...(value.resultType === "screenshot"
      ? (ScreenshotToolMetadataSchema.safeParse(value).data ?? {})
      : {}),
    kind: "image",
    ...(typeof value.filename === "string" ? { filename: value.filename.slice(0, 255) } : {}),
    ...(typeof value.artifactId === "string" ? { artifactId: value.artifactId } : {}),
    ...(typeof value.bytes === "number" ? { bytes: value.bytes } : {}),
    ...(typeof value.saved === "boolean" ? { saved: value.saved } : {}),
    ...(value.ok === false
      ? {
          error: typeof value.error === "string" ? value.error.slice(0, 512) : "图片资产交付失败",
        }
      : {}),
    ...(typeof value.code === "string" ? { code: value.code.slice(0, 128) } : {}),
    ...(typeof value.retryRecommended === "boolean"
      ? { retryRecommended: value.retryRecommended }
      : {}),
    ...(typeof value.toolReturned === "boolean" ? { toolReturned: value.toolReturned } : {}),
    contentOmitted: true,
  };
}

export function projectToolOutput({
  trust,
  observation,
  observedTrust,
}: ToolOutputProjection): string {
  const projectedObservation = projectToolObservation(observation);
  const effective = weakerToolOutputTrust(trust, observedTrust);
  if (effective === "trusted-status" && isTrustedStatusObservation(projectedObservation)) {
    return projectedObservation;
  }
  return sanitizeSystemReminderTags(projectedObservation);
}
