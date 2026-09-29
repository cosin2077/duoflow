import type { DomainErrorCode } from "@web-assist/contracts";

const MAX_ERROR_BODY_BYTES = 2_048;

export class ProviderStreamError extends Error {
  readonly code: Extract<DomainErrorCode, "PROVIDER_ERROR" | "ABORTED">;
  readonly retryable: boolean;

  constructor(
    code: Extract<DomainErrorCode, "PROVIDER_ERROR" | "ABORTED">,
    message: string,
    retryable = false,
  ) {
    super(message);
    this.name = "ProviderStreamError";
    this.code = code;
    this.retryable = retryable;
  }
}

export function isContextWindowExceededError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? "");
  return (
    /(?:context[_ -]?length|maximum[_ -]?context|too[_ -]?many[_ -]?tokens)/iu.test(message) ||
    /maximum\s+context\s+length|context\s+length[^.]{0,180}(?:requested|exceed|maximum)|requested\s+\d[\d,]*\s+tokens[^.]{0,180}(?:messages|completion)|\b(?:prompt|input)\s+(?:is\s+)?too\s+long|\b(?:prompt|input)\s+length\s+(?:exceeds?|exceeded|is\s+too\s+long)|too\s+many\s+tokens/iu.test(
      message,
    )
  );
}

export function normalizeProviderError(error: unknown): ProviderStreamError {
  if (error instanceof ProviderStreamError) return error;
  if (error instanceof DOMException && error.name === "AbortError") {
    return new ProviderStreamError("ABORTED", "The model request was aborted");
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

export function redactProviderErrorText(
  text: string,
  secret?: string | readonly string[],
): string {
  let redacted = text
    .replace(/authorization\s*[:=]\s*[^\s,;]+/gi, "authorization: [redacted]")
    .replace(/(?:api[-_ ]?key|token|secret)\s*[:=]\s*[^\s,;]+/gi, "$1: [redacted]");
  const secrets = typeof secret === "string" ? [secret] : (secret ?? []);
  for (const value of secrets) {
    if (value) redacted = redacted.replaceAll(value, "[redacted]");
  }
  return redacted;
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
    await reader.cancel().catch(() => undefined);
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
  let detail = "";
  try {
    const parsed: unknown = JSON.parse(rawBody.slice(0, 4096));
    const payload =
      parsed !== null && typeof parsed === "object" && !Array.isArray(parsed) && "error" in parsed
        ? (parsed as { error?: unknown }).error
        : parsed;
    if (typeof payload === "string") detail = payload;
    else if (payload !== null && typeof payload === "object" && !Array.isArray(payload)) {
      const record = payload as Record<string, unknown>;
      detail = [record.message, record.type, record.code]
        .filter((value): value is string => typeof value === "string" && value.trim().length > 0)
        .join(" · ");
    }
  } catch {
    // Providers are allowed to return plain text or truncated JSON.
  }
  const body = redactProviderErrorText(detail || rawBody, secret)
    .replace(/\s+/gu, " ")
    .trim()
    .slice(0, 300);
  const suffix = body ? `: ${body}` : "";
  return new ProviderStreamError(
    "PROVIDER_ERROR",
    `Model provider returned HTTP ${response.status}${suffix}`,
    response.status === 408 || response.status === 429 || response.status >= 500,
  );
}
