import { createId, ProviderProfileSchema } from "@duoflow/contracts";
import { z } from "zod";
import { ProviderStreamError, providerStreamError, redactProviderErrorText } from "./errors";
import {
  commonHeaders,
  endpoint,
  fetchProviderStream,
  resolveOptionalLoopbackApiKey,
  sanitizeToolCallArgumentsForModel,
  sanitizeToolSchema,
} from "./shared";
import { parseEventStream, parseProviderJson } from "./sse";
import type {
  ModelContentPart,
  ModelEvent,
  ModelHttpObserver,
  ModelMessage,
  ModelProvider,
  ModelRequest,
  ModelStreamObserver,
  ProviderFetch,
} from "./types";

const ToolDeltaSchema = z
  .object({
    // Some OpenAI-compatible gateways (Gemini/GLM fallbacks) omit `index` or
    // send explicit nulls; tolerate both.
    index: z.number().int().nonnegative().nullish(),
    id: z.string().nullish(),
    function: z
      .object({ name: z.string().nullish(), arguments: z.string().nullish() })
      .passthrough()
      .nullish(),
  })
  .passthrough();

const OpenAiChunkSchema = z
  .object({
    choices: z
      .array(
        z
          .object({
            delta: z
              .object({
                content: z.string().nullable().optional(),
                reasoning_content: z.unknown().optional(),
                reasoning: z.unknown().optional(),
                thinking: z.unknown().optional(),
                reasoning_details: z.unknown().optional(),
                tool_calls: z.array(ToolDeltaSchema).nullish(),
              })
              .passthrough()
              .nullish()
              .transform((delta) => delta ?? ({} as NonNullable<typeof delta>)),
            message: z.unknown().optional(),
            finish_reason: z.unknown().optional(),
            native_finish_reason: z.unknown().optional(),
          })
          .passthrough(),
      )
      .nullish()
      .transform((choices) => choices ?? []),
    usage: z.unknown().optional(),
  })
  .passthrough();

interface PartialToolCall {
  id: string;
  name: string;
  arguments: string;
}

const retryableFailureReasons = new Set([
  "network_error",
  "error",
  "timeout",
  "server_error",
  "connection_error",
  "upstream_error",
]);

type NormalizedOpenAiUsage = {
  inputTokens: number | null;
  outputTokens: number | null;
  totalTokens: number | null;
  cacheReadTokens: number | null;
  reasoningTokens: number | null;
};

function nonnegativeUsage(value: unknown): number | null {
  if (value === null || value === "") return null;
  const number = Number(value);
  return Number.isFinite(number) ? Math.max(0, Math.floor(number)) : null;
}

function normalizeOpenAiUsage(value: unknown): NormalizedOpenAiUsage | null {
  if (!value || typeof value !== "object") return null;
  const usage = value as Record<string, unknown>;
  const details = usage.prompt_tokens_details as Record<string, unknown> | null | undefined;
  const completionDetails = usage.completion_tokens_details as
    | Record<string, unknown>
    | null
    | undefined;
  const inputTokens = nonnegativeUsage(usage.prompt_tokens);
  const cacheRead =
    nonnegativeUsage(details?.cached_tokens) ??
    nonnegativeUsage(usage.prompt_cache_hit_tokens) ??
    nonnegativeUsage(usage.cache_read_input_tokens);
  return {
    inputTokens,
    outputTokens: nonnegativeUsage(usage.completion_tokens),
    totalTokens: nonnegativeUsage(usage.total_tokens),
    cacheReadTokens:
      inputTokens !== null && cacheRead !== null && cacheRead <= inputTokens ? cacheRead : null,
    reasoningTokens: nonnegativeUsage(completionDetails?.reasoning_tokens),
  };
}

function completionStopReason(rawStopReason: unknown, hasToolCalls: boolean): string {
  const reason = rawStopReason == null ? null : String(rawStopReason);
  if (reason === "tool_calls" || reason === "function_call") return "tool_calls";
  if (reason === "stop") return "completed";
  if (reason === "length") return "truncated";
  if (reason === "content_filter") return "filtered";
  return reason === null && hasToolCalls ? "tool_calls" : "unknown";
}

function reasoningDelta(
  delta: z.infer<typeof OpenAiChunkSchema>["choices"][number]["delta"],
): string {
  for (const value of [delta.reasoning_content, delta.reasoning, delta.thinking]) {
    if (typeof value === "string" && value.length > 0) return value;
  }
  if (!Array.isArray(delta.reasoning_details)) return "";
  return delta.reasoning_details
    .map((detail) => {
      if (!detail || typeof detail !== "object") return "";
      const text = (detail as { text?: unknown }).text;
      return typeof text === "string" ? text : "";
    })
    .join("");
}

function openAiContent(content: ModelMessage["content"]): string | Record<string, unknown>[] {
  if (typeof content === "string") return content;
  return content.map((part: ModelContentPart) =>
    part.type === "text"
      ? { type: "text", text: part.text }
      : {
          type: "image_url",
          image_url: { url: `data:${part.mediaType};base64,${part.data}` },
        },
  );
}

function openAiMessage(message: ModelMessage): Record<string, unknown> {
  if (message.role === "tool") {
    if (!message.toolResult) {
      throw new ProviderStreamError("PROVIDER_ERROR", "A tool message has no linked tool result");
    }
    return {
      role: "tool",
      content: message.toolResult.result,
      tool_call_id: message.toolResult.toolCallId,
    };
  }
  return {
    role: message.role,
    content: openAiContent(message.content),
    ...(message.role === "assistant" && message.reasoning
      ? { reasoning_content: message.reasoning }
      : {}),
    ...(message.role === "assistant" && message.toolCalls && message.toolCalls.length > 0
      ? {
          tool_calls: message.toolCalls.map((call) => ({
            id: call.id,
            type: "function",
            function: {
              name: call.name,
              arguments: JSON.stringify(sanitizeToolCallArgumentsForModel(call.arguments)),
            },
          })),
        }
      : {}),
  };
}

function providerErrorPayload(
  value: unknown,
): { found: true; payload: unknown } | { found: false } {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return { found: false };
  const record = value as Record<string, unknown>;
  const preservesOuterError =
    Boolean(record.code) ||
    Boolean(record.last_error_message) ||
    Boolean(record.details) ||
    (record.failovers !== null && record.failovers !== undefined);
  if (Object.hasOwn(record, "error")) {
    return { found: true, payload: preservesOuterError ? value : record.error };
  }
  if (
    !Object.hasOwn(record, "choices") &&
    (Boolean(record.code) || Boolean(record.last_error_message) || Boolean(record.message))
  ) {
    return { found: true, payload: value };
  }
  return { found: false };
}

function providerErrorFromRawText(
  value: string,
): { found: true; payload: unknown } | { found: false } {
  const text = String(value ?? "");
  const candidates = [
    text.trim(),
    ...text
      .split(/\r?\n/u)
      .map((line) => line.trim().replace(/^data:\s*/iu, ""))
      .filter(Boolean),
  ];
  for (const candidate of candidates) {
    try {
      const extracted = providerErrorPayload(JSON.parse(candidate));
      if (extracted.found) return extracted;
    } catch {
      // SSE framing and partial text are expected in the raw tail.
    }
  }
  return { found: false };
}

function minimalOpenAiCompatibleReasoningEffort(
  model: string,
): "none" | "minimal" | "low" | undefined {
  const normalized = model
    .trim()
    .toLowerCase()
    .replace(/^openai\//u, "");
  if (/^gpt-5\.[1-9](?:[-.]|$)/u.test(normalized) && !normalized.includes("codex")) {
    return "none";
  }
  if (/^gpt-5(?:[-.]|$)/u.test(normalized)) {
    return "minimal";
  }
  if (/^o[134](?:[-.]|$)/u.test(normalized)) {
    return "low";
  }
  return undefined;
}

export function buildOpenAiRequestBody(
  profile: { model: string },
  request: ModelRequest,
  outputTokenParameter: "max_completion_tokens" | "max_tokens" = "max_completion_tokens",
  options: {
    includeThinkingParam?: boolean;
    includeReasoningEffort?: boolean;
    includePromptCacheKey?: boolean;
  } = {},
): Record<string, unknown> {
  const disableThinking = request.thinking === false || request.reasoningEffort === "off";
  const minimalEffort = disableThinking
    ? minimalOpenAiCompatibleReasoningEffort(profile.model)
    : undefined;
  return {
    model: profile.model,
    stream: true,
    stream_options: { include_usage: true },
    ...(options.includePromptCacheKey !== false &&
    request.cacheControlMode !== "none" &&
    request.sessionId?.trim()
      ? { prompt_cache_key: request.sessionId.trim() }
      : {}),
    ...(disableThinking
      ? {
          ...(options.includeThinkingParam !== false ? { thinking: { type: "disabled" } } : {}),
          ...(options.includeReasoningEffort !== false && minimalEffort
            ? { reasoning_effort: minimalEffort }
            : {}),
        }
      : request.reasoningEffort !== undefined && options.includeReasoningEffort !== false
        ? { reasoning_effort: request.reasoningEffort }
        : {}),
    messages: request.messages.map(openAiMessage),
    ...(request.tools.length === 0
      ? {}
      : {
          tools: request.tools.map((tool) => ({
            type: "function",
            function: {
              name: tool.name,
              description: tool.description,
              parameters: sanitizeToolSchema(tool.parameters),
            },
          })),
        }),
    ...(request.maxOutputTokens === undefined
      ? {}
      : { [outputTokenParameter]: request.maxOutputTokens }),
    ...(request.temperature === undefined ? {} : { temperature: request.temperature }),
    ...(request.responseFormat === undefined ? {} : { response_format: request.responseFormat }),
  };
}

export class OpenAiCompatibleProvider implements ModelProvider {
  readonly profile;
  private outputTokenParameter: "max_completion_tokens" | "max_tokens" = "max_completion_tokens";
  private supportsThinkingParam = true;
  private supportsReasoningEffortParam = true;
  private supportsPromptCacheKeyParam = true;

  constructor(
    profile: unknown,
    private readonly fetchImplementation: ProviderFetch = fetch,
  ) {
    this.profile = ProviderProfileSchema.parse(profile);
  }

  async *stream(
    request: ModelRequest,
    signal: AbortSignal,
    observeFrame?: ModelStreamObserver,
    onResponseStarted?: () => void,
    observeHttp?: ModelHttpObserver,
  ): AsyncIterable<ModelEvent> {
    const apiKey = resolveOptionalLoopbackApiKey(this.profile);
    const secrets = [
      ...(apiKey ? [apiKey] : []),
      ...Object.values(this.profile.customHeaders ?? {}),
    ];
    const sessionId = request.sessionId?.trim() || createId("session");
    const fetchStream = (
      outputTokenParameter: "max_completion_tokens" | "max_tokens",
      includeThinkingParam: boolean,
      includeReasoningEffort: boolean,
      includePromptCacheKey: boolean,
    ) =>
      fetchProviderStream(
        this.fetchImplementation,
        endpoint(this.profile.baseUrl, "chat/completions"),
        {
          method: "POST",
          signal,
          headers: {
            ...commonHeaders(this.profile, sessionId),
            ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}),
          },
          body: JSON.stringify(
            buildOpenAiRequestBody(this.profile, request, outputTokenParameter, {
              includeThinkingParam,
              includeReasoningEffort,
              includePromptCacheKey,
            }),
          ),
        },
        secrets,
        observeHttp,
      );

    let response: Response | undefined;
    let currentOutputParam = this.outputTokenParameter;
    let flippedOutputParam = false;
    let currentThinkingParam = this.supportsThinkingParam;
    let currentReasoningParam = this.supportsReasoningEffortParam;
    let currentPromptCacheKeyParam = this.supportsPromptCacheKeyParam;
    for (let attempt = 0; attempt < 4; attempt += 1) {
      try {
        response = await fetchStream(
          currentOutputParam,
          currentThinkingParam,
          currentReasoningParam,
          currentPromptCacheKeyParam,
        );
        break;
      } catch (error) {
        if (!(error instanceof ProviderStreamError) || error.status !== 400) {
          throw error;
        }
        const rejectsOutputParam =
          !flippedOutputParam &&
          request.maxOutputTokens !== undefined &&
          new RegExp(
            `(?:unsupported|unknown|unrecognized|unexpected)\\s+(?:request\\s+|keyword\\s+)?(?:parameter|argument|field)(?:\\s+supplied)?\\s*:?\\s*["']?${currentOutputParam}\\b|\\b${currentOutputParam}\\b["']?\\s*(?::|is|was)?\\s*(?:not supported|unsupported)|(?:does not support|doesn't support)\\s*["']?${currentOutputParam}\\b`,
            "iu",
          ).test(error.message);
        if (rejectsOutputParam) {
          signal.throwIfAborted();
          flippedOutputParam = true;
          currentOutputParam =
            currentOutputParam === "max_completion_tokens" ? "max_tokens" : "max_completion_tokens";
          this.outputTokenParameter = currentOutputParam;
          continue;
        }
        const rejectsThinkingParam =
          currentThinkingParam &&
          (request.thinking === false || request.reasoningEffort === "off") &&
          /\bthinking\b/iu.test(error.message);
        if (rejectsThinkingParam) {
          signal.throwIfAborted();
          currentThinkingParam = false;
          this.supportsThinkingParam = false;
          continue;
        }
        const rejectsReasoningParam =
          currentReasoningParam && /\breasoning_effort\b/iu.test(error.message);
        if (rejectsReasoningParam) {
          signal.throwIfAborted();
          currentReasoningParam = false;
          this.supportsReasoningEffortParam = false;
          continue;
        }
        const rejectsPromptCacheKeyParam =
          currentPromptCacheKeyParam &&
          Boolean(request.sessionId?.trim()) &&
          /\bprompt_cache_key\b/iu.test(error.message);
        if (rejectsPromptCacheKeyParam) {
          signal.throwIfAborted();
          currentPromptCacheKeyParam = false;
          this.supportsPromptCacheKeyParam = false;
          continue;
        }
        throw error;
      }
    }
    if (!response) {
      throw new ProviderStreamError("PROVIDER_ERROR", "The OpenAI-compatible request failed");
    }

    const tools = new Map<number, PartialToolCall>();
    let finishReason: string | undefined;
    let sawChoiceEvent = false;
    let sawDone = false;
    let responseStarted = false;
    let eventCount = 0;
    let charCount = 0;
    const diagnostics = { rawPreview: "", rawTail: "" };
    try {
      for await (const event of parseEventStream(response, diagnostics, observeFrame, signal)) {
        if (event.data.trim() === "[DONE]") {
          sawDone = true;
          break;
        }
        const rawChunk = parseProviderJson(event.data);
        const streamError = providerErrorPayload(rawChunk);
        if (streamError.found) {
          throw providerStreamError(streamError.payload, secrets);
        }
        const parsed = OpenAiChunkSchema.safeParse(rawChunk);
        if (!parsed.success) {
          const issue = parsed.error.issues[0];
          const where = issue ? `${issue.path.join(".") || "(root)"}: ${issue.message}` : "";
          const preview = redactProviderErrorText(event.data.slice(0, 240), secrets);
          throw new ProviderStreamError(
            "PROVIDER_ERROR",
            `The OpenAI-compatible stream is invalid (${where}) ${preview}`.trim(),
          );
        }
        const chunk = parsed.data;
        if (chunk.choices.length > 0) {
          sawChoiceEvent = true;
          if (!responseStarted) {
            responseStarted = true;
            onResponseStarted?.();
          }
        }
        const usage = normalizeOpenAiUsage(chunk.usage);
        if (usage) {
          yield {
            type: "usage",
            inputTokens: usage.inputTokens,
            outputTokens: usage.outputTokens,
            totalTokens: usage.totalTokens,
            ...(usage.cacheReadTokens === null ? {} : { cacheReadTokens: usage.cacheReadTokens }),
            ...(usage.reasoningTokens === null ? {} : { reasoningTokens: usage.reasoningTokens }),
          };
        }
        // The userscript consumes choices[0]; keeping the same choice boundary also
        // prevents deltas from separate completions from being merged together.
        for (const choice of chunk.choices.slice(0, 1)) {
          const nativeReason = String(choice.native_finish_reason ?? "").toLowerCase();
          const rawFailureReason = String(choice.finish_reason ?? "").toLowerCase();
          const failureReason = retryableFailureReasons.has(nativeReason)
            ? nativeReason
            : retryableFailureReasons.has(rawFailureReason)
              ? rawFailureReason
              : undefined;
          if (failureReason !== undefined) {
            throw new ProviderStreamError(
              "PROVIDER_ERROR",
              `The upstream model stream failed (${failureReason})`,
              true,
            );
          }
          eventCount++;
          charCount += choice.delta.content?.length ?? 0;
          if (choice.delta.content) yield { type: "text", delta: choice.delta.content };
          const reasoning = reasoningDelta(choice.delta);
          if (reasoning) yield { type: "reasoning", delta: reasoning };
          for (const [position, rawDelta] of (choice.delta.tool_calls ?? []).entries()) {
            let slotIndex = rawDelta.index ?? position;
            if (rawDelta.index === undefined || rawDelta.index === null) {
              const existingAtPos = tools.get(slotIndex);
              if (
                rawDelta.id &&
                existingAtPos &&
                existingAtPos.id &&
                existingAtPos.id !== rawDelta.id
              ) {
                slotIndex = tools.size;
              }
            }
            const delta = { ...rawDelta, index: slotIndex };
            if (delta.id || delta.function?.name || delta.function?.arguments) {
              yield { type: "tool-call-progress" };
            }
            const current = tools.get(delta.index) ?? { id: "", name: "", arguments: "" };
            if (delta.id) current.id = delta.id;
            if (delta.function?.name) current.name += delta.function.name;
            if (delta.function?.arguments) current.arguments += delta.function.arguments;
            tools.set(delta.index, current);
          }
          if (
            choice.finish_reason !== null &&
            choice.finish_reason !== undefined &&
            String(choice.finish_reason) !== ""
          ) {
            const rawReason = String(choice.finish_reason);
            const toolCallsPresent = tools.size > 0;
            const normalizedReason = completionStopReason(rawReason, toolCallsPresent);
            const allowsTools = normalizedReason === "tool_calls";
            if (allowsTools && tools.size > 128) {
              throw new ProviderStreamError(
                "PROVIDER_ERROR",
                "The provider returned too many tool calls",
              );
            }
            if (allowsTools) {
              for (const tool of tools.values()) {
                const argumentsValue = parseProviderJson(tool.arguments || "{}");
                if (
                  !tool.id ||
                  !tool.name ||
                  typeof argumentsValue !== "object" ||
                  argumentsValue === null ||
                  Array.isArray(argumentsValue)
                ) {
                  throw new ProviderStreamError(
                    "PROVIDER_ERROR",
                    "The provider returned an invalid tool call",
                  );
                }
                yield {
                  type: "tool-call",
                  id: tool.id,
                  name: tool.name,
                  arguments: argumentsValue as Record<string, unknown>,
                };
              }
            }
            tools.clear();
            finishReason = normalizedReason;
            yield {
              type: "finish",
              reason: normalizedReason,
              ...(toolCallsPresent ? { toolCallsPresent: true } : {}),
            };
          }
        }
      }
    } catch (error) {
      const trailingError = providerErrorFromRawText(diagnostics.rawTail);
      if (trailingError.found) {
        throw providerStreamError(trailingError.payload, secrets);
      }
      throw error;
    }
    const trailingError = providerErrorFromRawText(diagnostics.rawTail);
    if (trailingError.found) {
      throw providerStreamError(trailingError.payload, secrets);
    }
    if (!sawChoiceEvent) {
      const contentType = response.headers.get("content-type")?.trim() ?? "";
      const statusText = response.statusText.trim();
      const preview =
        redactProviderErrorText(diagnostics.rawPreview, secrets)
          .replace(/\s+/gu, " ")
          .trim()
          .slice(0, 240) || "<empty>";
      throw new ProviderStreamError(
        "PROVIDER_ERROR",
        `Invalid OpenAI-compatible stream: HTTP ${response.status || "unknown"}${statusText ? ` ${statusText}` : ""}${contentType ? `, content-type ${contentType}` : ""}; no SSE choices events; response: ${preview}`,
      );
    }
    if (!finishReason && sawDone) {
      const toolCallsPresent = tools.size > 0;
      const normalizedReason = completionStopReason(null, toolCallsPresent);
      if (normalizedReason === "tool_calls") {
        if (tools.size > 128) {
          throw new ProviderStreamError(
            "PROVIDER_ERROR",
            "The provider returned too many tool calls",
          );
        }
        for (const tool of tools.values()) {
          const argumentsValue = parseProviderJson(tool.arguments || "{}");
          if (
            !tool.id ||
            !tool.name ||
            typeof argumentsValue !== "object" ||
            argumentsValue === null ||
            Array.isArray(argumentsValue)
          ) {
            throw new ProviderStreamError(
              "PROVIDER_ERROR",
              "The provider returned an invalid tool call",
            );
          }
          yield {
            type: "tool-call",
            id: tool.id,
            name: tool.name,
            arguments: argumentsValue as Record<string, unknown>,
          };
        }
      }
      yield {
        type: "finish",
        reason: normalizedReason,
        ...(toolCallsPresent ? { toolCallsPresent: true } : {}),
      };
      return;
    }
    if (!finishReason) {
      const readHeader = (name: string): string => {
        try {
          return response.headers.get(name)?.trim().slice(0, 160) ?? "";
        } catch {
          return "";
        }
      };
      const provider = redactProviderErrorText(readHeader("x-provider-name"), secrets);
      const requestId = redactProviderErrorText(
        readHeader("x-request-id") || readHeader("request-id"),
        secrets,
      );
      const contentType = readHeader("content-type");
      const diagnostics = [
        `HTTP ${response.status || "unknown"}`,
        ...(provider ? [`provider ${provider}`] : []),
        ...(requestId ? [`request_id ${requestId}`] : []),
        ...(contentType ? [`content-type ${contentType}`] : []),
        `received ${eventCount} event${eventCount === 1 ? "" : "s"} and ${charCount} characters`,
      ].join("; ");
      throw new ProviderStreamError(
        "PROVIDER_ERROR",
        `The provider stream ended before a terminal marker (${diagnostics}; no provider error details)`,
        true,
        undefined,
        {
          status: response.status,
          providerCode: "gateway_stream_terminated",
          ...(provider ? { provider } : {}),
          ...(requestId ? { requestId } : {}),
          ...(contentType ? { contentType } : {}),
          eventCount,
          charCount,
        },
      );
    }
    // finish is emitted with the corresponding choice above.
  }
}
