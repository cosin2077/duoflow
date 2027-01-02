import type {
  CanonicalMessage,
  ProviderProfile,
  ReasoningEffort,
  ToolDefinition,
} from "@duoflow/contracts";

export function isNormalModelCompletion(reason: string): boolean {
  return ["stop", "end_turn", "stop_sequence", "completed"].includes(reason.trim().toLowerCase());
}

export function isToolCallModelCompletion(reason: string): boolean {
  return ["tool_calls", "tool_use", "function_call"].includes(reason.trim().toLowerCase());
}

export type ModelContentPart =
  | { type: "text"; text: string }
  | { type: "image"; mediaType: string; data: string };

export type ModelMessage = Pick<
  CanonicalMessage,
  "role" | "reasoning" | "reasoningSignature" | "toolCalls" | "toolResult"
> & {
  content: string | ModelContentPart[];
  sourceMessageId?: CanonicalMessage["id"];
  /**
   * Marks per-request volatile tail messages (e.g. `<agent_status>`, transient recall,
   * one-shot runtime checkpoints) so providers keep cache breakpoints strictly on the
   * preceding stable prefix rather than caching or mutating the volatile tail.
   */
  ephemeral?: boolean;
};

export type PromptCacheControlMode = "default" | "read_only" | "none";

export interface ModelRequest {
  sessionId?: string;
  messages: ModelMessage[];
  tools: ToolDefinition[];
  maxOutputTokens?: number;
  temperature?: number;
  thinking?: false;
  reasoningEffort?: ReasoningEffort;
  /**
   * Controls provider-side prompt-cache markers / routing keys:
   * - `"default"` (default): normal main-loop cache breakpoints / `prompt_cache_key`.
   * - `"read_only"`: preserve shared-prefix read breakpoints / routing key without caching the volatile tail.
   * - `"none"`: disable prompt-cache markers and `prompt_cache_key` (for isolated one-shot calls).
   */
  cacheControlMode?: PromptCacheControlMode;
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
  | { type: "reasoning-signature"; delta: string }
  | { type: "tool-call-progress" }
  | { type: "tool-call"; id: string; name: string; arguments: Record<string, unknown> }
  | {
      type: "usage";
      inputTokens: number | null;
      outputTokens: number | null;
      totalTokens: number | null;
      cacheReadTokens?: number | null;
      cacheWriteTokens?: number | null;
      reasoningTokens?: number | null;
    }
  | { type: "finish"; reason: string; toolCallsPresent?: boolean; message?: string };

export interface ModelStreamFrame {
  data: string;
  event?: string;
  id?: string;
}

export type ModelStreamObserver = (frame: ModelStreamFrame) => void;

export type ModelHttpObservation =
  | {
      phase: "request";
      requestId: string;
      timestamp: number;
      url: string;
      method: string;
      body: string;
    }
  | { phase: "response"; requestId: string; timestamp: number; status: number }
  | { phase: "error"; requestId: string; timestamp: number; status?: number; code: string };
export type ModelHttpObserver = (event: ModelHttpObservation) => void;

export interface ModelProvider {
  readonly profile: ProviderProfile;
  stream(
    request: ModelRequest,
    signal: AbortSignal,
    observeFrame?: ModelStreamObserver,
    onResponseStarted?: () => void,
    observeHttp?: ModelHttpObserver,
  ): AsyncIterable<ModelEvent>;
}

export type ProviderFetch = typeof fetch;
