import { ProviderProfileSchema } from "@web-assist/contracts";
import { z } from "zod";

import { ProviderStreamError } from "./errors";
import { commonHeaders, endpoint, fetchProviderStream, requireApiKey } from "./shared";
import { parseEventStream, parseProviderJson } from "./sse";
import type { ModelEvent, ModelProvider, ModelRequest, ProviderFetch } from "./types";

const GeminiChunkSchema = z
  .object({
    candidates: z
      .array(
        z
          .object({
            content: z
              .object({
                parts: z.array(
                  z
                    .object({
                      text: z.string().optional(),
                      thought: z.boolean().optional(),
                      functionCall: z
                        .object({
                          name: z.string(),
                          args: z.record(z.string(), z.unknown()),
                        })
                        .optional(),
                    })
                    .passthrough(),
                ),
              })
              .passthrough()
              .optional(),
            finishReason: z.string().optional(),
          })
          .passthrough(),
      )
      .default([]),
    usageMetadata: z
      .object({
        promptTokenCount: z.number().int().nonnegative().default(0),
        candidatesTokenCount: z.number().int().nonnegative().default(0),
        totalTokenCount: z.number().int().nonnegative().default(0),
      })
      .passthrough()
      .optional(),
  })
  .passthrough();

export class GeminiProvider implements ModelProvider {
  readonly profile;

  constructor(
    profile: unknown,
    private readonly fetchImplementation: ProviderFetch = fetch,
  ) {
    this.profile = ProviderProfileSchema.parse(profile);
  }

  async *stream(request: ModelRequest, signal: AbortSignal): AsyncIterable<ModelEvent> {
    const apiKey = requireApiKey(this.profile);
    const url = new URL(
      endpoint(
        this.profile.baseUrl,
        `models/${encodeURIComponent(this.profile.model)}:streamGenerateContent`,
      ),
    );
    url.searchParams.set("alt", "sse");
    const response = await fetchProviderStream(
      this.fetchImplementation,
      url.toString(),
      {
        method: "POST",
        signal,
        headers: { ...commonHeaders(this.profile), "x-goog-api-key": apiKey },
        body: JSON.stringify({
          contents: request.messages
            .filter(({ role }) => role !== "system")
            .map(({ role, content }) => ({
              role: role === "assistant" ? "model" : "user",
              parts: [{ text: content }],
            })),
          tools: request.tools.length
            ? [
                {
                  functionDeclarations: request.tools.map((tool) => ({
                    name: tool.name,
                    description: tool.description,
                    parameters: tool.parameters,
                  })),
                },
              ]
            : undefined,
        }),
      },
      apiKey,
    );

    let toolIndex = 0;
    let finished = false;
    for await (const event of parseEventStream(response)) {
      const parsed = GeminiChunkSchema.safeParse(parseProviderJson(event.data));
      if (!parsed.success) {
        throw new ProviderStreamError("PROVIDER_ERROR", "The Gemini stream is invalid");
      }
      for (const candidate of parsed.data.candidates) {
        for (const part of candidate.content?.parts ?? []) {
          if (part.text) {
            yield { type: part.thought ? "reasoning" : "text", delta: part.text };
          }
          if (part.functionCall) {
            toolIndex += 1;
            yield {
              type: "tool-call",
              id: `gemini_tool_${toolIndex}`,
              name: part.functionCall.name,
              arguments: part.functionCall.args,
            };
          }
        }
        if (parsed.data.usageMetadata) {
          yield {
            type: "usage",
            inputTokens: parsed.data.usageMetadata.promptTokenCount,
            outputTokens: parsed.data.usageMetadata.candidatesTokenCount,
            totalTokens: parsed.data.usageMetadata.totalTokenCount,
          };
        }
        if (candidate.finishReason) {
          yield { type: "finish", reason: candidate.finishReason.toLowerCase() };
          finished = true;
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
