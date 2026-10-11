import type { AppsJson, AppsResourceRef } from "@web-assist/contracts";
import type { AppsConnectionStore } from "./connections";
import type {
  AppsConnector,
  AppsConnectorContext,
  AppsConnectorResult,
  AppsOperationDescriptor,
  AppsOperationRecord,
  AppsPreparedChange,
} from "./registry";

const API_ROOT = "https://www.googleapis.com/drive/v3";
const DRIVE_REQUEST_HEADERS = new Set([
  "accept",
  "content-type",
  "if-match",
  "if-none-match",
  "x-upload-content-type",
  "x-upload-content-length",
]);
const META_FIELDS =
  "id,name,mimeType,parents,size,modifiedTime,version,trashed,capabilities,webViewLink,shortcutDetails";
const READ_MAX = 256 * 1024;
const READ_DEFAULT = 64 * 1024;
const DOWNLOAD_MAX = 10 * 1024 * 1024;
const CURSOR_MAX = 8 * 1024;
const TEXT_MIME = new Set(["application/json", "text/csv", "text/markdown"]);
const EXPORTS = new Map<string, Set<string>>([
  ["application/vnd.google-apps.document", new Set(["text/plain", "application/pdf"])],
  [
    "application/vnd.google-apps.spreadsheet",
    new Set([
      "application/pdf",
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    ]),
  ],
  [
    "application/vnd.google-apps.presentation",
    new Set([
      "application/vnd.openxmlformats-officedocument.presentationml.presentation",
      "application/pdf",
    ]),
  ],
]);
const FILE_CAPABILITIES = [
  "canAddChildren",
  "canComment",
  "canCopy",
  "canDelete",
  "canDownload",
  "canEdit",
  "canListChildren",
  "canModifyContent",
  "canMoveItemIntoTeamDrive",
  "canMoveChildrenOutOfTeamDrive",
  "canMoveItemWithinTeamDrive",
  "canReadRevisions",
  "canRename",
  "canShare",
  "canTrash",
  "canUntrash",
] as const;

const connectionId = { type: "string" as const, minLength: 1, maxLength: 256 };
const fileId = { type: "string" as const, minLength: 1, maxLength: 256 };
const parentId = { type: "string" as const, minLength: 1, maxLength: 256 };
const name = { type: "string" as const, minLength: 1, maxLength: 255 };
const contentRef = { type: "string" as const, minLength: 1, maxLength: 512 };
const fileSchema = {
  type: "object" as const,
  properties: {
    id: { type: "string" as const },
    name: { type: "string" as const },
    mimeType: { type: "string" as const },
    parents: { type: "array" as const, items: { type: "string" as const } },
    size: { type: "string" as const },
    modifiedTime: { type: "string" as const },
    version: { type: "string" as const },
    trashed: { type: "boolean" as const },
    capabilities: {
      type: "object" as const,
      properties: Object.fromEntries(
        FILE_CAPABILITIES.map((key) => [key, { type: "boolean" as const }]),
      ),
      required: [],
      additionalProperties: false as const,
    },
    webViewLink: { type: "string" as const },
    shortcutDetails: {
      type: "object" as const,
      properties: {
        targetId: { type: "string" as const },
        targetMimeType: { type: "string" as const },
      },
      required: ["targetId"],
      additionalProperties: false as const,
    },
  },
  required: ["id", "name", "mimeType"],
  additionalProperties: false as const,
};
const listSchema = {
  type: "object" as const,
  properties: {
    files: { type: "array" as const, items: fileSchema },
    nextCursor: { type: "string" as const, maxLength: CURSOR_MAX },
    truncated: { type: "boolean" as const },
    coverage: {
      type: "object" as const,
      properties: {
        complete: { type: "boolean" as const },
        limitations: { type: "array" as const, items: { type: "string" as const } },
      },
      required: ["complete", "limitations"],
      additionalProperties: false as const,
    },
  },
  required: ["files", "truncated", "coverage"],
  additionalProperties: false as const,
};
const writeSchema = {
  type: "object" as const,
  properties: { file: fileSchema },
  required: ["file"],
  additionalProperties: false as const,
};

type File = {
  id: string;
  name: string;
  mimeType: string;
  parents?: string[];
  size?: string;
  modifiedTime?: string;
  version?: string;
  trashed?: boolean;
  capabilities?: Record<string, boolean>;
  webViewLink?: string;
  shortcutDetails?: { targetId: string; targetMimeType?: string };
};

export interface DriveDownloadRequest {
  filename: string;
  mimeType: string;
  bytes: Uint8Array;
  file: AppsJson;
}
export interface DriveContentRef {
  bytes?: Uint8Array;
  content?: string;
  mimeType?: string;
  truncated?: boolean;
  connectionId?: string;
  epoch?: string;
}
export interface GoogleDriveConnectorOptions {
  request?: typeof fetch;
  now?: () => number;
  random?: () => number;
  sleep?: (milliseconds: number, signal: AbortSignal) => Promise<void>;
  timeoutMs?: number;
  download?: (input: DriveDownloadRequest) => Promise<boolean>;
  resolveContentRef?: (
    ref: string,
    context: AppsConnectorContext,
    options: { metadataOnly: boolean },
  ) => Promise<DriveContentRef>;
}

function error(code: string, message: string, status?: number): Error & { code: string } {
  const result = Object.assign(new Error(`${code}: ${message}`), { code });
  if (status !== undefined) Object.assign(result, { status });
  return result;
}
function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function args(value: AppsJson): Record<string, AppsJson> {
  if (!record(value)) throw error("invalid_args", "Apps 参数必须是 object");
  return value as Record<string, AppsJson>;
}
function required(value: Record<string, AppsJson>, key: string): AppsJson {
  const result = value[key];
  if (result === undefined) throw error("invalid_args", `${key} is required`);
  return result;
}

const DRIVE_RETRY_REASONS = new Set(["backendError", "rateLimitExceeded", "userRateLimitExceeded"]);

function driveErrorFromResponse(
  status: number,
  body: unknown,
): Error & { code: string; status: number } {
  const providerError = record(body) && record(body.error) ? body.error : null;
  const reason =
    providerError && Array.isArray(providerError.errors) && record(providerError.errors[0])
      ? providerError.errors[0].reason
      : undefined;
  const providerStatus = providerError?.status;
  const code =
    status === 401
      ? "auth_required"
      : status === 403
        ? DRIVE_RETRY_REASONS.has(String(reason)) || providerStatus === "RESOURCE_EXHAUSTED"
          ? "rate_limited"
          : "permission_denied"
        : status === 404
          ? "not_found"
          : status === 409
            ? "conflict"
            : status === 408 || status === 429
              ? "rate_limited"
              : status >= 500 && status <= 599
                ? "network_error"
                : "provider_error";
  return error(code, `Google Drive request failed: ${status}`, status) as Error & {
    code: string;
    status: number;
  };
}

function retryAfterMilliseconds(headers: Headers, now: number): number | undefined {
  const value = headers.get("retry-after")?.trim();
  if (!value) return undefined;
  if (/^\d+(?:\.\d+)?$/u.test(value)) return Math.max(0, Math.round(Number(value) * 1_000));
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? Math.max(0, timestamp - now) : undefined;
}

function driveRequestHeaders(
  supplied: Record<string, string> | undefined,
  token: string,
): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(supplied ?? {})) {
    if (!DRIVE_REQUEST_HEADERS.has(name.toLowerCase()) || /[\r\n]/u.test(value))
      throw error("invalid_request", `Google Drive header ${name} is not supported`);
    headers[name] = value;
  }
  headers.Authorization = `Bearer ${token}`;
  return headers;
}

function abortableDelay(milliseconds: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.reject(error("aborted", "Google Drive request was cancelled"));
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, milliseconds);
    const onAbort = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      reject(error("aborted", "Google Drive request was cancelled"));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    if (signal.aborted) onAbort();
  });
}

async function readResponseBytes(response: Response, maxBytes?: number): Promise<Uint8Array> {
  const contentLength = Number(response.headers.get("content-length") ?? "");
  if (maxBytes !== undefined && Number.isFinite(contentLength) && contentLength > maxBytes)
    throw error("too_large", "Google Drive 响应超出大小限制");

  const reader = response.body?.getReader();
  if (!reader) {
    const data = new Uint8Array(await response.arrayBuffer());
    if (maxBytes !== undefined && data.byteLength > maxBytes)
      throw error("too_large", "Google Drive 响应超出大小限制");
    return data;
  }

  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (maxBytes !== undefined && total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw error("too_large", "Google Drive 响应超出大小限制");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}
function bytes(value: string): Uint8Array {
  return new TextEncoder().encode(value);
}
function clone<T>(value: T): T {
  return typeof structuredClone === "function"
    ? structuredClone(value)
    : (JSON.parse(JSON.stringify(value)) as T);
}
function resource(
  kind: "file" | "folder",
  id: string,
  context: AppsConnectorContext,
): AppsResourceRef {
  return { appId: "google-drive", connectionId: context.connection.id, kind, id };
}
function escaped(value: string): string {
  return value.replaceAll("\\", "\\\\").replaceAll("'", "\\'");
}
function jsonIdentity(value: unknown): string {
  return JSON.stringify(value, (_key, item) =>
    item && typeof item === "object" && !Array.isArray(item)
      ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b)))
      : item,
  );
}
function normalizeName(value: unknown): string {
  const result = typeof value === "string" ? value.trim() : "";
  if (!result || [...result].length > 255)
    throw error("invalid_args", "Drive 文件名必须为 1 到 255 个字符");
  return result;
}
function normalizeFile(value: unknown): File {
  if (!record(value) || typeof value.id !== "string" || !value.id)
    throw error("network_error", "Google Drive 返回了无效文件元数据");
  const file: File = {
    id: value.id.slice(0, 256),
    name:
      typeof value.name === "string" && value.name
        ? value.name.slice(0, 255)
        : value.id.slice(0, 255),
    mimeType:
      typeof value.mimeType === "string" && value.mimeType
        ? value.mimeType.slice(0, 256)
        : "application/octet-stream",
  };
  if (Array.isArray(value.parents))
    file.parents = value.parents
      .filter((item): item is string => typeof item === "string")
      .map((item) => item.slice(0, 256));
  for (const key of ["size", "modifiedTime", "version"] as const)
    if (typeof value[key] === "string" && value[key]) file[key] = value[key].slice(0, 64);
  if (typeof value.trashed === "boolean") file.trashed = value.trashed;
  if (record(value.capabilities)) {
    const capabilities: Record<string, boolean> = {};
    for (const key of FILE_CAPABILITIES)
      if (typeof value.capabilities[key] === "boolean")
        capabilities[key] = value.capabilities[key] as boolean;
    if (Object.keys(capabilities).length) file.capabilities = capabilities;
  }
  if (typeof value.webViewLink === "string") {
    try {
      const url = new URL(value.webViewLink);
      if (
        url.protocol === "https:" &&
        ["drive.google.com", "docs.google.com"].includes(url.hostname)
      )
        file.webViewLink = url.toString().slice(0, 2048);
    } catch {}
  }
  if (record(value.shortcutDetails) && typeof value.shortcutDetails.targetId === "string")
    file.shortcutDetails = {
      targetId: value.shortcutDetails.targetId.slice(0, 256),
      ...(typeof value.shortcutDetails.targetMimeType === "string"
        ? { targetMimeType: value.shortcutDetails.targetMimeType.slice(0, 256) }
        : {}),
    };
  return file;
}
function snapshot(file: File): AppsJson {
  return {
    id: file.id,
    name: file.name,
    mimeType: file.mimeType,
    parents: file.parents ?? [],
    version: file.version ?? "",
    modifiedTime: file.modifiedTime ?? "",
    trashed: file.trashed === true,
  };
}
function asFile(value: AppsJson): File {
  return normalizeFile(value);
}
function capability(file: File, key: string): void {
  if (file.capabilities?.[key] === false)
    throw error("permission_denied", `当前文件不具备 ${key} 能力`);
}
function writable(file: File): void {
  if (file.shortcutDetails) throw error("unsupported_operation", "Shortcut 不能作为写操作目标");
}
function compare(expected: File, current: File, parentCheck = false, trashCheck = false): void {
  if (expected.version && current.version && expected.version !== current.version)
    throw error("conflict", "Drive 目标状态发生变化，请重新准备");
  if (
    expected.modifiedTime &&
    current.modifiedTime &&
    expected.modifiedTime !== current.modifiedTime
  )
    throw error("conflict", "Drive 目标状态发生变化，请重新准备");
  if (parentCheck && jsonIdentity(expected.parents ?? []) !== jsonIdentity(current.parents ?? []))
    throw error("conflict", "Drive 目标父目录已变化，请重新准备");
  if (trashCheck && expected.trashed !== current.trashed)
    throw error("conflict", "Drive 回收站状态已变化，请重新准备");
}
function decode(bytesValue: Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytesValue);
  } catch {
    throw error("unsupported_file_type", "文件不是有效的 UTF-8 文本");
  }
}
function truncate(
  bytesValue: Uint8Array,
  limit: number,
): { content: string; bytes: number; truncated: boolean } {
  let end = Math.min(bytesValue.byteLength, limit);
  while (end >= 0) {
    try {
      const content = decode(bytesValue.slice(0, end));
      return { content, bytes: bytes(content).byteLength, truncated: end < bytesValue.byteLength };
    } catch {
      end -= 1;
    }
  }
  throw error("unsupported_file_type", "文件不是有效的 UTF-8 文本");
}
function toBytes(value: unknown): Uint8Array {
  if (value instanceof Uint8Array) return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (typeof value === "string") return bytes(value);
  throw error("invalid_content_ref", "内容引用不是文本或字节");
}
function safeFilename(nameValue: string, mimeType: string): string {
  const clean =
    [...nameValue.replace(/[\\/:*?"<>|]/gu, "_")]
      .map((character) => ((character.codePointAt(0) ?? 0) <= 0x1f ? "_" : character))
      .join("")
      .trim() || "download";
  const suffix: Record<string, string> = {
    "application/pdf": ".pdf",
    "text/plain": ".txt",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": ".xlsx",
    "application/vnd.openxmlformats-officedocument.presentationml.presentation": ".pptx",
  };
  const ext = suffix[mimeType] ?? "";
  return ext && !clean.toLowerCase().endsWith(ext) ? `${clean}${ext}` : clean;
}
function encodeCursor(value: AppsJson): string {
  const cursor = `wa-drive-v1.${encodeURIComponent(JSON.stringify(value))}`;
  if (bytes(cursor).byteLength > CURSOR_MAX)
    throw error("too_large", "Drive 分页 cursor 超出大小限制");
  return cursor;
}
function decodeCursor(value: unknown, expected: Record<string, string>): string {
  if (
    typeof value !== "string" ||
    !value.startsWith("wa-drive-v1.") ||
    bytes(value).byteLength > CURSOR_MAX
  )
    throw error("invalid_cursor", "Drive 分页 cursor 无效");
  let decoded: unknown;
  try {
    decoded = JSON.parse(decodeURIComponent(value.slice("wa-drive-v1.".length)));
  } catch {
    throw error("invalid_cursor", "Drive 分页 cursor 无效");
  }
  if (
    !record(decoded) ||
    Object.entries(expected).some(([key, item]) => decoded[key] !== item) ||
    typeof decoded.pageToken !== "string" ||
    !decoded.pageToken
  )
    throw error("invalid_cursor", "Drive 分页 cursor 与当前连接或查询不匹配");
  return decoded.pageToken;
}

async function digest(value: Uint8Array): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", value as unknown as BufferSource);
  return [...new Uint8Array(hash)].map((item) => item.toString(16).padStart(2, "0")).join("");
}
async function content(
  options: GoogleDriveConnectorOptions,
  ref: string,
  context: AppsConnectorContext,
): Promise<{ bytes: Uint8Array; mimeType: string }> {
  if (!options.resolveContentRef) throw error("unsupported_operation", "当前宿主不支持内容引用");
  const resolved = await options.resolveContentRef(ref, context, { metadataOnly: false });
  if (resolved.connectionId && resolved.connectionId !== context.connection.id)
    throw error("connection_changed", "内容引用不属于当前连接");
  if (
    resolved.epoch &&
    resolved.epoch !== (context.connection.epoch ?? `summary:${context.connection.id}`)
  )
    throw error("connection_changed", "内容引用授权已变化");
  if (resolved.truncated) throw error("too_large", "内容引用已截断，不能用于写入");
  const value = toBytes(resolved.bytes ?? resolved.content);
  if (value.byteLength > DOWNLOAD_MAX) throw error("too_large", "内容引用超过 10 MiB 限制");
  return { bytes: value, mimeType: resolved.mimeType || "text/plain" };
}

function reconcileExpected(record: AppsOperationRecord): Record<string, AppsJson> {
  if (
    record.reconcileData &&
    record.reconcileData !== null &&
    typeof record.reconcileData === "object" &&
    !Array.isArray(record.reconcileData)
  ) {
    const value = record.reconcileData as Record<string, AppsJson>;
    if (Object.hasOwn(value, "expected"))
      return value.expected === undefined ? {} : args(value.expected);
  }
  return record.reconcileData &&
    typeof record.reconcileData === "object" &&
    !Array.isArray(record.reconcileData)
    ? (record.reconcileData as Record<string, AppsJson>)
    : {};
}

async function reconcileFileMutation(
  opRecord: AppsOperationRecord,
  context: AppsConnectorContext,
  getFile: (input: Record<string, AppsJson>, context: AppsConnectorContext) => Promise<File>,
  check: (file: File, expected: Record<string, AppsJson>) => boolean,
): Promise<{
  state: "observed_applied" | "observed_not_applied" | "inconclusive";
  resources?: AppsResourceRef[];
  reason?: string;
}> {
  const expected = reconcileExpected(opRecord);
  const fileValue = expected.file;
  if (!fileValue || typeof fileValue !== "object" || Array.isArray(fileValue))
    return { state: "inconclusive", reason: "缺少核实目标" };
  const fileId =
    typeof (fileValue as Record<string, AppsJson>).id === "string"
      ? String((fileValue as Record<string, AppsJson>).id)
      : "";
  if (!fileId) return { state: "inconclusive", reason: "缺少核实目标" };
  try {
    const file = await getFile({ fileId }, context);
    return check(file, expected)
      ? { state: "observed_applied", resources: [resource("file", file.id, context)] }
      : { state: "observed_not_applied", resources: [resource("file", file.id, context)] };
  } catch (caught) {
    const code =
      caught && typeof caught === "object" && "code" in caught ? String(caught.code) : "";
    return {
      state: "inconclusive",
      reason: code === "connection_changed" ? "连接已变化" : "外部状态无法确认",
    };
  }
}

async function reconcileCreatedFile(
  opRecord: AppsOperationRecord,
  context: AppsConnectorContext,
  driveRequest: (
    context: AppsConnectorContext,
    input: {
      path: string;
      query?: Record<string, string | undefined>;
      response: "json" | "bytes";
      maxBytes?: number;
    },
  ) => Promise<unknown>,
): Promise<{
  state: "observed_applied" | "inconclusive";
  resources?: AppsResourceRef[];
  reason?: string;
}> {
  const expected = reconcileExpected(opRecord);
  const operationId = typeof expected.operationId === "string" ? expected.operationId : "";
  if (!operationId) return { state: "inconclusive", reason: "缺少创建核实标记" };
  try {
    const value = await driveRequest(context, {
      path: "/files",
      query: {
        q: `trashed = false and appProperties has { key='webAssistOperationId' and value='${escaped(operationId)}' }`,
        pageSize: "100",
        fields: `files(${META_FIELDS})`,
      },
      response: "json",
    });
    if (!record(value) || !Array.isArray(value.files) || value.files.length !== 1)
      return { state: "inconclusive", reason: "创建结果不是唯一匹配" };
    const file = normalizeFile(value.files[0]);
    if (
      (typeof expected.name === "string" && file.name !== expected.name) ||
      (typeof expected.mimeType === "string" && file.mimeType !== expected.mimeType)
    )
      return { state: "inconclusive", reason: "匹配文件属性不一致" };
    if (
      typeof expected.parentId === "string" &&
      expected.parentId &&
      !(file.parents ?? []).includes(expected.parentId)
    )
      return { state: "inconclusive", reason: "匹配文件父目录不一致" };
    return { state: "observed_applied", resources: [resource("file", file.id, context)] };
  } catch (caught) {
    const code =
      caught && typeof caught === "object" && "code" in caught ? String(caught.code) : "";
    return {
      state: "inconclusive",
      reason: code === "connection_changed" ? "连接已变化" : "外部状态无法确认",
    };
  }
}

/** Built-in Google Drive connector. It accepts only provider IDs and bounded content references. */
export function createGoogleDriveConnector(
  connections: AppsConnectionStore,
  options: GoogleDriveConnectorOptions = {},
): AppsConnector {
  const request = options.request ?? fetch;
  const now = options.now ?? Date.now;
  const random = options.random ?? Math.random;
  const sleep = options.sleep ?? abortableDelay;
  const requestedTimeoutMs = options.timeoutMs ?? 30_000;
  const timeoutMs = Number.isFinite(requestedTimeoutMs)
    ? Math.max(100, Math.min(60_000, requestedTimeoutMs))
    : 30_000;
  async function driveRequest(
    context: AppsConnectorContext,
    input: {
      method?: string;
      path: string;
      query?: Record<string, string | undefined>;
      headers?: Record<string, string>;
      body?: BodyInit;
      response: "json" | "bytes";
      maxBytes?: number;
    },
  ): Promise<unknown> {
    const method = String(input.method ?? "GET").toUpperCase();
    const retryableRead = method === "GET";
    const startedAt = now();
    let transientRetries = 0;
    for (;;) {
      if (context.signal.aborted) throw error("aborted", "Google Drive request was cancelled");
      let response: Response;
      let cleanupRequest: () => void = () => undefined;
      try {
        response = await connections.withConnectionToken(
          context.connection.id,
          async (token) => {
            const url = new URL(`${API_ROOT}${input.path}`);
            for (const [key, value] of Object.entries(input.query ?? {}))
              if (value !== undefined && value !== "") url.searchParams.set(key, value);
            const controller = new AbortController();
            let timedOut = false;
            const abortFromContext = () => controller.abort();
            context.signal.addEventListener("abort", abortFromContext, { once: true });
            if (context.signal.aborted) abortFromContext();
            const timer = setTimeout(() => {
              timedOut = true;
              controller.abort();
            }, timeoutMs);
            const cleanup = () => {
              clearTimeout(timer);
              context.signal.removeEventListener("abort", abortFromContext);
            };
            cleanupRequest = cleanup;
            let response: Response;
            try {
              response = await request(url.toString(), {
                method,
                credentials: "omit",
                redirect: "error",
                headers: driveRequestHeaders(input.headers, token),
                ...(input.body === undefined ? {} : { body: input.body }),
                signal: controller.signal,
              });
            } catch (cause) {
              cleanup();
              if (timedOut) throw error("timeout", "Google Drive request timed out");
              throw cause;
            }
            if (
              response.redirected ||
              (response.url !== "" && new URL(response.url).origin !== new URL(API_ROOT).origin)
            )
              throw error(
                "unsafe_redirect",
                "Google Drive request refused a cross-origin redirect",
              );
            if (response.status === 401) {
              const text = await response
                .clone()
                .text()
                .catch(() => "");
              let body: unknown;
              try {
                body = text ? JSON.parse(text) : undefined;
              } catch {
                body = undefined;
              }
              cleanup();
              throw driveErrorFromResponse(response.status, body);
            }
            return response;
          },
          { retryOnAuth: retryableRead },
        );
      } catch (cause) {
        cleanupRequest();
        if (context.signal.aborted) throw error("aborted", "Google Drive request was cancelled");
        if (
          record(cause) &&
          typeof cause.code === "string" &&
          !["network_error", "timeout"].includes(cause.code)
        )
          throw cause;
        if (!retryableRead || transientRetries >= 2)
          throw error("network_error", "Google Drive network request failed");
        const jitter = Math.max(0, Math.min(1, Number(random()) || 0));
        const delay = Math.min(5_000, 500 * 2 ** transientRetries) * jitter;
        if (now() - startedAt + delay >= 60_000)
          throw error("network_error", "Google Drive network request failed");
        transientRetries += 1;
        await sleep(delay, context.signal);
        continue;
      }

      try {
        if (
          response.redirected ||
          (response.url !== "" && new URL(response.url).origin !== new URL(API_ROOT).origin)
        )
          throw error("unsafe_redirect", "Google Drive request refused a cross-origin redirect");
        if (!response.ok) {
          let body: unknown;
          const text = await response.text().catch(() => "");
          try {
            body = text ? JSON.parse(text) : undefined;
          } catch {
            body = undefined;
          }
          const failure = driveErrorFromResponse(response.status, body);
          const retryable =
            failure.code === "network_error" ||
            failure.code === "rate_limited" ||
            [408, 429, 500, 502, 503, 504].includes(response.status);
          if (!retryableRead || !retryable || transientRetries >= 2) throw failure;
          const retryAfter = retryAfterMilliseconds(response.headers, now());
          const jitter = Math.max(0, Math.min(1, Number(random()) || 0));
          const delay = retryAfter ?? Math.min(5_000, 500 * 2 ** transientRetries) * jitter;
          if (now() - startedAt + delay >= 60_000) throw failure;
          transientRetries += 1;
          await sleep(delay, context.signal);
          continue;
        }
        if (response.status === 204) return null;
        if (input.response === "bytes") return await readResponseBytes(response, input.maxBytes);
        try {
          return await response.json();
        } catch {
          throw error("network_error", "Google Drive JSON response is invalid");
        }
      } catch (cause) {
        if (context.signal.aborted) throw error("aborted", "Google Drive request was cancelled");
        if (
          record(cause) &&
          typeof cause.code === "string" &&
          !["network_error", "timeout"].includes(cause.code)
        )
          throw cause;
        if (!retryableRead || transientRetries >= 2)
          throw error("network_error", "Google Drive network request failed");
        const jitter = Math.max(0, Math.min(1, Number(random()) || 0));
        const delay = Math.min(5_000, 500 * 2 ** transientRetries) * jitter;
        if (now() - startedAt + delay >= 60_000)
          throw error("network_error", "Google Drive network request failed");
        transientRetries += 1;
        await sleep(delay, context.signal);
      } finally {
        cleanupRequest();
      }
    }
  }
  async function getFile(
    input: Record<string, AppsJson>,
    context: AppsConnectorContext,
  ): Promise<File> {
    return normalizeFile(
      await driveRequest(context, {
        path: `/files/${encodeURIComponent(String(input.fileId))}`,
        query: { fields: META_FIELDS },
        response: "json",
      }),
    );
  }
  async function assertParentFolder(
    parentId: string,
    context: AppsConnectorContext,
  ): Promise<File | null> {
    if (!parentId) return null;
    const parent = await getFile({ fileId: parentId }, context);
    if (parent.mimeType !== "application/vnd.google-apps.folder")
      throw error("invalid_target", "目标 parentId 不是文件夹");
    capability(parent, "canAddChildren");
    return parent;
  }
  async function assertNoFolderCycle(
    file: File,
    parentId: string,
    context: AppsConnectorContext,
  ): Promise<void> {
    if (file.mimeType !== "application/vnd.google-apps.folder") return;
    if (file.id === parentId) throw error("unsupported_operation", "文件夹不能移动到自身");
    const visited = new Set<string>();
    let currentId = parentId;
    for (let depth = 0; currentId && depth < 100; depth += 1) {
      if (currentId === file.id)
        throw error("unsupported_operation", "文件夹不能移动到自己的子孙目录");
      if (visited.has(currentId))
        throw error("unsupported_operation", "目标文件夹祖先关系无法确认");
      visited.add(currentId);
      const ancestor = await getFile({ fileId: currentId }, context);
      if (ancestor.mimeType !== "application/vnd.google-apps.folder")
        throw error("invalid_target", "目标 parentId 不是文件夹");
      currentId = ancestor.parents?.[0] ?? "";
    }
    if (currentId) throw error("unsupported_operation", "文件夹祖先层级超过安全上限");
  }
  async function getContent(
    file: File,
    context: AppsConnectorContext,
    exportMime = "",
  ): Promise<Uint8Array> {
    if (file.shortcutDetails) throw error("unsupported_operation", "Shortcut 不能自动读取目标内容");
    const exportTypes = EXPORTS.get(file.mimeType);
    if (exportMime) {
      if (!exportTypes?.has(exportMime))
        throw error("unsupported_file_type", "当前 Google 文件类型不支持该导出格式");
      return (await driveRequest(context, {
        path: `/files/${encodeURIComponent(file.id)}/export`,
        query: { mimeType: exportMime },
        response: "bytes",
        maxBytes: DOWNLOAD_MAX,
      })) as Uint8Array;
    }
    if (exportTypes)
      return (await driveRequest(context, {
        path: `/files/${encodeURIComponent(file.id)}/export`,
        query: { mimeType: "text/plain" },
        response: "bytes",
        maxBytes: READ_MAX,
      })) as Uint8Array;
    if (
      file.mimeType.startsWith("text/") ||
      TEXT_MIME.has(file.mimeType) ||
      file.mimeType === "application/octet-stream"
    )
      return (await driveRequest(context, {
        path: `/files/${encodeURIComponent(file.id)}`,
        query: { alt: "media" },
        response: "bytes",
        maxBytes: DOWNLOAD_MAX,
      })) as Uint8Array;
    throw error("unsupported_file_type", "当前文件不是受支持的文本类型");
  }
  async function textForUpdate(
    file: File,
    context: AppsConnectorContext,
  ): Promise<{ bytes: Uint8Array; hash: string }> {
    if (!(file.mimeType.startsWith("text/") || file.mimeType === "application/json"))
      throw error("unsupported_file_type", "只有普通 UTF-8 文本或 JSON 文件支持此操作");
    const value = await getContent(file, context);
    if (value.byteLength > 1024 * 1024) throw error("too_large", "文本文件超过 1 MiB 修改限制");
    const text = decode(value);
    if (file.mimeType === "application/json") {
      try {
        JSON.parse(text);
      } catch {
        throw error("unsupported_file_type", "原文件不是有效 JSON");
      }
    }
    return { bytes: value, hash: await digest(value) };
  }
  function listArgs(input: Record<string, AppsJson>, search: boolean) {
    const query = search ? String(input.query ?? "").trim() : "";
    if (search && !query) throw error("invalid_args", "搜索关键词不能为空");
    const parent = input.parentId === undefined ? "" : String(input.parentId);
    const mime = input.mimeType === undefined ? "" : String(input.mimeType);
    const size = input.pageSize === undefined ? 50 : Number(input.pageSize);
    if (!Number.isSafeInteger(size) || size < 1 || size > 100)
      throw error("invalid_args", "pageSize 必须在 1 到 100 之间");
    const trashed = input.trashed === true;
    return {
      query,
      parent,
      mime,
      size,
      trashed,
      cursor: typeof input.cursor === "string" ? input.cursor : undefined,
      key: jsonIdentity({ search, query, parent, mime, trashed, size }),
    };
  }
  async function listFiles(
    input: Record<string, AppsJson>,
    context: AppsConnectorContext,
    search: boolean,
  ): Promise<AppsJson> {
    const normalized = listArgs(input, search);
    const expected = {
      connectionId: context.connection.id,
      epoch: String(context.connection.epoch ?? `summary:${context.connection.id}`),
      queryKey: normalized.key,
    };
    const pageToken = normalized.cursor ? decodeCursor(normalized.cursor, expected) : undefined;
    const clauses = [`trashed = ${normalized.trashed ? "true" : "false"}`];
    if (search) clauses.push(`name contains '${escaped(normalized.query)}'`);
    if (normalized.parent) clauses.push(`'${escaped(normalized.parent)}' in parents`);
    if (normalized.mime) clauses.push(`mimeType = '${escaped(normalized.mime)}'`);
    const response = await driveRequest(context, {
      path: "/files",
      query: {
        q: clauses.join(" and "),
        pageSize: String(normalized.size),
        fields: `nextPageToken,incompleteSearch,files(${META_FIELDS})`,
        ...(pageToken ? { pageToken } : {}),
        ...(search ? {} : { orderBy: "folder,name" }),
      },
      response: "json",
    });
    if (!record(response) || !Array.isArray(response.files))
      throw error("network_error", "Google Drive 列表响应格式无效");
    const files = response.files.map(normalizeFile);
    const next =
      typeof response.nextPageToken === "string" && response.nextPageToken
        ? response.nextPageToken
        : "";
    return {
      files: files as unknown as AppsJson,
      ...(next ? { nextCursor: encodeCursor({ ...expected, pageToken: next }) } : {}),
      truncated: Boolean(next),
      coverage: {
        complete: response.incompleteSearch !== true,
        limitations: response.incompleteSearch === true ? ["incomplete_search"] : [],
      },
    };
  }
  function prepare(
    value: AppsJson,
    summary: string,
    targets: AppsResourceRef[] = [],
    expected: AppsJson = null,
  ): AppsPreparedChange {
    return { args: value, targets, expected, summary };
  }
  function read(
    config: Omit<AppsOperationDescriptor, "appId" | "prepare" | "execute" | "reconcile">,
    execute: (
      change: AppsPreparedChange,
      context: AppsConnectorContext,
    ) => Promise<AppsConnectorResult>,
  ): AppsOperationDescriptor {
    return {
      appId: "google-drive",
      ...config,
      prepare: async (value) => prepare(value, config.title),
      execute,
      reconcile: async () => ({ state: "inconclusive", reason: "read operation" }),
    };
  }
  async function mutate(
    change: AppsPreparedChange,
    context: AppsConnectorContext,
    body: Record<string, unknown>,
    requiredCapability: string,
    check: { parents?: boolean; trashed?: boolean } = {},
  ): Promise<AppsConnectorResult> {
    const input = args(change.args);
    const expected = args(change.expected);
    const current = await getFile(input, context);
    compare(asFile(required(expected, "file")), current, check.parents, check.trashed);
    writable(current);
    capability(current, requiredCapability);
    const value = await driveRequest(context, {
      method: "PATCH",
      path: `/files/${encodeURIComponent(current.id)}`,
      query: { fields: META_FIELDS },
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ...body,
        appProperties: { webAssistOperationId: context.operationId },
      }),
      response: "json",
    });
    const file = normalizeFile(value);
    return {
      data: { file },
      resources: [resource("file", file.id, context)],
      verification: "provider_response",
    };
  }
  function mutation(
    config: Omit<
      AppsOperationDescriptor,
      | "appId"
      | "requiredCapabilities"
      | "effect"
      | "replay"
      | "timeoutMs"
      | "resourceScope"
      | "reconcile"
      | "outputSchema"
    > & {
      prepare: AppsOperationDescriptor["prepare"];
      execute: AppsOperationDescriptor["execute"];
      resourceScope?: "file" | "folder";
      effect?: "write" | "trash" | "restore";
      reconcile?: AppsOperationDescriptor["reconcile"];
    },
  ): AppsOperationDescriptor {
    return {
      appId: "google-drive",
      ...config,
      outputSchema: writeSchema,
      requiredCapabilities: ["drive.all_files"],
      effect: config.effect ?? "write",
      replay: "reconcile_only",
      timeoutMs: 60_000,
      resourceScope: config.resourceScope ?? "file",
      reconcile:
        config.reconcile ?? (async () => ({ state: "inconclusive", reason: "write operation" })),
    };
  }
  const operations: AppsOperationDescriptor[] = [
    read(
      {
        id: "drive.files.search",
        toolName: "drive_files_search",
        title: "Search Drive files",
        description: "Search Drive files by literal name",
        inputSchema: {
          type: "object",
          properties: {
            connectionId,
            query: { type: "string", minLength: 1, maxLength: 256 },
            parentId,
            mimeType: { type: "string", minLength: 1, maxLength: 256 },
            cursor: { type: "string", maxLength: CURSOR_MAX },
            pageSize: { type: "integer", minimum: 1, maximum: 100 },
          },
          required: ["connectionId", "query"],
          additionalProperties: false,
        },
        outputSchema: listSchema,
        requiredCapabilities: ["drive.all_files"],
        effect: "read",
        replay: "safe_read",
        timeoutMs: 60_000,
        resourceScope: "folder",
      },
      async (change, context) => ({
        data: await listFiles(args(change.args), context, true),
        resources: [],
        verification: "provider_response",
      }),
    ),
    read(
      {
        id: "drive.files.list",
        toolName: "drive_files_list",
        title: "List Drive files",
        description: "List files in a Drive folder",
        inputSchema: {
          type: "object",
          properties: {
            connectionId,
            parentId,
            trashed: { type: "boolean" },
            cursor: { type: "string", maxLength: CURSOR_MAX },
            pageSize: { type: "integer", minimum: 1, maximum: 100 },
          },
          required: ["connectionId"],
          additionalProperties: false,
        },
        outputSchema: listSchema,
        requiredCapabilities: ["drive.all_files"],
        effect: "read",
        replay: "safe_read",
        timeoutMs: 60_000,
        resourceScope: "folder",
      },
      async (change, context) => ({
        data: await listFiles(args(change.args), context, false),
        resources: [],
        verification: "provider_response",
      }),
    ),
    read(
      {
        id: "drive.files.get",
        toolName: "drive_files_get",
        title: "Get Drive file",
        description: "Read Drive file metadata",
        inputSchema: {
          type: "object",
          properties: { connectionId, fileId },
          required: ["connectionId", "fileId"],
          additionalProperties: false,
        },
        outputSchema: {
          type: "object",
          properties: { file: fileSchema },
          required: ["file"],
          additionalProperties: false,
        },
        requiredCapabilities: ["drive.all_files"],
        effect: "read",
        replay: "safe_read",
        timeoutMs: 60_000,
        resourceScope: "file",
      },
      async (change, context) => {
        const file = await getFile(args(change.args), context);
        return {
          data: { file },
          resources: [resource("file", file.id, context)],
          verification: "provider_response",
        };
      },
    ),
    read(
      {
        id: "drive.files.read",
        toolName: "drive_files_read",
        title: "Read Drive text",
        description: "Read bounded text from a Drive file",
        inputSchema: {
          type: "object",
          properties: {
            connectionId,
            fileId,
            maxBytes: { type: "integer", minimum: 1, maximum: READ_MAX },
          },
          required: ["connectionId", "fileId"],
          additionalProperties: false,
        },
        outputSchema: {
          type: "object",
          properties: {
            fileId: { type: "string" },
            mimeType: { type: "string" },
            content: { type: "string" },
            bytes: { type: "integer" },
            truncated: { type: "boolean" },
          },
          required: ["fileId", "mimeType", "content", "bytes", "truncated"],
          additionalProperties: false,
        },
        requiredCapabilities: ["drive.all_files"],
        effect: "read",
        replay: "safe_read",
        timeoutMs: 60_000,
        resourceScope: "file",
      },
      async (change, context) => {
        const input = args(change.args);
        const file = await getFile(input, context);
        const result = truncate(
          await getContent(file, context),
          Number(input.maxBytes ?? READ_DEFAULT),
        );
        return {
          data: { fileId: file.id, mimeType: file.mimeType, ...result },
          resources: [resource("file", file.id, context)],
          verification: "provider_response",
        };
      },
    ),
    {
      appId: "google-drive",
      id: "drive.files.download",
      toolName: "drive_files_download",
      title: "Download Drive file",
      description: "Hand a bounded Drive file download to the browser",
      inputSchema: {
        type: "object",
        properties: {
          connectionId,
          fileId,
          exportMimeType: { type: "string", minLength: 1, maxLength: 256 },
        },
        required: ["connectionId", "fileId"],
        additionalProperties: false,
      },
      outputSchema: {
        type: "object",
        properties: {
          fileId: { type: "string" },
          mimeType: { type: "string" },
          bytes: { type: "integer" },
          handedToBrowser: { type: "boolean" },
        },
        required: ["fileId", "mimeType", "bytes", "handedToBrowser"],
        additionalProperties: false,
      },
      requiredCapabilities: ["drive.all_files"],
      effect: "local_download",
      replay: "safe_read",
      timeoutMs: 60_000,
      resourceScope: "file",
      prepare: async (value) => prepare(value, "Download Drive file"),
      execute: async (change, context) => {
        if (!options.download) throw error("unsupported_operation", "当前宿主不支持浏览器下载交付");
        const input = args(change.args);
        const file = await getFile(input, context);
        const exportMime = typeof input.exportMimeType === "string" ? input.exportMimeType : "";
        const data = await getContent(file, context, exportMime);
        if (data.byteLength > DOWNLOAD_MAX) throw error("too_large", "下载文件超出 10 MiB 限制");
        const mimeType = exportMime || file.mimeType;
        const handedToBrowser = await options.download({
          filename: safeFilename(file.name, mimeType),
          mimeType,
          bytes: data,
          file: clone(file) as unknown as AppsJson,
        });
        return {
          data: { fileId: file.id, mimeType, bytes: data.byteLength, handedToBrowser },
          resources: [resource("file", file.id, context)],
          verification: "provider_response",
        };
      },
      reconcile: async () => ({
        state: "inconclusive",
        reason: "local download has no remote state",
      }),
    },
    {
      appId: "google-drive",
      id: "drive.folders.create",
      toolName: "drive_folders_create",
      title: "Create Drive folder",
      description: "Create a folder in Google Drive",
      inputSchema: {
        type: "object",
        properties: { connectionId, name, parentId },
        required: ["connectionId", "name"],
        additionalProperties: false,
      },
      outputSchema: writeSchema,
      requiredCapabilities: ["drive.all_files"],
      effect: "write",
      replay: "reconcile_only",
      timeoutMs: 60_000,
      prepare: async (value, context) => {
        const input = args(value);
        const folderName = normalizeName(input.name);
        const parent = await assertParentFolder(
          typeof input.parentId === "string" ? input.parentId : "",
          context,
        );
        return prepare(
          { ...input, name: folderName },
          `创建 Drive 文件夹「${folderName}」`,
          parent ? [resource("folder", parent.id, context)] : [],
          {
            operationId: context.operationId,
            name: folderName,
            mimeType: "application/vnd.google-apps.folder",
            parentId: parent?.id ?? "",
          },
        );
      },
      execute: async (change, context) => {
        const input = args(change.args);
        await assertParentFolder(typeof input.parentId === "string" ? input.parentId : "", context);
        const value = await driveRequest(context, {
          method: "POST",
          path: "/files",
          query: { fields: META_FIELDS },
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            name: input.name,
            mimeType: "application/vnd.google-apps.folder",
            ...(input.parentId ? { parents: [input.parentId] } : {}),
            appProperties: { webAssistOperationId: context.operationId },
          }),
          response: "json",
        });
        const file = normalizeFile(value);
        return {
          data: { file },
          resources: [resource("file", file.id, context)],
          verification: "provider_response",
        };
      },
      reconcile: (record, context) => reconcileCreatedFile(record, context, driveRequest),
    },
    {
      appId: "google-drive",
      id: "drive.files.upload",
      toolName: "drive_files_upload",
      title: "Upload to Drive",
      description: "Upload a bounded content reference to Google Drive",
      inputSchema: {
        type: "object",
        properties: {
          connectionId,
          name,
          contentRef,
          mimeType: { type: "string", minLength: 1, maxLength: 256 },
          parentId,
        },
        required: ["connectionId", "name", "contentRef"],
        additionalProperties: false,
      },
      outputSchema: writeSchema,
      requiredCapabilities: ["drive.all_files"],
      effect: "write",
      replay: "reconcile_only",
      timeoutMs: 60_000,
      prepare: async (value, context) => {
        const input = args(value);
        const fileName = normalizeName(required(input, "name"));
        const data = await content(options, String(required(input, "contentRef")), context);
        const parent = await assertParentFolder(
          typeof input.parentId === "string" ? input.parentId : "",
          context,
        );
        if (data.bytes.byteLength > DOWNLOAD_MAX)
          throw error("too_large", "上传内容超过 10 MiB 限制");
        return prepare(
          { ...input, name: fileName },
          `上传「${fileName}」到 Drive`,
          parent ? [resource("folder", parent.id, context)] : [],
          {
            operationId: context.operationId,
            name: fileName,
            mimeType: input.mimeType ?? data.mimeType,
            parentId: parent?.id ?? "",
            size: data.bytes.byteLength,
            contentHash: await digest(data.bytes),
          },
        );
      },
      execute: async (change, context) => {
        const input = args(change.args);
        await assertParentFolder(typeof input.parentId === "string" ? input.parentId : "", context);
        const data = await content(options, String(required(input, "contentRef")), context);
        const expected = args(change.expected);
        if ((await digest(data.bytes)) !== required(expected, "contentHash"))
          throw error("conflict", "上传内容引用已变化，请重新准备");
        const boundary = `wa-drive-${context.operationId.replace(/[^A-Za-z0-9-]/gu, "").slice(0, 48) || "upload"}`;
        const metadata = {
          name: required(input, "name"),
          mimeType: input.mimeType ?? data.mimeType,
          ...(input.parentId ? { parents: [input.parentId] } : {}),
          appProperties: { webAssistOperationId: context.operationId },
        };
        const prefix = bytes(
          `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n--${boundary}\r\nContent-Type: ${metadata.mimeType}\r\n\r\n`,
        );
        const suffix = bytes(`\r\n--${boundary}--\r\n`);
        const body = new Uint8Array(prefix.byteLength + data.bytes.byteLength + suffix.byteLength);
        body.set(prefix);
        body.set(data.bytes, prefix.byteLength);
        body.set(suffix, prefix.byteLength + data.bytes.byteLength);
        const value = await driveRequest(context, {
          method: "POST",
          path: "/files",
          query: { uploadType: "multipart", fields: META_FIELDS },
          headers: { "Content-Type": `multipart/related; boundary=${boundary}` },
          body: body as unknown as BodyInit,
          response: "json",
        });
        const file = normalizeFile(value);
        return {
          data: { file },
          resources: [resource("file", file.id, context)],
          verification: "provider_response",
        };
      },
      reconcile: (record, context) => reconcileCreatedFile(record, context, driveRequest),
    },
  ];
  operations.push(
    mutation({
      id: "drive.files.copy",
      toolName: "drive_files_copy",
      title: "Copy Drive file",
      description: "Copy a Drive file",
      inputSchema: {
        type: "object",
        properties: { connectionId, fileId, name, parentId },
        required: ["connectionId", "fileId"],
        additionalProperties: false,
      },
      prepare: async (value, context) => {
        const input = args(value);
        const file = await getFile(input, context);
        writable(file);
        capability(file, "canCopy");
        const parent = await assertParentFolder(
          typeof input.parentId === "string" ? input.parentId : "",
          context,
        );
        const copyName = input.name === undefined ? file.name : normalizeName(input.name);
        return prepare(
          { ...input, ...(input.name === undefined ? {} : { name: copyName }) },
          `复制 Drive 文件「${file.name}」`,
          [
            resource("file", file.id, context),
            ...(parent ? [resource("folder", parent.id, context)] : []),
          ],
          {
            file: snapshot(file),
            operationId: context.operationId,
            name: copyName,
            parentId: parent?.id ?? "",
            mimeType: file.mimeType,
          },
        );
      },
      execute: async (change, context) => {
        const input = args(change.args);
        const expected = args(change.expected);
        const file = await getFile(input, context);
        compare(asFile(required(expected, "file")), file);
        writable(file);
        capability(file, "canCopy");
        await assertParentFolder(typeof input.parentId === "string" ? input.parentId : "", context);
        const value = await driveRequest(context, {
          method: "POST",
          path: `/files/${encodeURIComponent(file.id)}/copy`,
          query: { fields: META_FIELDS },
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            name: required(expected, "name"),
            ...(input.parentId ? { parents: [input.parentId] } : {}),
            appProperties: { webAssistOperationId: context.operationId },
          }),
          response: "json",
        });
        const copied = normalizeFile(value);
        return {
          data: { file: copied },
          resources: [resource("file", copied.id, context)],
          verification: "provider_response",
        };
      },
      reconcile: (record, context) => reconcileCreatedFile(record, context, driveRequest),
    }),
    mutation({
      id: "drive.files.rename",
      toolName: "drive_files_rename",
      title: "Rename Drive file",
      description: "Rename a Drive file after a version preflight",
      inputSchema: {
        type: "object",
        properties: { connectionId, fileId, name },
        required: ["connectionId", "fileId", "name"],
        additionalProperties: false,
      },
      prepare: async (value, context) => {
        const input = args(value);
        const file = await getFile(input, context);
        writable(file);
        capability(file, "canRename");
        const nextName = normalizeName(required(input, "name"));
        return prepare(
          { ...input, name: nextName },
          `重命名 Drive 文件为「${nextName}」`,
          [resource("file", file.id, context)],
          { file: snapshot(file), desiredName: nextName },
        );
      },
      execute: async (change, context) =>
        mutate(
          change,
          context,
          {
            name: required(args(change.expected), "desiredName"),
            appProperties: { webAssistOperationId: context.operationId },
          },
          "canRename",
        ),
      reconcile: (record, context) =>
        reconcileFileMutation(
          record,
          context,
          getFile,
          (file, expected) => file.name === expected.desiredName,
        ),
    }),
    mutation({
      id: "drive.files.move",
      toolName: "drive_files_move",
      title: "Move Drive file",
      description: "Move a Drive file into another folder",
      inputSchema: {
        type: "object",
        properties: { connectionId, fileId, parentId },
        required: ["connectionId", "fileId", "parentId"],
        additionalProperties: false,
      },
      resourceScope: "folder",
      prepare: async (value, context) => {
        const input = args(value);
        const file = await getFile(input, context);
        writable(file);
        capability(file, "canEdit");
        const targetParent = String(required(input, "parentId"));
        const parent = await assertParentFolder(targetParent, context);
        if (!parent) throw error("invalid_target", "目标 parentId 不能为空");
        await assertNoFolderCycle(file, parent.id, context);
        if ((file.parents ?? []).includes(parent.id))
          throw error("unsupported_operation", "文件已经位于目标文件夹");
        return prepare(
          input,
          `移动 Drive 文件「${file.name}」`,
          [resource("file", file.id, context), resource("folder", parent.id, context)],
          { file: snapshot(file), desiredParents: [parent.id] },
        );
      },
      execute: async (change, context) => {
        const expected = args(change.expected);
        const input = args(change.args);
        const file = await getFile(input, context);
        compare(asFile(required(expected, "file")), file, true);
        writable(file);
        capability(file, "canEdit");
        const targetParent = String((required(expected, "desiredParents") as AppsJson[])[0]);
        const parent = await assertParentFolder(targetParent, context);
        if (!parent) throw error("invalid_target", "目标 parentId 不能为空");
        await assertNoFolderCycle(file, parent.id, context);
        const value = await driveRequest(context, {
          method: "PATCH",
          path: `/files/${encodeURIComponent(file.id)}`,
          query: {
            addParents: targetParent,
            removeParents: (file.parents ?? []).join(","),
            fields: META_FIELDS,
          },
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({}),
          response: "json",
        });
        const moved = normalizeFile(value);
        return {
          data: { file: moved },
          resources: [resource("file", moved.id, context)],
          verification: "provider_response",
        };
      },
      reconcile: (record, context) =>
        reconcileFileMutation(
          record,
          context,
          getFile,
          (file, expected) =>
            jsonIdentity([...(file.parents ?? [])].sort()) ===
            jsonIdentity([...((expected.desiredParents as AppsJson[]) ?? [])].sort()),
        ),
    }),
    mutation({
      id: "drive.files.update_text",
      toolName: "drive_files_update_text",
      title: "Update Drive text",
      description: "Replace a bounded UTF-8 text file after a content preflight",
      inputSchema: {
        type: "object",
        properties: { connectionId, fileId, contentRef },
        required: ["connectionId", "fileId", "contentRef"],
        additionalProperties: false,
      },
      prepare: async (value, context) => {
        const input = args(value);
        const file = await getFile(input, context);
        writable(file);
        capability(file, "canModifyContent");
        const before = await textForUpdate(file, context);
        const next = await content(options, String(required(input, "contentRef")), context);
        if (next.bytes.byteLength > 1024 * 1024)
          throw error("too_large", "文本修改内容超过 1 MiB 限制");
        const nextText = decode(next.bytes);
        if (file.mimeType === "application/json") {
          try {
            JSON.parse(nextText);
          } catch {
            throw error("invalid_content_ref", "JSON 修改内容无效");
          }
        }
        return prepare(
          input,
          `覆盖 Drive 文本文件「${file.name}」`,
          [resource("file", file.id, context)],
          {
            file: snapshot(file),
            contentHash: before.hash,
            nextContentHash: await digest(next.bytes),
          },
        );
      },
      execute: async (change, context) => {
        const input = args(change.args);
        const expected = args(change.expected);
        const file = await getFile(input, context);
        writable(file);
        compare(asFile(required(expected, "file")), file);
        const before = await textForUpdate(file, context);
        if (before.hash !== required(expected, "contentHash"))
          throw error("conflict", "文件正文已变化，请重新准备");
        const next = await content(options, String(required(input, "contentRef")), context);
        if (next.bytes.byteLength > 1024 * 1024)
          throw error("too_large", "文本修改内容超过 1 MiB 限制");
        const nextText = decode(next.bytes);
        if (file.mimeType === "application/json") {
          try {
            JSON.parse(nextText);
          } catch {
            throw error("invalid_content_ref", "JSON 修改内容无效");
          }
        }
        if ((await digest(next.bytes)) !== required(expected, "nextContentHash"))
          throw error("conflict", "待写入内容已变化，请重新准备");
        const value = await driveRequest(context, {
          method: "PATCH",
          path: `/files/${encodeURIComponent(file.id)}`,
          query: { uploadType: "media", fields: META_FIELDS },
          headers: { "Content-Type": file.mimeType },
          body: next.bytes as unknown as BodyInit,
          response: "json",
        });
        const updated = normalizeFile(value);
        return {
          data: { file: updated },
          resources: [resource("file", updated.id, context)],
          verification: "provider_response",
        };
      },
      reconcile: async (record, context) => {
        const expected = reconcileExpected(record);
        const fileValue = expected.file;
        if (!fileValue || typeof fileValue !== "object" || Array.isArray(fileValue))
          return { state: "inconclusive", reason: "缺少文本核实摘要" };
        const fileId =
          typeof (fileValue as Record<string, AppsJson>).id === "string"
            ? String((fileValue as Record<string, AppsJson>).id)
            : "";
        if (
          !fileId ||
          typeof expected.contentHash !== "string" ||
          typeof expected.nextContentHash !== "string"
        )
          return { state: "inconclusive", reason: "缺少文本核实摘要" };
        try {
          const file = await getFile({ fileId }, context);
          const current = await textForUpdate(file, context);
          if (current.hash === expected.nextContentHash)
            return { state: "observed_applied", resources: [resource("file", file.id, context)] };
          if (current.hash === expected.contentHash)
            return {
              state: "observed_not_applied",
              resources: [resource("file", file.id, context)],
            };
          return { state: "inconclusive", reason: "文本内容已发生其他变化" };
        } catch {
          return { state: "inconclusive", reason: "外部状态无法确认" };
        }
      },
    }),
    mutation({
      id: "drive.files.trash",
      effect: "trash",
      toolName: "drive_files_trash",
      title: "Move Drive file to trash",
      description: "Move a Drive file to the Google Drive trash",
      inputSchema: {
        type: "object",
        properties: { connectionId, fileId },
        required: ["connectionId", "fileId"],
        additionalProperties: false,
      },
      prepare: async (value, context) => {
        const input = args(value);
        const file = await getFile(input, context);
        writable(file);
        capability(file, "canTrash");
        return prepare(
          input,
          `移入 Drive 回收站「${file.name}」`,
          [resource("file", file.id, context)],
          { file: snapshot(file), desiredTrashed: true },
        );
      },
      execute: async (change, context) =>
        mutate(change, context, { trashed: true }, "canTrash", { trashed: true }),
      reconcile: (record, context) =>
        reconcileFileMutation(
          record,
          context,
          getFile,
          (file, expected) => file.trashed === expected.desiredTrashed,
        ),
    }),
    mutation({
      id: "drive.files.restore",
      effect: "restore",
      toolName: "drive_files_restore",
      title: "Restore Drive file",
      description: "Restore a Drive file from the Google Drive trash",
      inputSchema: {
        type: "object",
        properties: { connectionId, fileId },
        required: ["connectionId", "fileId"],
        additionalProperties: false,
      },
      prepare: async (value, context) => {
        const input = args(value);
        const file = await getFile(input, context);
        writable(file);
        capability(file, "canUntrash");
        return prepare(
          input,
          `恢复 Drive 文件「${file.name}」`,
          [resource("file", file.id, context)],
          { file: snapshot(file), desiredTrashed: false },
        );
      },
      execute: async (change, context) =>
        mutate(change, context, { trashed: false }, "canUntrash", { trashed: true }),
      reconcile: (record, context) =>
        reconcileFileMutation(
          record,
          context,
          getFile,
          (file, expected) => file.trashed === expected.desiredTrashed,
        ),
    }),
  );
  return { appId: "google-drive", operations };
}
