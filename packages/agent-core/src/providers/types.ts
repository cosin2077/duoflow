import type { CanonicalMessage, ProviderProfile, ToolDefinition } from "@web-assist/contracts";

export type ModelContentPart =
  | { type: "text"; text: string }
  | { type: "image"; mediaType: string; data: string };

export type ModelMessage = Pick<
  CanonicalMessage,
  "role" | "reasoning" | "toolCalls" | "toolResult"
> & {
  content: string | ModelContentPart[];
};

export interface ModelRequest {
  sessionId?: string;
  messages: ModelMessage[];
  tools: ToolDefinition[];
  maxOutputTokens?: number;
  temperature?: number;
  responseFormat?: {
    type: "json_schema";
    json_schema: {
      name: string;
      strict: true;
      schema: Record<string, unknown>;
    };
  };
}

export type ModelEvent =
  | { type: "text"; delta: string }
  | { type: "reasoning"; delta: string }
  | { type: "tool-call"; id: string; name: string; arguments: Record<string, unknown> }
  | { type: "usage"; inputTokens: number; outputTokens: number; totalTokens: number }
  | { type: "finish"; reason: string };

export interface ModelProvider {
  readonly profile: ProviderProfile;
  stream(request: ModelRequest, signal: AbortSignal): AsyncIterable<ModelEvent>;
}

export type ProviderFetch = typeof fetch;
