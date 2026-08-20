import { ProviderProfileSchema } from "@web-assist/contracts";
import { z } from "zod";

import { ProviderStreamError } from "./errors";
import { commonHeaders, endpoint, fetchProviderStream, requireApiKey } from "./shared";
import { parseEventStream, parseProviderJson } from "./sse";
import type { ModelEvent, ModelProvider, ModelRequest, ProviderFetch } from "./types";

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
              tool_calls: z.array(ToolDeltaSchema).optional(),
            })
            .passthrough(),
          finish_reason: z.string().nullable().optional(),
        })
        .passthrough(),
    ),
    usage: z
      .object({
        prompt_tokens: z.number().int().nonnegative(),
        completion_tokens: z.number().int().nonnegative(),
        total_tokens: z.number().int().nonnegative(),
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

export class OpenAiCompatibleProvider implements ModelProvider {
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
      endpoint(this.profile.baseUrl, "chat/completions"),
      {
        method: "POST",
        signal,
        headers: {
          ...commonHeaders(this.profile),
          authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model: this.profile.model,
          stream: true,
          stream_options: { include_usage: true },
          messages: request.messages.map(({ role, content }) => ({ role, content })),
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
        }),
      },
      apiKey,
    );

    const tools = new Map<number, PartialToolCall>();
    let finishReason: string | undefined;
    for await (const event of parseEventStream(response)) {
      if (event.data === "[DONE]") break;
      const parsed = OpenAiChunkSchema.safeParse(parseProviderJson(event.data));
      if (!parsed.success) {
        throw new ProviderStreamError("PROVIDER_ERROR", "The OpenAI-compatible stream is invalid");
      }
      const chunk = parsed.data;
      if (chunk.usage) {
        yield {
          type: "usage",
          inputTokens: chunk.usage.prompt_tokens,
          outputTokens: chunk.usage.completion_tokens,
          totalTokens: chunk.usage.total_tokens,
        };
      }
      for (const choice of chunk.choices) {
        if (choice.delta.content) yield { type: "text", delta: choice.delta.content };
        if (choice.delta.reasoning_content) {
          yield { type: "reasoning", delta: choice.delta.reasoning_content };
        }
        for (const delta of choice.delta.tool_calls ?? []) {
          const current = tools.get(delta.index) ?? { id: "", name: "", arguments: "" };
          if (delta.id) current.id = delta.id;
          if (delta.function?.name) current.name += delta.function.name;
          if (delta.function?.arguments) current.arguments += delta.function.arguments;
          tools.set(delta.index, current);
        }
        if (choice.finish_reason) {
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
          tools.clear();
          finishReason = choice.finish_reason;
        }
      }
    }
    if (!finishReason)
      throw new ProviderStreamError(
        "PROVIDER_ERROR",
        "The provider stream ended without a finish event",
      );
    yield { type: "finish", reason: finishReason };
  }
}
