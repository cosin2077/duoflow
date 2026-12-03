export interface ExportLatestRequestInput {
  conversationId: string;
  runId?: string | undefined;
  requestId: string;
  timestamp: string;
  model: string;
  providerKind: string;
  body: Record<string, unknown>;
  recorded?: {
    timestamp?: unknown;
    traceId?: unknown;
    requestId?: unknown;
    attempt?: unknown;
    model?: unknown;
    providerKind?: unknown;
    body?: Record<string, unknown>;
    response?: Record<string, unknown>;
  };
}

export interface ExportedLatestRequestPayload {
  schemaVersion: 3;
  source: "rebuilt-on-demand";
  timestamp: string;
  conversationId: string;
  runId?: string;
  requestId: string;
  model: string;
  providerKind: string;
  body: Record<string, unknown>;
  lastRecordedExchange?: {
    timestamp?: string;
    traceId?: string;
    requestId?: string;
    attempt?: number;
    model?: string;
    providerKind?: string;
    bodySummary: {
      messageCount: number;
      toolCount: number;
      omittedReason: "deduplicated-with-top-level-body";
    };
    response?: Record<string, unknown>;
  };
}

export function buildExportedLlmRequestPayload(
  input: ExportLatestRequestInput,
): ExportedLatestRequestPayload {
  const recordedBody = input.recorded?.body;
  const recordedMessages = Array.isArray(recordedBody?.messages)
    ? recordedBody.messages.length
    : Array.isArray(recordedBody?.input)
      ? recordedBody.input.length +
        (typeof recordedBody.instructions === "string" && recordedBody.instructions ? 1 : 0)
      : 0;
  const recordedTools = Array.isArray(recordedBody?.tools) ? recordedBody.tools.length : 0;

  return {
    schemaVersion: 3,
    source: "rebuilt-on-demand",
    timestamp: input.timestamp,
    conversationId: input.conversationId,
    ...(input.runId ? { runId: input.runId } : {}),
    requestId: input.requestId,
    model: input.model,
    providerKind: input.providerKind,
    body: input.body,
    ...(input.recorded
      ? {
          lastRecordedExchange: {
            ...(typeof input.recorded.timestamp === "string"
              ? { timestamp: input.recorded.timestamp }
              : {}),
            ...(typeof input.recorded.traceId === "string"
              ? { traceId: input.recorded.traceId }
              : {}),
            ...(typeof input.recorded.requestId === "string"
              ? { requestId: input.recorded.requestId }
              : {}),
            ...(typeof input.recorded.attempt === "number"
              ? { attempt: input.recorded.attempt }
              : {}),
            ...(typeof input.recorded.model === "string" ? { model: input.recorded.model } : {}),
            ...(typeof input.recorded.providerKind === "string"
              ? { providerKind: input.recorded.providerKind }
              : {}),
            bodySummary: {
              messageCount: recordedMessages,
              toolCount: recordedTools,
              omittedReason: "deduplicated-with-top-level-body",
            },
            ...(input.recorded.response ? { response: input.recorded.response } : {}),
          },
        }
      : {}),
  };
}
