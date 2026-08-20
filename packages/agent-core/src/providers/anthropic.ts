import { ProviderProfileSchema } from "@web-assist/contracts";
import { z } from "zod";

import { ProviderStreamError } from "./errors";
import { commonHeaders, endpoint, fetchProviderStream, requireApiKey } from "./shared";
import { parseEventStream, parseProviderJson } from "./sse";
import type { ModelEvent, ModelProvider, ModelRequest, ProviderFetch } from "./types";

const AnthropicEventSchema = z.object({ type: z.string() }).passthrough();

interface ToolBlock {
  id: string;
  name: string;
  input: string;
}

export class AnthropicProvider implements ModelProvider {
  readonly profile;

  constructor(
    profile: unknown,
    private readonly fetchImplementation: ProviderFetch = fetch,
  ) {
    this.profile = ProviderProfileSchema.parse(profile);
  }

  async *stream(request: ModelRequest, signal: AbortSignal): AsyncIterable<ModelEvent> {
    const apiKey = requireApiKey(this.profile);
    const response = await fetchProviderStream(
      this.fetchImplementation,
      endpoint(this.profile.baseUrl, "messages"),
      {
        method: "POST",
        signal,
        headers: {
          ...commonHeaders(this.profile),
          "anthropic-version": "2023-06-01",
          "x-api-key": apiKey,
        },
        body: JSON.stringify({
          model: this.profile.model,
          stream: true,
          max_tokens: request.maxOutputTokens ?? 4_096,
          messages: request.messages
            .filter(({ role }) => role !== "system")
            .map(({ role, content }) => ({ role, content })),
          tools: request.tools.map((tool) => ({
            name: tool.name,
            description: tool.description,
            input_schema: tool.parameters,
          })),
        }),
      },
      apiKey,
    );

    const tools = new Map<number, ToolBlock>();
    let inputTokens = 0;
    let outputTokens = 0;
    let finished = false;
    for await (const event of parseEventStream(response)) {
      const value = parseProviderJson(event.data);
      const base = AnthropicEventSchema.safeParse(value);
      if (!base.success) {
        throw new ProviderStreamError("PROVIDER_ERROR", "The Anthropic stream is invalid");
      }
      const record = value as Record<string, unknown>;
      switch (base.data.type) {
        case "message_start": {
          const message = record.message as Record<string, unknown> | undefined;
          const usage = message?.usage as Record<string, unknown> | undefined;
          inputTokens = typeof usage?.input_tokens === "number" ? usage.input_tokens : 0;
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
          }
          break;
        }
        case "content_block_delta": {
          const delta = record.delta as Record<string, unknown> | undefined;
          if (delta?.type === "text_delta" && typeof delta.text === "string") {
            yield { type: "text", delta: delta.text };
          } else if (delta?.type === "thinking_delta" && typeof delta.thinking === "string") {
            yield { type: "reasoning", delta: delta.thinking };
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
          }
          break;
        }
        case "content_block_stop": {
          const index = record.index;
          if (typeof index !== "number") break;
          const tool = tools.get(index);
          if (tool !== undefined) {
            const argumentsValue = parseProviderJson(tool.input || "{}");
            if (typeof argumentsValue !== "object" || argumentsValue === null) {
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
          };
          const delta = record.delta as Record<string, unknown> | undefined;
          yield {
            type: "finish",
            reason: typeof delta?.stop_reason === "string" ? delta.stop_reason : "stop",
          };
          finished = true;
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
