import { createId, ProviderProfileSchema } from "@duoflow/contracts";
import { z } from "zod";
import { ProviderStreamError, providerStreamError } from "./errors";
import {
  commonHeaders,
  endpoint,
  fetchProviderStream,
  requireApiKey,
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
                          id: z.string().min(1).optional(),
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
            finishMessage: z.string().optional(),
          })
          .passthrough(),
      )
      .default([]),
    usageMetadata: z
      .object({
        promptTokenCount: z.number().int().nonnegative().default(0),
        candidatesTokenCount: z.number().int().nonnegative().default(0),
        totalTokenCount: z.number().int().nonnegative().default(0),
        cachedContentTokenCount: z.number().int().nonnegative().optional(),
      })
      .passthrough()
      .optional(),
  })
  .passthrough();

type GeminiPart =
  | { text: string }
  | { inlineData: { mimeType: string; data: string } }
  | { functionCall: { id: string; name: string; args: Record<string, unknown> } }
  | {
      functionResponse: {
        id: string;
        name: string;
        response: { result: string };
      };
    };

interface GeminiContent {
  role: "user" | "model";
  parts: GeminiPart[];
}

function geminiParts(content: ModelMessage["content"]): GeminiPart[] {
  if (typeof content === "string") return content ? [{ text: content }] : [];
  return content.map(
    (part: ModelContentPart): GeminiPart =>
      part.type === "text"
        ? { text: part.text }
        : { inlineData: { mimeType: part.mediaType, data: part.data } },
  );
}

function modelText(content: ModelMessage["content"]): string {
  if (typeof content === "string") return content;
  return content
    .filter((part): part is Extract<ModelContentPart, { type: "text" }> => part.type === "text")
    .map(({ text }) => text)
    .join("\n");
}

const GEMINI_UNSUPPORTED_SCHEMA_KEYS = new Set([
  "additionalProperties",
  "$defs",
  "definitions",
  "default",
  "const",
  "exclusiveMinimum",
  "exclusiveMaximum",
  "uniqueItems",
  "minProperties",
  "maxProperties",
  "patternProperties",
]);

function sanitizeGeminiToolSchema(schema: unknown): unknown {
  const base = sanitizeToolSchema(schema);
  const stripUnsupported = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(stripUnsupported);
    if (node === null || typeof node !== "object") return node;
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
      if (key === "properties" && value && typeof value === "object" && !Array.isArray(value)) {
        out.properties = Object.fromEntries(
          Object.entries(value as Record<string, unknown>).map(([propName, propSchema]) => [
            propName,
            stripUnsupported(propSchema),
          ]),
        );
        continue;
      }
      if (key === "const" && (typeof value === "string" || typeof value === "number")) {
        if (!("enum" in out)) out.enum = [String(value)];
        continue;
      }
      if (GEMINI_UNSUPPORTED_SCHEMA_KEYS.has(key)) continue;
      out[key] = stripUnsupported(value);
    }
    return out;
  };
  return stripUnsupported(base);
}

function geminiContents(messages: ModelMessage[]): GeminiContent[] {
  // Gemini requires functionResponse.name to exactly match the corresponding functionCall.name.
  // Deferred tool calls (e.g. `call_tool`) resolve to the target tool's name in toolResult.name
  // while assistant.toolCalls keeps the wire name ("call_tool"), so map by toolCallId first.
  const wireCallNameById = new Map<string, string>();
  for (const message of messages) {
    if (message.role !== "assistant") continue;
    for (const call of message.toolCalls ?? []) {
      wireCallNameById.set(call.id, call.name);
    }
  }
  return messages.flatMap((message): GeminiContent[] => {
    if (message.role === "system") return [];
    if (message.role === "tool") {
      if (!message.toolResult) {
        throw new ProviderStreamError("PROVIDER_ERROR", "A tool message has no linked tool result");
      }
      return [
        {
          role: "user",
          parts: [
            {
              functionResponse: {
                id: message.toolResult.toolCallId,
                name:
                  wireCallNameById.get(message.toolResult.toolCallId) ?? message.toolResult.name,
                response: { result: message.toolResult.result },
              },
            },
          ],
        },
      ];
    }
    return [
      {
        role: message.role === "assistant" ? "model" : "user",
        parts: [
          ...geminiParts(message.content),
          ...(message.role === "assistant"
            ? (message.toolCalls ?? []).map((call) => ({
                functionCall: {
                  id: call.id,
                  name: call.name,
                  args: sanitizeToolCallArgumentsForModel(call.arguments),
                },
              }))
            : []),
        ],
      },
    ];
  });
}

export class GeminiProvider implements ModelProvider {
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
    const apiKey = requireApiKey(this.profile);
    const sessionId = request.sessionId?.trim() || createId("session");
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
        headers: { ...commonHeaders(this.profile, sessionId), "x-goog-api-key": apiKey },
        body: JSON.stringify({
          ...(request.messages.some(({ role }) => role === "system")
            ? {
                systemInstruction: {
                  parts: [
                    {
                      text: request.messages
                        .filter(({ role }) => role === "system")
                        .map(({ content }) => modelText(content))
                        .join("\n\n"),
                    },
                  ],
                },
              }
            : {}),
          contents: geminiContents(request.messages),
          tools: request.tools.length
            ? [
                {
                  functionDeclarations: request.tools.map((tool) => ({
                    name: tool.name,
                    description: tool.description,
                    parameters: sanitizeGeminiToolSchema(tool.parameters),
                  })),
                },
              ]
            : undefined,
          ...(request.maxOutputTokens === undefined &&
          request.responseFormat === undefined &&
          request.temperature === undefined &&
          request.reasoningEffort === undefined &&
          request.thinking !== false
            ? {}
            : {
                generationConfig: {
                  ...(request.maxOutputTokens === undefined
                    ? {}
                    : { maxOutputTokens: request.maxOutputTokens }),
                  ...(request.temperature === undefined
                    ? {}
                    : { temperature: request.temperature }),
                  ...(request.thinking === false || request.reasoningEffort === "off"
                    ? {
                        thinkingConfig: {
                          thinkingBudget: 0,
                        },
                      }
                    : request.reasoningEffort === undefined
                      ? {}
                      : {
                          thinkingConfig: {
                            thinkingBudget:
                              request.reasoningEffort === "low"
                                ? 2_048
                                : request.reasoningEffort === "medium"
                                  ? 8_192
                                  : 24_576,
                          },
                        }),
                  ...(request.responseFormat === undefined
                    ? {}
                    : {
                        responseMimeType: "application/json",
                        responseJsonSchema: request.responseFormat.json_schema.schema,
                      }),
                },
              }),
        }),
      },
      [apiKey, ...Object.values(this.profile.customHeaders ?? {})],
      observeHttp,
    );

    const callScope = createId("tool");
    let toolIndex = 0;
    const callIds = new Set<string>();
    let finished = false;
    let responseStarted = false;
    let hasToolCalls = false;
    for await (const event of parseEventStream(response, undefined, observeFrame, signal)) {
      const payload = parseProviderJson(event.data);
      if (payload !== null && typeof payload === "object" && "error" in payload) {
        const error = payload.error as Record<string, unknown> | undefined;
        throw providerStreamError({ error: payload.error, status: error?.code }, [
          apiKey,
          ...Object.values(this.profile.customHeaders ?? {}),
        ]);
      }
      const parsed = GeminiChunkSchema.safeParse(payload);
      if (!parsed.success) {
        throw new ProviderStreamError("PROVIDER_ERROR", "The Gemini stream is invalid");
      }
      if (!responseStarted && parsed.data.candidates.length > 0) {
        responseStarted = true;
        onResponseStarted?.();
      }
      for (const candidate of parsed.data.candidates) {
        for (const part of candidate.content?.parts ?? []) {
          if (part.text) {
            yield { type: part.thought ? "reasoning" : "text", delta: part.text };
          }
          if (part.functionCall) {
            hasToolCalls = true;
            toolIndex += 1;
            const id = part.functionCall.id ?? `${callScope}_${toolIndex}`;
            if (callIds.has(id))
              throw new ProviderStreamError(
                "PROVIDER_ERROR",
                "Gemini returned duplicate tool call identities",
              );
            callIds.add(id);
            yield {
              type: "tool-call",
              id,
              name: part.functionCall.name,
              arguments: part.functionCall.args,
            };
          }
        }
        if (parsed.data.usageMetadata) {
          const cached = parsed.data.usageMetadata.cachedContentTokenCount;
          yield {
            type: "usage",
            inputTokens: parsed.data.usageMetadata.promptTokenCount,
            outputTokens: parsed.data.usageMetadata.candidatesTokenCount,
            totalTokens: parsed.data.usageMetadata.totalTokenCount,
            ...(cached !== undefined &&
            cached > 0 &&
            cached <= parsed.data.usageMetadata.promptTokenCount
              ? { cacheReadTokens: cached }
              : {}),
          };
        }
        if (candidate.finishReason) {
          yield {
            type: "finish",
            reason:
              hasToolCalls && candidate.finishReason.toUpperCase() === "STOP"
                ? "tool_calls"
                : candidate.finishReason.toLowerCase(),
            ...(hasToolCalls ? { toolCallsPresent: true } : {}),
            ...(candidate.finishMessage?.trim()
              ? { message: candidate.finishMessage.trim().slice(0, 400) }
              : {}),
          };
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
