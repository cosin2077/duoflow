import { ProviderProfileSchema } from "@duoflow/contracts";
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

interface PartialToolCall {
  id: string;
  name: string;
  arguments: string;
}

type NormalizedResponsesUsage = {
  inputTokens: number | null;
  outputTokens: number | null;
  totalTokens: number | null;
  cacheReadTokens: number | null;
  reasoningTokens: number | null;
};

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function nonnegativeUsage(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const num = Number(value);
  return Number.isFinite(num) ? Math.max(0, Math.floor(num)) : null;
}

function normalizeResponsesUsage(value: unknown): NormalizedResponsesUsage | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const usage = value as Record<string, unknown>;
  const inputDetails = asRecord(usage.input_tokens_details);
  const outputDetails = asRecord(usage.output_tokens_details);
  const inputTokens = nonnegativeUsage(usage.input_tokens ?? usage.prompt_tokens);
  const outputTokens = nonnegativeUsage(usage.output_tokens ?? usage.completion_tokens);
  const totalTokens =
    nonnegativeUsage(usage.total_tokens) ??
    (inputTokens !== null && outputTokens !== null ? inputTokens + outputTokens : null);
  const cacheReadTokens = nonnegativeUsage(
    inputDetails.cached_tokens ?? usage.cached_tokens ?? usage.cache_read_input_tokens,
  );
  const reasoningTokens = nonnegativeUsage(
    outputDetails.reasoning_tokens ?? usage.reasoning_tokens,
  );
  if (
    inputTokens === null &&
    outputTokens === null &&
    totalTokens === null &&
    cacheReadTokens === null &&
    reasoningTokens === null
  ) {
    return null;
  }
  return { inputTokens, outputTokens, totalTokens, cacheReadTokens, reasoningTokens };
}

function textFromContent(content: string | ModelContentPart[]): string {
  if (typeof content === "string") return content;
  return content
    .filter((part): part is { type: "text"; text: string } => part.type === "text")
    .map((part) => part.text)
    .join("\n");
}

function userContent(
  content: string | ModelContentPart[],
): string | Array<Record<string, unknown>> {
  if (typeof content === "string") return content;
  return content.map((part) =>
    part.type === "text"
      ? { type: "input_text", text: part.text }
      : { type: "input_image", image_url: `data:${part.mediaType};base64,${part.data}` },
  );
}

function serializeResponsesInput(messages: ModelMessage[]): {
  instructions?: string;
  input: Array<Record<string, unknown>>;
} {
  const systemParts: string[] = [];
  const input: Array<Record<string, unknown>> = [];

  for (const message of messages) {
    if (message.role === "system") {
      const text = textFromContent(message.content).trim();
      if (text) systemParts.push(text);
      continue;
    }

    if (message.role === "user") {
      input.push({
        type: "message",
        role: "user",
        content: userContent(message.content),
      });
      continue;
    }

    if (message.role === "assistant") {
      const text = textFromContent(message.content);
      const hasTools = Boolean(message.toolCalls?.length);
      if (text || !hasTools) {
        input.push({
          type: "message",
          role: "assistant",
          content: [{ type: "output_text", text }],
        });
      }
      if (message.toolCalls?.length) {
        for (const call of message.toolCalls) {
          input.push({
            type: "function_call",
            call_id: call.id,
            name: call.name,
            arguments: JSON.stringify(sanitizeToolCallArgumentsForModel(call.arguments)),
          });
        }
      }
      continue;
    }

    if (message.role === "tool") {
      if (!message.toolResult) {
        throw new ProviderStreamError("PROVIDER_ERROR", "A tool message has no linked tool result");
      }
      input.push({
        type: "function_call_output",
        call_id: message.toolResult.toolCallId,
        output: message.toolResult.result,
      });
    }
  }

  const instructions = systemParts.join("\n\n");
  return {
    ...(instructions ? { instructions } : {}),
    input,
  };
}

export function responsesEndpoint(baseUrl: string): string {
  const normalized = baseUrl.replace(/\/+$/u, "");
  if (/\/responses$/iu.test(normalized)) return normalized;
  return endpoint(normalized, "responses");
}

function minimalOpenAiReasoningEffort(model: string): "none" | "minimal" | "low" | undefined {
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

export function buildOpenAiResponsesRequestBody(
  model: string,
  request: ModelRequest,
  options: { includeReasoning?: boolean } = {},
): Record<string, unknown> {
  const { instructions, input } = serializeResponsesInput(request.messages);
  const body: Record<string, unknown> = {
    model,
    stream: true,
    store: false,
    ...(instructions ? { instructions } : {}),
    input,
  };

  if (request.tools.length > 0) {
    body.tools = request.tools.map((tool) => ({
      type: "function",
      name: tool.name,
      description: tool.description,
      parameters: sanitizeToolSchema(tool.parameters),
      strict: false,
    }));
  }

  if (request.maxOutputTokens !== undefined) {
    body.max_output_tokens = request.maxOutputTokens;
  }

  if (request.temperature !== undefined) {
    body.temperature = request.temperature;
  }

  if (options.includeReasoning !== false) {
    if (request.thinking === false || request.reasoningEffort === "off") {
      const minimalEffort = minimalOpenAiReasoningEffort(model);
      if (minimalEffort) {
        body.reasoning = { effort: minimalEffort };
      }
    } else if (
      request.reasoningEffort === "low" ||
      request.reasoningEffort === "medium" ||
      request.reasoningEffort === "high"
    ) {
      body.reasoning = {
        effort: request.reasoningEffort,
        summary: "auto",
      };
    }
  }

  if (request.cacheControlMode !== "none" && request.sessionId?.trim()) {
    body.prompt_cache_key = request.sessionId.trim();
  }

  if (request.responseFormat?.type === "json_schema") {
    body.text = {
      format: {
        type: "json_schema",
        name: request.responseFormat.json_schema.name,
        strict: request.responseFormat.json_schema.strict,
        schema: request.responseFormat.json_schema.schema,
      },
    };
  }

  return body;
}

function responsesStopReason(
  eventType: string,
  responseObj: Record<string, unknown>,
  toolCallsPresent: boolean,
): string {
  const status = String(responseObj.status ?? "").toLowerCase();
  if (eventType === "response.incomplete" || status === "incomplete") {
    const details = asRecord(responseObj.incomplete_details);
    const reason = String(details.reason ?? "").toLowerCase();
    if (reason === "max_output_tokens" || reason === "length") return "truncated";
    if (reason === "content_filter") return "filtered";
    return "incomplete";
  }
  return toolCallsPresent ? "tool_calls" : "completed";
}

function providerErrorFromRawText(raw: string): { found: boolean; payload: unknown } {
  const trimmed = raw.trim();
  if (!trimmed) return { found: false, payload: undefined };
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    const record = asRecord(parsed);
    if ("error" in record && record.error != null) {
      return { found: true, payload: record.error };
    }
  } catch {
    // Ignore non-JSON tails.
  }
  return { found: false, payload: undefined };
}

export class OpenAiResponsesProvider implements ModelProvider {
  readonly profile;
  private readonly fetchImplementation: ProviderFetch;
  private supportsReasoningParam = true;

  constructor(profile: unknown, fetchImplementation: ProviderFetch = fetch) {
    this.profile = ProviderProfileSchema.parse(profile);
    this.fetchImplementation = fetchImplementation;
  }

  async *stream(
    request: ModelRequest,
    signal: AbortSignal,
    observeFrame?: ModelStreamObserver,
    onResponseStarted?: () => void,
    observeHttp?: ModelHttpObserver,
  ): AsyncIterable<ModelEvent> {
    const apiKey = resolveOptionalLoopbackApiKey(this.profile);
    const secrets = [apiKey ?? "", ...Object.values(this.profile.customHeaders ?? {})];
    const fetchResponses = (includeReasoning: boolean) => {
      const body = buildOpenAiResponsesRequestBody(this.profile.model, request, {
        includeReasoning,
      });
      return fetchProviderStream(
        this.fetchImplementation,
        responsesEndpoint(this.profile.baseUrl),
        {
          method: "POST",
          headers: {
            ...commonHeaders(this.profile, request.sessionId),
            ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}),
          },
          body: JSON.stringify(body),
          signal,
        },
        secrets,
        observeHttp,
      );
    };

    let response: Response;
    const requestedReasoning = this.supportsReasoningParam;
    try {
      response = await fetchResponses(requestedReasoning);
    } catch (error) {
      if (
        !requestedReasoning ||
        !(error instanceof ProviderStreamError) ||
        error.status !== 400 ||
        !/reasoning|effort/iu.test(error.message)
      ) {
        throw error;
      }
      signal.throwIfAborted();
      this.supportsReasoningParam = false;
      response = await fetchResponses(false);
    }

    const toolsByKey = new Map<string, PartialToolCall>();
    const toolsOrder: PartialToolCall[] = [];
    const registerTool = (
      itemId: string | undefined,
      outputIndex: number | undefined,
    ): PartialToolCall => {
      const idKey = itemId ? `id:${itemId}` : undefined;
      const idxKey = typeof outputIndex === "number" ? `idx:${outputIndex}` : undefined;
      const existing =
        (idKey ? toolsByKey.get(idKey) : undefined) ??
        (idxKey ? toolsByKey.get(idxKey) : undefined);
      if (existing) {
        if (idKey) toolsByKey.set(idKey, existing);
        if (idxKey) toolsByKey.set(idxKey, existing);
        return existing;
      }
      const created: PartialToolCall = { id: "", name: "", arguments: "" };
      toolsOrder.push(created);
      if (idKey) toolsByKey.set(idKey, created);
      if (idxKey) toolsByKey.set(idxKey, created);
      if (!idKey && !idxKey) toolsByKey.set(`anon:${toolsOrder.length}`, created);
      return created;
    };

    let finishReason: string | undefined;
    let sawResponseEvent = false;
    let responseStarted = false;
    let eventCount = 0;
    let charCount = 0;
    const diagnostics = { rawPreview: "", rawTail: "" };

    const markStarted = () => {
      sawResponseEvent = true;
      if (!responseStarted) {
        responseStarted = true;
        onResponseStarted?.();
      }
    };

    try {
      for await (const event of parseEventStream(response, diagnostics, observeFrame, signal)) {
        const trimmed = event.data.trim();
        if (!trimmed || trimmed === "[DONE]") continue;
        const raw = parseProviderJson(trimmed);
        const parsed = asRecord(raw);
        const eventType = String(parsed.type ?? event.event ?? "");

        if (eventType === "error") {
          throw providerStreamError(parsed.error ?? parsed, secrets);
        }

        if (eventType === "response.failed") {
          const responseObj = asRecord(parsed.response);
          throw providerStreamError(responseObj.error ?? parsed.error ?? parsed, secrets);
        }

        if (!eventType) {
          if ("error" in parsed && parsed.error != null) {
            throw providerStreamError(parsed.error, secrets);
          }
          continue;
        }

        eventCount++;
        markStarted();

        if (eventType === "response.output_text.delta") {
          const delta = typeof parsed.delta === "string" ? parsed.delta : "";
          if (delta) {
            charCount += delta.length;
            yield { type: "text", delta };
          }
          continue;
        }

        if (
          eventType === "response.reasoning_summary_text.delta" ||
          eventType === "response.reasoning_text.delta"
        ) {
          const delta = typeof parsed.delta === "string" ? parsed.delta : "";
          if (delta) {
            yield { type: "reasoning", delta };
          }
          continue;
        }

        if (eventType === "response.output_item.added") {
          const item = asRecord(parsed.item);
          if (item.type === "function_call") {
            const itemId = typeof item.id === "string" ? item.id : undefined;
            const outputIndex =
              typeof parsed.output_index === "number" ? parsed.output_index : undefined;
            const tool = registerTool(itemId, outputIndex);
            if (typeof item.call_id === "string" && item.call_id) tool.id = item.call_id;
            else if (itemId && !tool.id) tool.id = itemId;
            if (typeof item.name === "string" && item.name) tool.name = item.name;
            if (typeof item.arguments === "string" && item.arguments) {
              tool.arguments = item.arguments;
            }
            yield { type: "tool-call-progress" };
          }
          continue;
        }

        if (eventType === "response.function_call_arguments.delta") {
          const itemId = typeof parsed.item_id === "string" ? parsed.item_id : undefined;
          const outputIndex =
            typeof parsed.output_index === "number" ? parsed.output_index : undefined;
          const delta = typeof parsed.delta === "string" ? parsed.delta : "";
          if (delta) {
            const tool = registerTool(itemId, outputIndex);
            tool.arguments += delta;
            yield { type: "tool-call-progress" };
          }
          continue;
        }

        if (eventType === "response.function_call_arguments.done") {
          const itemId = typeof parsed.item_id === "string" ? parsed.item_id : undefined;
          const outputIndex =
            typeof parsed.output_index === "number" ? parsed.output_index : undefined;
          const tool = registerTool(itemId, outputIndex);
          if (typeof parsed.arguments === "string") tool.arguments = parsed.arguments;
          if (typeof parsed.name === "string" && parsed.name) tool.name = parsed.name;
          continue;
        }

        if (eventType === "response.output_item.done") {
          const item = asRecord(parsed.item);
          if (item.type === "function_call") {
            const itemId = typeof item.id === "string" ? item.id : undefined;
            const outputIndex =
              typeof parsed.output_index === "number" ? parsed.output_index : undefined;
            const tool = registerTool(itemId, outputIndex);
            if (typeof item.call_id === "string" && item.call_id) tool.id = item.call_id;
            else if (itemId && !tool.id) tool.id = itemId;
            if (typeof item.name === "string" && item.name) tool.name = item.name;
            if (typeof item.arguments === "string") tool.arguments = item.arguments;
          }
          continue;
        }

        if (eventType === "response.completed" || eventType === "response.incomplete") {
          const responseObj = asRecord(parsed.response);
          const usage = normalizeResponsesUsage(responseObj.usage ?? parsed.usage);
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

          if (toolsOrder.length === 0 && Array.isArray(responseObj.output)) {
            for (const rawItem of responseObj.output) {
              const item = asRecord(rawItem);
              if (item.type !== "function_call") continue;
              const callId =
                (typeof item.call_id === "string" && item.call_id) ||
                (typeof item.id === "string" && item.id) ||
                "";
              const name = typeof item.name === "string" ? item.name : "";
              const args =
                typeof item.arguments === "string"
                  ? item.arguments
                  : JSON.stringify(item.arguments ?? {});
              toolsOrder.push({ id: callId, name, arguments: args });
            }
          }

          const toolCallsPresent = toolsOrder.length > 0;
          const normalizedReason = responsesStopReason(eventType, responseObj, toolCallsPresent);
          if (normalizedReason === "tool_calls") {
            if (toolsOrder.length > 128) {
              throw new ProviderStreamError(
                "PROVIDER_ERROR",
                "The provider returned too many tool calls",
              );
            }
            for (const tool of toolsOrder) {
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
          toolsOrder.length = 0;
          toolsByKey.clear();
          finishReason = normalizedReason;
          yield {
            type: "finish",
            reason: normalizedReason,
            ...(toolCallsPresent ? { toolCallsPresent: true } : {}),
          };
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

    if (!sawResponseEvent) {
      const contentType = response.headers.get("content-type")?.trim() ?? "";
      const statusText = response.statusText.trim();
      const preview =
        redactProviderErrorText(diagnostics.rawPreview, secrets)
          .replace(/\s+/gu, " ")
          .trim()
          .slice(0, 240) || "<empty>";
      throw new ProviderStreamError(
        "PROVIDER_ERROR",
        `Invalid OpenAI Responses stream: HTTP ${response.status || "unknown"}${statusText ? ` ${statusText}` : ""}${contentType ? `, content-type ${contentType}` : ""}; no SSE response events; response: ${preview}`,
      );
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
      const summary = [
        `HTTP ${response.status || "unknown"}`,
        ...(provider ? [`provider ${provider}`] : []),
        ...(requestId ? [`request_id ${requestId}`] : []),
        ...(contentType ? [`content-type ${contentType}`] : []),
        `received ${eventCount} event${eventCount === 1 ? "" : "s"} and ${charCount} characters`,
      ].join("; ");
      throw new ProviderStreamError(
        "PROVIDER_ERROR",
        `The provider stream ended before a terminal marker (${summary}; no provider error details)`,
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
  }
}
