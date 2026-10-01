import type { ModelEvent, ModelProvider } from "@web-assist/agent-core";
import type { AgentRun } from "@web-assist/contracts";
import { createId } from "@web-assist/contracts";

export function instrumentModelProvider(
  provider: ModelProvider,
  findRun: (sessionId: string | undefined) => AgentRun["id"] | undefined,
  record: (runId: AgentRun["id"], type: string, data: unknown) => void,
): ModelProvider {
  return new Proxy(provider, {
    get(target, property, receiver) {
      if (property !== "stream") return Reflect.get(target, property, receiver);
      return (request: Parameters<ModelProvider["stream"]>[0], signal: AbortSignal) => {
        const runId = findRun(request.sessionId);
        if (!runId) return target.stream(request, signal);
        const requestId = createId("request");
        const startedAt = Date.now();
        const model = target.profile.model;
        try {
          record(runId, "model.request", { requestId, model, request, startedAt });
        } catch {
          // Recording is best-effort and cannot affect the request.
        }
        return (async function* () {
          let text = "";
          let reasoning = "";
          let textTruncated = false;
          let reasoningTruncated = false;
          let finishReason = "";
          const toolCalls: Array<Extract<ModelEvent, { type: "tool-call" }>> = [];
          let usage: Extract<ModelEvent, { type: "usage" }> | undefined;
          const snapshot = () => ({
            requestId,
            model,
            text,
            reasoning,
            toolCalls,
            usage,
            finishReason,
            durationMs: Math.max(0, Date.now() - startedAt),
            truncated: textTruncated || reasoningTruncated,
          });
          try {
            for await (const event of target.stream(request, signal)) {
              if (event.type === "text") {
                if (text.length < 4_000_000) text += event.delta.slice(0, 4_000_000 - text.length);
                if (text.length >= 4_000_000 && event.delta) textTruncated = true;
              } else if (event.type === "reasoning") {
                if (reasoning.length < 1_000_000)
                  reasoning += event.delta.slice(0, 1_000_000 - reasoning.length);
                if (reasoning.length >= 1_000_000 && event.delta) reasoningTruncated = true;
              } else if (event.type === "tool-call") {
                if (toolCalls.length < 128) toolCalls.push(event);
                else textTruncated = true;
              } else if (event.type === "usage") {
                usage = event;
              } else if (event.type === "finish") {
                finishReason = event.reason;
              }
              yield event;
            }
            try {
              record(runId, "model.response", snapshot());
            } catch {
              // Recording failures never affect provider transport.
            }
          } catch (error) {
            try {
              record(runId, "model.failure", {
                ...snapshot(),
                error:
                  error instanceof Error
                    ? { name: error.name, message: error.message }
                    : String(error),
              });
            } catch {
              // Preserve the original provider error.
            }
            throw error;
          }
        })();
      };
    },
  });
}
