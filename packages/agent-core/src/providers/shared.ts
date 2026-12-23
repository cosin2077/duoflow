import { createId, mergeLlmHeaders, type ProviderProfile } from "@duoflow/contracts";

import { normalizeProviderError, ProviderStreamError, providerHttpError } from "./errors";
import type { ModelHttpObservation, ModelHttpObserver, ProviderFetch } from "./types";

export function endpoint(baseUrl: string, path: string): string {
  return `${baseUrl.replace(/\/+$/, "")}/${path.replace(/^\/+/, "")}`;
}

export function isLoopbackBaseUrl(baseUrl: string): boolean {
  try {
    const hostname = new URL(baseUrl).hostname.toLowerCase();
    return (
      hostname === "localhost" ||
      hostname === "127.0.0.1" ||
      hostname === "::1" ||
      hostname === "[::1]"
    );
  } catch {
    return false;
  }
}

export function isOpenCodeBaseUrl(baseUrl: string): boolean {
  try {
    const hostname = new URL(baseUrl).hostname.toLowerCase();
    return hostname === "opencode.ai" || hostname.endsWith(".opencode.ai");
  } catch {
    return false;
  }
}

export function requireApiKey(profile: ProviderProfile): string {
  if (!profile.apiKey) {
    throw new ProviderStreamError("PROVIDER_ERROR", "The provider API key is not configured");
  }
  return profile.apiKey;
}

export function resolveOptionalLoopbackApiKey(profile: ProviderProfile): string | undefined {
  if (profile.apiKey) return profile.apiKey;
  if (isLoopbackBaseUrl(profile.baseUrl)) return undefined;
  return requireApiKey(profile);
}

export async function fetchProviderStream(
  fetchImplementation: ProviderFetch,
  input: string,
  init: RequestInit,
  secret: string | readonly string[],
  observeHttp?: ModelHttpObserver,
): Promise<Response> {
  if (init.signal?.aborted)
    throw new ProviderStreamError("ABORTED", "The model request was aborted");
  const requestId = createId("request");
  const observe = (event: ModelHttpObservation) => {
    try {
      observeHttp?.(Object.freeze(event));
    } catch {
      /* Recording cannot change transport. */
    }
  };
  if (typeof init.body === "string")
    observe({
      phase: "request",
      requestId,
      timestamp: Date.now(),
      url: input,
      method: init.method ?? "GET",
      body: init.body,
    });
  let status: number | undefined;
  try {
    const response = await fetchImplementation(input, init);
    status = response.status;
    observe({ phase: "response", requestId, timestamp: Date.now(), status });
    if (!response.ok) throw await providerHttpError(response, secret);
    return response;
  } catch (error) {
    const normalized = normalizeProviderError(error);
    observe({
      phase: "error",
      requestId,
      timestamp: Date.now(),
      ...(status === undefined ? {} : { status }),
      code: normalized.code,
    });
    throw normalized;
  }
}

export function commonHeaders(
  profile: ProviderProfile,
  sessionId: string = createId("session"),
): Record<string, string> {
  const defaultSessionHeaders: Record<string, string> = {
    "x-session-id": sessionId,
    ...(isOpenCodeBaseUrl(profile.baseUrl) ? { "x-opencode-session": sessionId } : {}),
  };
  const customHeaders = mergeLlmHeaders(defaultSessionHeaders, profile.customHeaders);
  for (const headerName of ["x-session-id", "x-opencode-session"]) {
    const disabled = Object.entries(customHeaders).find(
      ([name, value]) => name.toLowerCase() === headerName && value === "",
    )?.[0];
    if (disabled) delete customHeaders[disabled];
  }
  return { "content-type": "application/json", ...customHeaders };
}

const UNSUPPORTED_SCHEMA_KEYWORDS = new Set(["format", "$schema", "$id", "examples"]);

/**
 * Strips JSON-schema keywords some OpenAI-compatible gateways reject
 * (e.g. `format: "uri"` -> "parameters.properties.url.format 不支持此关键字").
 * Property names are preserved: only keyword positions are filtered.
 */
export function sanitizeToolSchema(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(sanitizeToolSchema);
  if (schema === null || typeof schema !== "object") return schema;
  const output: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(schema as Record<string, unknown>)) {
    if (UNSUPPORTED_SCHEMA_KEYWORDS.has(key) && typeof value !== "object") continue;
    if (
      (key === "properties" || key === "$defs" || key === "definitions") &&
      value &&
      typeof value === "object" &&
      !Array.isArray(value)
    ) {
      output[key] = Object.fromEntries(
        Object.entries(value as Record<string, unknown>).map(([name, child]) => [
          name,
          sanitizeToolSchema(child),
        ]),
      );
      continue;
    }
    output[key] = sanitizeToolSchema(value);
  }
  return output;
}

/**
 * Strip internal runtime-only sentinel fields (such as `protectedArguments`)
 * before replaying historical tool calls to the model, so the model never
 * copies them into subsequent schema-validated tool calls.
 */
export function sanitizeToolCallArgumentsForModel(
  arguments_: Record<string, unknown>,
): Record<string, unknown> {
  if (!Object.hasOwn(arguments_, "protectedArguments")) return arguments_;
  const { protectedArguments: _internal, ...clean } = arguments_;
  return clean;
}
