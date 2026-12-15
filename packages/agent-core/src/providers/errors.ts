import type { DomainErrorCode } from "@duoflow/contracts";

const MAX_ERROR_BODY_BYTES = 2_048;

/**
 * Transport-level failures that no amount of retrying can fix by itself: a wrong API base,
 * a DNS miss, or an offline browser. They carry their own retry budget so a typo in the
 * settings does not turn into six backoff attempts over ten minutes.
 */
export type ProviderFailureKind = "network" | "dns";

export class ProviderStreamError extends Error {
  readonly code: Extract<DomainErrorCode, "PROVIDER_ERROR" | "ABORTED">;
  readonly retryable: boolean;
  readonly failureKind?: ProviderFailureKind;
  readonly timeoutPhase?: "response_start" | "pre_output" | "stream_idle";
  readonly status?: number;
  readonly retryAfterMs?: number;
  readonly providerCode?: string;
  readonly lastErrorMessage?: string;
  readonly provider?: string;
  readonly requestId?: string;
  readonly contentType?: string;
  readonly eventCount?: number;
  readonly charCount?: number;
  readonly providerDetails?: Readonly<Record<string, unknown>>;

  constructor(
    code: Extract<DomainErrorCode, "PROVIDER_ERROR" | "ABORTED">,
    message: string,
    retryable = false,
    timeoutPhase?: "response_start" | "pre_output" | "stream_idle",
    metadata?: {
      status?: number;
      retryAfterMs?: number;
      providerCode?: string;
      lastErrorMessage?: string;
      provider?: string;
      requestId?: string;
      contentType?: string;
      eventCount?: number;
      charCount?: number;
      providerDetails?: Readonly<Record<string, unknown>>;
      failureKind?: ProviderFailureKind;
    },
  ) {
    super(message);
    this.name = "ProviderStreamError";
    this.code = code;
    this.retryable = retryable;
    if (metadata?.failureKind !== undefined) this.failureKind = metadata.failureKind;
    if (timeoutPhase !== undefined) this.timeoutPhase = timeoutPhase;
    if (metadata?.status !== undefined) this.status = metadata.status;
    if (metadata?.retryAfterMs !== undefined) this.retryAfterMs = metadata.retryAfterMs;
    if (metadata?.providerCode !== undefined) this.providerCode = metadata.providerCode;
    if (metadata?.lastErrorMessage !== undefined) this.lastErrorMessage = metadata.lastErrorMessage;
    if (metadata?.provider !== undefined) this.provider = metadata.provider;
    if (metadata?.requestId !== undefined) this.requestId = metadata.requestId;
    if (metadata?.contentType !== undefined) this.contentType = metadata.contentType;
    if (metadata?.eventCount !== undefined) this.eventCount = metadata.eventCount;
    if (metadata?.charCount !== undefined) this.charCount = metadata.charCount;
    if (metadata?.providerDetails !== undefined) this.providerDetails = metadata.providerDetails;
  }
}

export function parseRetryAfterMs(
  value: string | null | undefined,
  now = Date.now(),
): number | undefined {
  const raw = String(value ?? "").trim();
  if (!raw) return undefined;
  if (/^\d+(?:\.\d+)?$/u.test(raw)) {
    const seconds = Number(raw);
    return Number.isFinite(seconds) ? Math.max(0, Math.round(seconds * 1000)) : undefined;
  }
  const retryAt = Date.parse(raw);
  return Number.isFinite(retryAt) ? Math.max(0, retryAt - now) : undefined;
}

export function isContextWindowExceededError(error: unknown): boolean {
  const record =
    error !== null && typeof error === "object" ? (error as Record<string, unknown>) : undefined;
  const code = String(record?.providerCode ?? record?.code ?? "").toLowerCase();
  if (/(?:context[_ -]?length|maximum[_ -]?context|too[_ -]?many[_ -]?tokens)/iu.test(code))
    return true;
  const text = flattenProviderStreamError(error).replace(/\s+/gu, " ");
  return /maximum\s+context\s+length|context\s+length[^.]{0,180}(?:requested|exceed|maximum)|requested\s+\d[\d,]*\s+tokens[^.]{0,180}(?:messages|completion)|\b(?:prompt|input)\s+(?:is\s+)?too\s+long|\b(?:prompt|input)\s+length\s+(?:exceeds?|exceeded|is\s+too\s+long)|\b(?:prompt|input)\s+(?:length\s+)?(?:exceeds?|exceeded)\s+(?:the\s+)?(?:maximum|max)(?:\s+length|\s+limit)?|\b(?:prompt|input)\s+exceeds?\s+(?:the\s+)?(?:maximum|max)\s+length\b|too\s+many\s+tokens/iu.test(
    text,
  );
}

export function parseContextWindowUsage(
  error: unknown,
): { requestedTokens: number; promptTokens: number; completionTokens: number } | undefined {
  const match =
    /requested\s+([\d,]+)\s+tokens\s*\(\s*([\d,]+)\s+in\s+the\s+messages\s*,\s*([\d,]+)\s+in\s+the\s+completion\s*\)/iu.exec(
      flattenProviderStreamError(error),
    );
  if (!match) return undefined;
  const requestedTokens = Number(match[1]?.replaceAll(",", ""));
  const promptTokens = Number(match[2]?.replaceAll(",", ""));
  const completionTokens = Number(match[3]?.replaceAll(",", ""));
  if (
    ![requestedTokens, promptTokens, completionTokens].every(
      (value) => Number.isSafeInteger(value) && value >= 0,
    )
  )
    return undefined;
  return { requestedTokens, promptTokens, completionTokens };
}

const DNS_FAILURE =
  /\bENOTFOUND\b|\bEAI_AGAIN\b|\bERR_NAME_NOT_RESOLVED\b|dns|name not resolved|getaddrinfo/i;
const NETWORK_FAILURE =
  /failed to fetch|fetch failed|networkerror|network error|ERR_CONNECTION|ERR_INTERNET_DISCONNECTED|\bECONN(?:REFUSED|RESET|ABORTED)\b|\bEHOSTUNREACH\b|\bENETUNREACH\b|socket hang up|certificate/i;

/**
 * Classifies a transport failure that never reached the provider. Returning `undefined`
 * keeps the caller's existing generic handling. Abort stays an abort, never a network fault.
 */
export function classifyTransportFailure(
  error: unknown,
): { kind: ProviderFailureKind; message: string } | undefined {
  if (error instanceof ProviderStreamError) return undefined;
  if (error instanceof DOMException && error.name === "AbortError") return undefined;
  const candidate = error as { name?: unknown; message?: unknown; cause?: unknown } | undefined;
  const message = [
    candidate?.message,
    (candidate?.cause as { message?: unknown } | undefined)?.message,
  ]
    .filter((value): value is string => typeof value === "string" && value.trim().length > 0)
    .join(" · ");
  const name = typeof candidate?.name === "string" ? candidate.name : "";
  if (!message && !name) return undefined;
  const haystack = `${name} ${message}`;
  const isTypeError = name === "TypeError" || name === "NetworkError";
  if (!isTypeError && !DNS_FAILURE.test(haystack) && !NETWORK_FAILURE.test(haystack))
    return undefined;
  if (DNS_FAILURE.test(haystack)) return { kind: "dns", message: message || name };
  if (NETWORK_FAILURE.test(haystack)) return { kind: "network", message: message || name };
  return undefined;
}

export function normalizeProviderError(error: unknown): ProviderStreamError {
  if (error instanceof ProviderStreamError) return error;
  if (error instanceof DOMException && error.name === "AbortError") {
    return new ProviderStreamError("ABORTED", "The model request was aborted");
  }
  const transport = classifyTransportFailure(error);
  if (transport) {
    // A wrong API base or an offline browser fails the same way every time, so the run may
    // try once more and then stop with a message the user can act on.
    const detail = transport.message.trim().slice(0, 300);
    return new ProviderStreamError(
      "PROVIDER_ERROR",
      transport.kind === "dns"
        ? `无法解析模型服务地址（DNS）：${detail || "域名不存在"}`
        : `无法连接模型服务（网络）：${detail || "网络不可用"}`,
      true,
      undefined,
      { failureKind: transport.kind },
    );
  }
  return new ProviderStreamError("PROVIDER_ERROR", "The model provider request failed", true);
}

export function isImageInputError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? "");
  return /image|vision|multimodal|图片|图像|视觉|多模态/i.test(message);
}

export function isUnsupportedVisionCapabilityError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? "");
  return /(?:image|vision|multimodal).{0,50}(?:not supported|unsupported|not accepted|does not accept)|(?:does not support|doesn't support|do not support|don't support|not support|cannot accept|can't accept).{0,50}(?:image|vision|multimodal)|(?:图片|图像|视觉|多模态).{0,30}不支持|不支持.{0,30}(?:图片|图像|视觉|多模态)/i.test(
    message,
  );
}

export function redactProviderErrorText(text: string, secret?: string | readonly string[]): string {
  let redacted = text
    .replace(/authorization\s*[:=]\s*[^\s,;]+/gi, "authorization: [redacted]")
    .replace(/(api[-_ ]?key|token|secret)\s*[:=]\s*[^\s,;]+/gi, "$1: [redacted]");
  const secrets = typeof secret === "string" ? [secret] : (secret ?? []);
  for (const value of secrets) {
    if (value) redacted = redacted.replaceAll(value, "[redacted]");
  }
  return redacted;
}

function redactProviderMetadata(value: unknown, secret?: string | readonly string[]): unknown {
  if (typeof value === "string") return redactProviderErrorText(value, secret);
  if (Array.isArray(value)) return value.map((item) => redactProviderMetadata(item, secret));
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [
      redactProviderErrorText(key, secret),
      redactProviderMetadata(item, secret),
    ]),
  );
}

function flattenProviderStreamError(value: unknown, depth = 0): string {
  if (value === null || value === undefined || depth > 5) return "";
  if (typeof value === "string") {
    const trimmed = value.trim();
    if ((trimmed.startsWith("{") || trimmed.startsWith("[")) && depth < 5) {
      try {
        return flattenProviderStreamError(JSON.parse(trimmed), depth + 1);
      } catch {
        // Error messages may contain literal text that resembles truncated JSON.
      }
    }
    return value;
  }
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (Array.isArray(value)) {
    return value
      .map((item) => flattenProviderStreamError(item, depth + 1))
      .filter(Boolean)
      .join(" ");
  }
  if (typeof value !== "object") return "";

  const record = value as Record<string, unknown>;
  const parts = [
    "code",
    "type",
    "message",
    "error",
    "last_error_message",
    "lastErrorMessage",
    "providerCode",
    "providerDetails",
    "details",
    "param",
    "cause",
    "body",
    "response",
    "status",
    "model",
    "failovers",
    "origin",
    "provider",
    "retryable",
    "upstream_finish_received",
  ]
    .filter((key) => Object.hasOwn(record, key))
    .map((key) => flattenProviderStreamError(record[key], depth + 1))
    .filter(Boolean);
  if (parts.length > 0) return parts.join(" ");
  try {
    return JSON.stringify(record);
  } catch {
    return "";
  }
}

export function providerStreamError(
  payload: unknown,
  secret?: string | readonly string[],
): ProviderStreamError {
  let parsedPayload = payload;
  if (typeof parsedPayload === "string") {
    try {
      parsedPayload = JSON.parse(parsedPayload);
    } catch {
      // Keep a provider's plain text error as its message.
    }
  }
  const record =
    parsedPayload !== null && typeof parsedPayload === "object" && !Array.isArray(parsedPayload)
      ? (parsedPayload as Record<string, unknown>)
      : undefined;
  const nestedError =
    record?.error !== null && typeof record?.error === "object" && !Array.isArray(record?.error)
      ? (record.error as Record<string, unknown>)
      : undefined;
  const providerCode = record?.code ?? nestedError?.code;
  const providerType =
    typeof nestedError?.type === "string"
      ? nestedError.type
      : typeof record?.type === "string"
        ? record.type
        : undefined;
  const rawStatus = record?.status ?? nestedError?.status;
  const providerStatus = Number(rawStatus);
  const numericCode = Number(providerCode);
  const explicitRetryable =
    typeof record?.retryable === "boolean"
      ? record.retryable
      : typeof nestedError?.retryable === "boolean"
        ? nestedError.retryable
        : undefined;
  const isTransientStatus = (code: number) =>
    code === 408 || code === 429 || (code >= 500 && code < 600);
  const isTransientStreamType = (type: string | undefined) =>
    type === "api_error" ||
    type === "overloaded_error" ||
    type === "rate_limit_error" ||
    type === "server_error" ||
    type === "internal_error" ||
    type === "timeout_error";
  const retryable =
    typeof explicitRetryable === "boolean"
      ? explicitRetryable
      : providerCode === "gateway_stream_terminated" ||
        isTransientStatus(providerStatus) ||
        isTransientStatus(numericCode) ||
        isTransientStreamType(providerType);
  const providerDetails = record
    ? Object.fromEntries(
        ["type", "origin", "model", "failovers", "details", "upstream_finish_received"]
          .filter((key) => Object.hasOwn(record, key))
          .map((key) => [key, record[key]]),
      )
    : undefined;
  const summary = redactProviderErrorText(
    flattenProviderStreamError(parsedPayload).replace(/\s+/gu, " ").trim().slice(0, 900),
    secret,
  );
  return new ProviderStreamError(
    "PROVIDER_ERROR",
    `Provider stream error: ${summary || "The provider did not include error details"}`,
    retryable,
    undefined,
    {
      ...(Number.isFinite(providerStatus) && providerStatus > 0 ? { status: providerStatus } : {}),
      ...(providerCode === undefined
        ? {}
        : { providerCode: redactProviderErrorText(String(providerCode), secret) }),
      ...(typeof record?.last_error_message === "string"
        ? { lastErrorMessage: redactProviderErrorText(record.last_error_message, secret) }
        : {}),
      ...(providerDetails && Object.keys(providerDetails).length > 0
        ? {
            providerDetails: redactProviderMetadata(providerDetails, secret) as Readonly<
              Record<string, unknown>
            >,
          }
        : {}),
    },
  );
}

async function readCappedBody(response: Response): Promise<string> {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (size < MAX_ERROR_BODY_BYTES) {
      const { done, value } = await reader.read();
      if (done) break;
      const remaining = MAX_ERROR_BODY_BYTES - size;
      const chunk = value.subarray(0, remaining);
      chunks.push(chunk);
      size += chunk.byteLength;
      if (value.byteLength > remaining) break;
    }
  } finally {
    // Preserve the HTTP error even when a faulty transport never acknowledges cancellation.
    void reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
  const body = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(body);
}

export async function providerHttpError(
  response: Response,
  secret?: string | readonly string[],
): Promise<ProviderStreamError> {
  const rawBody = await readCappedBody(response);
  const detailParts: string[] = [];
  let parsedPayload: unknown;
  const appendDetail = (value: unknown, depth = 0): void => {
    if (value === null || value === undefined || depth > 6) return;
    if (typeof value === "string") {
      const text = value.trim();
      if (!text) return;
      if (text.startsWith("{") || text.startsWith("[")) {
        try {
          appendDetail(JSON.parse(text), depth + 1);
          return;
        } catch {
          // Some providers return a JSON-looking string as their literal message.
        }
      }
      detailParts.push(text);
      return;
    }
    if (typeof value === "number" || typeof value === "boolean") {
      detailParts.push(String(value));
      return;
    }
    if (typeof value !== "object") return;
    const record = value as Record<string, unknown>;
    for (const key of [
      "message",
      "last_error_message",
      "error",
      "code",
      "type",
      "details",
      "param",
      "failovers",
      "providerWaitMs",
      "remainingBudgetMs",
      "requestBudgetMs",
      "model",
      "status",
    ]) {
      if (Object.hasOwn(record, key)) appendDetail(record[key], depth + 1);
    }
  };
  try {
    parsedPayload = JSON.parse(rawBody.slice(0, 4096));
    appendDetail(parsedPayload);
  } catch {
    // Providers are allowed to return plain text or truncated JSON.
  }
  const body = redactProviderErrorText(detailParts.join(" · ") || rawBody, secret)
    .replace(/\s+/gu, " ")
    .trim()
    .slice(0, 300);
  const retryAfterMs = parseRetryAfterMs(response.headers.get("retry-after"));
  const headerValue = (name: string): string =>
    response.headers.get(name)?.trim().slice(0, 160) ?? "";
  const provider = redactProviderErrorText(
    headerValue("x-aigate-provider-name") || headerValue("x-provider-name"),
    secret,
  );
  const requestId = redactProviderErrorText(
    headerValue("x-request-id") || headerValue("x-aigate-request-id") || headerValue("request-id"),
    secret,
  );
  const diagnostics = [provider && `provider ${provider}`, requestId && `request_id ${requestId}`]
    .filter(Boolean)
    .join(" · ");
  const payloadRecord =
    parsedPayload !== null && typeof parsedPayload === "object" && !Array.isArray(parsedPayload)
      ? (parsedPayload as Record<string, unknown>)
      : undefined;
  const providerDetails = payloadRecord?.details;
  return new ProviderStreamError(
    "PROVIDER_ERROR",
    `HTTP ${response.status || "unknown"}${body ? ` ${body}` : ""}${diagnostics ? `（${diagnostics}）` : ""}`,
    response.status === 408 || response.status === 429 || response.status >= 500,
    undefined,
    {
      status: response.status,
      ...(retryAfterMs === undefined ? {} : { retryAfterMs }),
      ...(typeof payloadRecord?.code === "string"
        ? { providerCode: redactProviderErrorText(payloadRecord.code, secret) }
        : {}),
      ...(typeof payloadRecord?.last_error_message === "string"
        ? { lastErrorMessage: redactProviderErrorText(payloadRecord.last_error_message, secret) }
        : {}),
      ...(provider ? { provider } : {}),
      ...(requestId ? { requestId } : {}),
      ...(providerDetails !== null &&
      typeof providerDetails === "object" &&
      !Array.isArray(providerDetails)
        ? {
            providerDetails: redactProviderMetadata(providerDetails, secret) as Readonly<
              Record<string, unknown>
            >,
          }
        : {}),
    },
  );
}
