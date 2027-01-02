import { createId, ProviderProfileSchema } from "@duoflow/contracts";
import { z } from "zod";
import { ProviderStreamError, providerStreamError } from "./errors";
import {
  commonHeaders,
  endpoint,
  fetchProviderStream,
  requireApiKey,
  sanitizeToolCallArgumentsForModel,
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

const AnthropicEventSchema = z.object({ type: z.string() }).passthrough();

interface ToolBlock {
  id: string;
  name: string;
  input: string;
}

type AnthropicContentBlock =
  | { type: "thinking"; thinking: string; signature: string }
  | { type: "text"; text: string }
  | {
      type: "image";
      source: { type: "base64"; media_type: string; data: string };
    }
  | { type: "tool_use"; id: string; name: string; input: Record<string, unknown> }
  | { type: "tool_result"; tool_use_id: string; content: string };

interface AnthropicMessage {
  role: "user" | "assistant";
  content: string | AnthropicContentBlock[];
}

interface StableBlockLocation {
  messageIndex: number;
  blockIndex?: number;
}

function anthropicContent(content: ModelMessage["content"]): string | AnthropicContentBlock[] {
  if (typeof content === "string") return content;
  return content.map(
    (part: ModelContentPart): AnthropicContentBlock =>
      part.type === "text"
        ? { type: "text", text: part.text }
        : {
            type: "image",
            source: { type: "base64", media_type: part.mediaType, data: part.data },
          },
  );
}

function modelText(content: ModelMessage["content"]): string {
  if (typeof content === "string") return content;
  return content
    .filter((part): part is Extract<ModelContentPart, { type: "text" }> => part.type === "text")
    .map(({ text }) => text)
    .join("\n");
}

function isCacheableAnthropicBlock(block: AnthropicContentBlock): boolean {
  return block.type !== "thinking";
}

function lastCacheableBlockIndex(blocks: readonly AnthropicContentBlock[]): number | undefined {
  for (let idx = blocks.length - 1; idx >= 0; idx -= 1) {
    const block = blocks[idx];
    if (block && isCacheableAnthropicBlock(block)) return idx;
  }
  return undefined;
}

function applyCacheControlToLocation(
  items: AnthropicMessage[],
  location: StableBlockLocation | undefined,
): void {
  if (!location) return;
  const target = items[location.messageIndex];
  if (!target) return;
  if (typeof target.content === "string") {
    if (!target.content) return;
    target.content = [
      {
        type: "text",
        text: target.content,
        cache_control: { type: "ephemeral" },
      } as AnthropicContentBlock,
    ];
    return;
  }
  const blockIndex =
    location.blockIndex !== undefined
      ? location.blockIndex
      : lastCacheableBlockIndex(target.content);
  if (blockIndex === undefined) return;
  const block = target.content[blockIndex];
  if (!block || !isCacheableAnthropicBlock(block)) return;
  (block as AnthropicContentBlock & { cache_control?: unknown }).cache_control = {
    type: "ephemeral",
  };
}

function anthropicRequestMessages(messages: ModelMessage[]): {
  items: AnthropicMessage[];
  lastStableLocation?: StableBlockLocation;
} {
  const mapped: AnthropicMessage[] = [];
  let lastStableLocation: StableBlockLocation | undefined;
  for (const message of messages) {
    if (message.role === "system") continue;
    const isStable = message.ephemeral !== true;
    if (message.role === "tool") {
      if (!message.toolResult) {
        throw new ProviderStreamError("PROVIDER_ERROR", "A tool message has no linked tool result");
      }
      const block: AnthropicContentBlock = {
        type: "tool_result",
        tool_use_id: message.toolResult.toolCallId,
        content: message.toolResult.result,
      };
      const previous = mapped.at(-1);
      if (
        previous?.role === "user" &&
        Array.isArray(previous.content) &&
        previous.content.every(({ type }) => type === "tool_result")
      ) {
        previous.content.push(block);
        if (isStable) {
          lastStableLocation = {
            messageIndex: mapped.length - 1,
            blockIndex: previous.content.length - 1,
          };
        }
      } else {
        mapped.push({ role: "user", content: [block] });
        if (isStable) {
          lastStableLocation = { messageIndex: mapped.length - 1, blockIndex: 0 };
        }
      }
      continue;
    }
    if (
      message.role === "assistant" &&
      ((message.toolCalls && message.toolCalls.length > 0) ||
        (message.reasoning && message.reasoningSignature))
    ) {
      const text = modelText(message.content);
      const content: AnthropicContentBlock[] = [
        ...(message.reasoning && message.reasoningSignature
          ? [
              {
                type: "thinking" as const,
                thinking: message.reasoning,
                signature: message.reasoningSignature,
              },
            ]
          : []),
        ...(text ? [{ type: "text" as const, text }] : []),
        ...(message.toolCalls ?? []).map((call) => ({
          type: "tool_use" as const,
          id: call.id,
          name: call.name,
          input: sanitizeToolCallArgumentsForModel(call.arguments),
        })),
      ];
      mapped.push({ role: "assistant", content });
      if (isStable) {
        const blockIndex = lastCacheableBlockIndex(content);
        if (blockIndex !== undefined) {
          lastStableLocation = { messageIndex: mapped.length - 1, blockIndex };
        }
      }
      continue;
    }
    const mappedContent = anthropicContent(message.content);
    const previous = mapped.at(-1);
    if (message.role === "user" && previous?.role === "user") {
      const prevBlocks: AnthropicContentBlock[] =
        typeof previous.content === "string"
          ? [{ type: "text", text: previous.content }]
          : previous.content;
      const nextBlocks: AnthropicContentBlock[] =
        typeof mappedContent === "string" ? [{ type: "text", text: mappedContent }] : mappedContent;
      previous.content = [...prevBlocks, ...nextBlocks];
      if (isStable) {
        const blockIndex = lastCacheableBlockIndex(previous.content);
        if (blockIndex !== undefined) {
          lastStableLocation = { messageIndex: mapped.length - 1, blockIndex };
        }
      }
      continue;
    }
    mapped.push({ role: message.role, content: mappedContent });
    if (isStable) {
      if (typeof mappedContent === "string") {
        if (mappedContent) {
          lastStableLocation = { messageIndex: mapped.length - 1 };
        }
      } else {
        const blockIndex = lastCacheableBlockIndex(mappedContent);
        if (blockIndex !== undefined) {
          lastStableLocation = { messageIndex: mapped.length - 1, blockIndex };
        }
      }
    }
  }
  return {
    items: mapped,
    ...(lastStableLocation === undefined ? {} : { lastStableLocation }),
  };
}

export class AnthropicProvider implements ModelProvider {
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
    onResponseStarted?: () => void,
    observeHttp?: ModelHttpObserver,
  ): AsyncIterable<ModelEvent> {
    if (request.responseFormat !== undefined) {
      throw new ProviderStreamError(
        "PROVIDER_ERROR",
        "Anthropic does not support response_format JSON Schema structured output",
      );
    }
    const apiKey = requireApiKey(this.profile);
    const sessionId = request.sessionId?.trim() || createId("session");
    const includeCacheControl = request.cacheControlMode !== "none";
    const response = await fetchProviderStream(
      this.fetchImplementation,
      endpoint(this.profile.baseUrl, "messages"),
      {
        method: "POST",
        signal,
        headers: {
          ...commonHeaders(this.profile, sessionId),
          "anthropic-version": "2023-06-01",
          "x-api-key": apiKey,
        },
        body: JSON.stringify({
          model: this.profile.model,
          stream: true,
          max_tokens: request.maxOutputTokens ?? 4_096,
          ...(request.thinking === false || request.reasoningEffort === "off"
            ? { thinking: { type: "disabled" } }
            : request.reasoningEffort === "low"
              ? { thinking: { type: "enabled", budget_tokens: 2_048 } }
              : request.reasoningEffort === "medium"
                ? { thinking: { type: "enabled", budget_tokens: 8_192 } }
                : request.reasoningEffort === "high"
                  ? { thinking: { type: "enabled", budget_tokens: 16_384 } }
                  : {}),
          ...(request.messages.some(({ role }) => role === "system")
            ? {
                system: [
                  {
                    type: "text",
                    text: request.messages
                      .filter(({ role }) => role === "system")
                      .map(({ content }) => modelText(content))
                      .join("\n\n"),
                    ...(includeCacheControl ? { cache_control: { type: "ephemeral" } } : {}),
                  },
                ],
              }
            : {}),
          messages: (() => {
            const { items, lastStableLocation } = anthropicRequestMessages(request.messages);
            if (!includeCacheControl) return items;
            // In `"read_only"` mode (e.g. shared-prefix compaction), keep the breakpoint on the
            // second-to-last message so the one-shot compaction tail is excluded from caching.
            // In `"default"` mode, place the breakpoint on the last stable (non-ephemeral) block
            // so the latest tool_result is cached immediately without caching volatile tails
            // (`<agent_status>`, transient recall/checkpoints).
            if (request.cacheControlMode === "read_only") {
              if (items.length >= 2) {
                applyCacheControlToLocation(items, { messageIndex: items.length - 2 });
              }
            } else if (items.length >= 2) {
              applyCacheControlToLocation(items, lastStableLocation);
            }
            return items;
          })(),
          tools: request.tools.map((tool, index) => ({
            name: tool.name,
            description: tool.description,
            input_schema: tool.parameters,
            ...(includeCacheControl && index === request.tools.length - 1
              ? { cache_control: { type: "ephemeral" } }
              : {}),
          })),
        }),
      },
      [apiKey, ...Object.values(this.profile.customHeaders ?? {})],
      observeHttp,
    );

    const tools = new Map<number, ToolBlock>();
    let inputTokens = 0;
    let outputTokens = 0;
    let cacheReadTokens = 0;
    let cacheWriteTokens = 0;
    let finished = false;
    let responseStarted = false;
    for await (const event of parseEventStream(response, undefined, observeFrame, signal)) {
      const value = parseProviderJson(event.data);
      const base = AnthropicEventSchema.safeParse(value);
      if (!base.success) {
        throw new ProviderStreamError("PROVIDER_ERROR", "The Anthropic stream is invalid");
      }
      if (!responseStarted && base.data.type !== "ping" && base.data.type !== "error") {
        responseStarted = true;
        onResponseStarted?.();
      }
      const record = value as Record<string, unknown>;
      switch (base.data.type) {
        case "error": {
          const error = record.error as Record<string, unknown> | undefined;
          const type = typeof error?.type === "string" ? error.type : "provider_error";
          const status =
            type === "overloaded_error"
              ? 529
              : type === "api_error"
                ? 500
                : type === "rate_limit_error"
                  ? 429
                  : undefined;
          throw providerStreamError(
            { error: record.error, code: type, ...(status === undefined ? {} : { status }) },
            [apiKey, ...Object.values(this.profile.customHeaders ?? {})],
          );
        }
        case "message_stop":
          if (!finished)
            throw new ProviderStreamError(
              "PROVIDER_ERROR",
              "Anthropic ended without a stop reason",
            );
          return;
        case "message_start": {
          const message = record.message as Record<string, unknown> | undefined;
          const usage = message?.usage as Record<string, unknown> | undefined;
          const uncached = typeof usage?.input_tokens === "number" ? usage.input_tokens : 0;
          cacheReadTokens =
            typeof usage?.cache_read_input_tokens === "number" ? usage.cache_read_input_tokens : 0;
          cacheWriteTokens =
            typeof usage?.cache_creation_input_tokens === "number"
              ? usage.cache_creation_input_tokens
              : 0;
          inputTokens = uncached + cacheReadTokens + cacheWriteTokens;
          break;
        }
        case "content_block_start": {
          const block = record.content_block as Record<string, unknown> | undefined;
          if (block?.type === "tool_use") {
            const index = record.index;
            if (
              typeof index !== "number" ||
              typeof block.id !== "string" ||
              typeof block.name !== "string"
            ) {
              throw new ProviderStreamError(
                "PROVIDER_ERROR",
                "The Anthropic tool block is invalid",
              );
            }
            tools.set(index, { id: block.id, name: block.name, input: "" });
            yield { type: "tool-call-progress" };
          }
          break;
        }
        case "content_block_delta": {
          const delta = record.delta as Record<string, unknown> | undefined;
          if (delta?.type === "text_delta" && typeof delta.text === "string") {
            yield { type: "text", delta: delta.text };
          } else if (delta?.type === "thinking_delta" && typeof delta.thinking === "string") {
            yield { type: "reasoning", delta: delta.thinking };
          } else if (delta?.type === "signature_delta" && typeof delta.signature === "string") {
            yield { type: "reasoning-signature", delta: delta.signature };
          } else if (delta?.type === "input_json_delta" && typeof delta.partial_json === "string") {
            const index = record.index;
            if (typeof index !== "number" || !tools.has(index)) {
              throw new ProviderStreamError(
                "PROVIDER_ERROR",
                "The Anthropic tool delta has no tool block",
              );
            }
            const tool = tools.get(index);
            if (tool) tool.input += delta.partial_json;
            if (delta.partial_json) yield { type: "tool-call-progress" };
          }
          break;
        }
        case "content_block_stop": {
          const index = record.index;
          if (typeof index !== "number") break;
          const tool = tools.get(index);
          if (tool !== undefined) {
            const argumentsValue = parseProviderJson(tool.input || "{}");
            if (
              typeof argumentsValue !== "object" ||
              argumentsValue === null ||
              Array.isArray(argumentsValue)
            ) {
              throw new ProviderStreamError(
                "PROVIDER_ERROR",
                "The Anthropic tool input is invalid",
              );
            }
            yield {
              type: "tool-call",
              id: tool.id,
              name: tool.name,
              arguments: argumentsValue as Record<string, unknown>,
            };
            tools.delete(index);
          }
          break;
        }
        case "message_delta": {
          const usage = record.usage as Record<string, unknown> | undefined;
          outputTokens = typeof usage?.output_tokens === "number" ? usage.output_tokens : 0;
          yield {
            type: "usage",
            inputTokens,
            outputTokens,
            totalTokens: inputTokens + outputTokens,
            ...(cacheReadTokens > 0 ? { cacheReadTokens } : {}),
            ...(cacheWriteTokens > 0 ? { cacheWriteTokens } : {}),
          };
          const delta = record.delta as Record<string, unknown> | undefined;
          if (typeof delta?.stop_reason === "string" && delta.stop_reason) {
            yield { type: "finish", reason: delta.stop_reason };
            finished = true;
          }
          break;
        }
      }
    }
    if (!finished)
      throw new ProviderStreamError(
        "PROVIDER_ERROR",
        "The provider stream ended without a finish event",
      );
  }
}
