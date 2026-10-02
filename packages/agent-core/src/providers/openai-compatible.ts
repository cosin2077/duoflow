import { createId, ProviderProfileSchema } from "@web-assist/contracts";
import { z } from "zod";

import { ProviderStreamError, redactProviderErrorText } from "./errors";
import { commonHeaders, endpoint, fetchProviderStream, requireApiKey } from "./shared";
import { parseEventStream, parseProviderJson } from "./sse";
import type {
  ModelContentPart,
  ModelEvent,
  ModelMessage,
  ModelProvider,
  ModelRequest,
  ModelStreamObserver,
  ProviderFetch,
} from "./types";

const ToolDeltaSchema = z
  .object({
    index: z.number().int().nonnegative(),
    id: z.string().optional(),
    function: z
      .object({ name: z.string().optional(), arguments: z.string().optional() })
      .passthrough()
      .optional(),
  })
  .passthrough();

const OpenAiChunkSchema = z
  .object({
    choices: z.array(
      z
        .object({
          delta: z
            .object({
              content: z.string().nullable().optional(),
              reasoning_content: z.string().nullable().optional(),
              reasoning: z.string().nullable().optional(),
              thinking: z.string().nullable().optional(),
              reasoning_details: z
                .array(z.object({ text: z.string().optional() }).passthrough())
                .optional(),
              tool_calls: z.array(ToolDeltaSchema).optional(),
            })
            .passthrough(),
          finish_reason: z.string().nullable().optional(),
          native_finish_reason: z.string().nullable().optional(),
        })
        .passthrough(),
    ),
    usage: z
      .object({
        prompt_tokens: z.number().int().nonnegative(),
        completion_tokens: z.number().int().nonnegative(),
        total_tokens: z.number().int().nonnegative(),
        prompt_tokens_details: z
          .object({ cached_tokens: z.number().int().nonnegative().optional() })
          .passthrough()
          .optional(),
        completion_tokens_details: z
          .object({ reasoning_tokens: z.number().int().nonnegative().optional() })
          .passthrough()
          .optional(),
      })
      .passthrough()
      .optional(),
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

function reasoningDelta(
  delta: z.infer<typeof OpenAiChunkSchema>["choices"][number]["delta"],
): string {
  for (const value of [delta.reasoning_content, delta.reasoning, delta.thinking]) {
    if (value) return value;
  }
  return (delta.reasoning_details ?? []).map(({ text }) => text ?? "").join("");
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
    ...(message.role === "assistant" && message.toolCalls
      ? {
          tool_calls: message.toolCalls.map((call) => ({
            id: call.id,
            type: "function",
            function: { name: call.name, arguments: JSON.stringify(call.arguments) },
          })),
        }
      : {}),
  };
}

export class OpenAiCompatibleProvider implements ModelProvider {
  readonly profile;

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
  ): AsyncIterable<ModelEvent> {
    const apiKey = requireApiKey(this.profile);
    const sessionId = request.sessionId?.trim() || createId("session");
    const response = await fetchProviderStream(
      this.fetchImplementation,
      endpoint(this.profile.baseUrl, "chat/completions"),
      {
        method: "POST",
        signal,
        headers: {
          ...commonHeaders(this.profile, sessionId),
          authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model: this.profile.model,
          stream: true,
          stream_options: { include_usage: true },
          messages: request.messages.map(openAiMessage),
          tools: request.tools.map((tool) => ({
            type: "function",
            function: {
              name: tool.name,
              description: tool.description,
              parameters: tool.parameters,
            },
          })),
          ...(request.maxOutputTokens === undefined
            ? {}
            : { max_completion_tokens: request.maxOutputTokens }),
          ...(request.temperature === undefined ? {} : { temperature: request.temperature }),
          ...(request.responseFormat === undefined
            ? {}
            : { response_format: request.responseFormat }),
        }),
      },
      [apiKey, ...Object.values(this.profile.customHeaders ?? {})],
    );

    const tools = new Map<number, PartialToolCall>();
    let finishReason: string | undefined;
    let sawChoiceEvent = false;
    let sawDone = false;
    const diagnostics = { rawPreview: "" };
    for await (const event of parseEventStream(response, diagnostics, observeFrame)) {
      if (event.data === "[DONE]") {
        sawDone = true;
        break;
      }
      const parsed = OpenAiChunkSchema.safeParse(parseProviderJson(event.data));
      if (!parsed.success) {
        throw new ProviderStreamError("PROVIDER_ERROR", "The OpenAI-compatible stream is invalid");
      }
      const chunk = parsed.data;
      if (chunk.choices.length > 0) sawChoiceEvent = true;
      if (chunk.usage) {
        const cacheRead = chunk.usage.prompt_tokens_details?.cached_tokens;
        const reasoning = chunk.usage.completion_tokens_details?.reasoning_tokens;
        yield {
          type: "usage",
          inputTokens: chunk.usage.prompt_tokens,
          outputTokens: chunk.usage.completion_tokens,
          totalTokens: chunk.usage.total_tokens,
          ...(cacheRead === undefined
            ? {}
            : {
                cacheReadTokens: cacheRead <= chunk.usage.prompt_tokens ? cacheRead : null,
              }),
          ...(reasoning === undefined ? {} : { reasoningTokens: reasoning }),
        };
      }
      for (const choice of chunk.choices) {
        if (choice.delta.content) yield { type: "text", delta: choice.delta.content };
        const reasoning = reasoningDelta(choice.delta);
        if (reasoning) yield { type: "reasoning", delta: reasoning };
        for (const delta of choice.delta.tool_calls ?? []) {
          const current = tools.get(delta.index) ?? { id: "", name: "", arguments: "" };
          if (delta.id) current.id = delta.id;
          if (delta.function?.name) current.name += delta.function.name;
          if (delta.function?.arguments) current.arguments += delta.function.arguments;
          tools.set(delta.index, current);
        }
        if (choice.finish_reason) {
          const upstreamReason = (
            choice.native_finish_reason ?? choice.finish_reason
          ).toLowerCase();
          if (retryableFailureReasons.has(upstreamReason)) {
            throw new ProviderStreamError(
              "PROVIDER_ERROR",
              `The upstream model stream failed (${upstreamReason})`,
              true,
            );
          }
          const toolCallsPresent = tools.size > 0;
          const allowsTools = new Set(["tool_calls", "function_call"]).has(
            choice.finish_reason.toLowerCase(),
          );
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
                argumentsValue === null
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
          finishReason = choice.finish_reason;
          yield {
            type: "finish",
            reason: finishReason,
            ...(toolCallsPresent ? { toolCallsPresent: true } : {}),
          };
        }
      }
    }
    if (!sawChoiceEvent) {
      const contentType = response.headers.get("content-type")?.trim() ?? "";
      const statusText = response.statusText.trim();
      const preview =
        redactProviderErrorText(diagnostics.rawPreview, [
          apiKey,
          ...Object.values(this.profile.customHeaders ?? {}),
        ])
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
      if (toolCallsPresent) {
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
            argumentsValue === null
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
        reason: toolCallsPresent ? "tool_calls" : "unknown",
        ...(toolCallsPresent ? { toolCallsPresent: true } : {}),
      };
      return;
    }
    if (!finishReason)
      throw new ProviderStreamError(
        "PROVIDER_ERROR",
        "The provider stream ended without a finish event",
      );
    // finish is emitted with the corresponding choice above.
  }
}
