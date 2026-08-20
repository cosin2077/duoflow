import type { CanonicalMessage, ProviderProfile, ToolDefinition } from "@web-assist/contracts";

export interface ModelRequest {
  messages: CanonicalMessage[];
  tools: ToolDefinition[];
  maxOutputTokens?: number;
  temperature?: number;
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
