import type { ModelEvent, ModelHttpObservation, ModelProvider } from "@web-assist/agent-core";
import type { AgentRun } from "@web-assist/contracts";
import { createId } from "@web-assist/contracts";
import { createResponseAccumulator } from "./response";

export function instrumentModelProvider(
  provider: ModelProvider,
  findRun: (sessionId: string | undefined) => AgentRun["id"] | undefined,
  record: (runId: AgentRun["id"], type: string, data: unknown, secrets?: readonly string[]) => void,
  captureMode: (runId: AgentRun["id"]) => "off" | "requests" | "full" = () => "full",
): ModelProvider {
  return new Proxy(provider, {
    get(target, property, receiver) {
      if (property !== "stream") return Reflect.get(target, property, receiver);
      return (
        request: Parameters<ModelProvider["stream"]>[0],
        signal: AbortSignal,
        callerFrame?: Parameters<ModelProvider["stream"]>[2],
        started?: Parameters<ModelProvider["stream"]>[3],
        callerHttp?: Parameters<ModelProvider["stream"]>[4],
      ) => {
        const runId = findRun(request.sessionId);
        if (!runId) return target.stream(request, signal, callerFrame, started, callerHttp);
        const logicalRequestId = createId("request");
        const startedAt = Date.now();
        const model = target.profile.model;
        const secrets = [
          target.profile.apiKey ?? "",
          ...Object.values(target.profile.customHeaders ?? {}),
        ].filter(Boolean);
        const safeRecord = (type: string, data: unknown) => {
          try {
            record(runId, type, data, secrets);
          } catch {
            /* Capture cannot change the provider. */
          }
        };
        let requestId: string = logicalRequestId;
        let attempt = 0;
        const mode = captureMode(runId);
        const response =
          mode === "full" ? createResponseAccumulator(target.profile.kind) : undefined;
        const observeFrame: Parameters<ModelProvider["stream"]>[2] = (frame) => {
          try {
            callerFrame?.(frame);
          } catch {
            /* Caller observer cannot alter capture. */
          }
          try {
            if (frame.data.trim() !== "[DONE]") response?.add(JSON.parse(frame.data));
          } catch {
            /* Provider reports invalid framing. */
          }
        };
        const observe = (event: ModelHttpObservation) => {
          try {
            callerHttp?.(event);
          } catch {
            /* Observers are isolated. */
          }
          if (event.phase === "request") {
            requestId = event.requestId;
            attempt++;
            safeRecord("model.actual_request", { requestId, logicalRequestId, attempt });
            if (mode === "off") return;
            let body: unknown;
            try {
              body = JSON.parse(event.body);
            } catch {
              safeRecord("model.http_request_missing", {
                requestId,
                logicalRequestId,
                attempt,
                reason: "invalid_body_json",
              });
              return;
            }
            safeRecord("model.http_request", {
              requestId,
              logicalRequestId,
              attempt,
              model,
              body,
              url: event.url,
              method: event.method,
              startedAt: event.timestamp,
            });
          } else
            safeRecord(event.phase === "response" ? "model.http_headers" : "model.http_error", {
              ...event,
              logicalRequestId,
            });
        };
        safeRecord("model.start", { logicalRequestId, model, startedAt });
        return (async function* () {
          let text = "";
          let reasoning = "";
          let truncated = false;
          let finishReason = "";
          let usage: Extract<ModelEvent, { type: "usage" }> | undefined;
          const toolCalls: Array<Extract<ModelEvent, { type: "tool-call" }>> = [];
          const snapshot = () => ({
            requestId,
            logicalRequestId,
            model,
            text,
            reasoning,
            toolCalls,
            usage,
            finishReason,
            durationMs: Math.max(0, Date.now() - startedAt),
            truncated,
            ...(response?.hasFrames() ? { response: response.snapshot() } : {}),
          });
          let ended = false;
          try {
            for await (const event of target.stream(
              request,
              signal,
              observeFrame,
              started,
              observe,
            )) {
              if (mode === "full" && event.type === "text") {
                const accepted = event.delta.slice(0, Math.max(0, 4_000_000 - text.length));
                text += accepted;
                truncated ||= accepted.length < event.delta.length;
              } else if (mode === "full" && event.type === "reasoning") {
                const accepted = event.delta.slice(0, Math.max(0, 1_000_000 - reasoning.length));
                reasoning += accepted;
                truncated ||= accepted.length < event.delta.length;
              } else if (mode === "full" && event.type === "tool-call") {
                if (toolCalls.length < 128) toolCalls.push(event);
                else truncated = true;
              } else if (event.type === "usage") usage = event;
              else if (event.type === "finish") finishReason = event.reason;
              yield event;
            }
            ended = true;
            safeRecord("model.response", { ...snapshot(), status: "completed" });
          } catch (error) {
            ended = true;
            safeRecord("model.failure", {
              ...snapshot(),
              error:
                error instanceof Error
                  ? { name: error.name, message: error.message }
                  : String(error),
            });
            throw error;
          } finally {
            if (!ended)
              safeRecord("model.failure", {
                ...snapshot(),
                error: { name: "AbortError", message: "Model stream consumption ended" },
                status: "interrupted",
              });
          }
        })();
      };
    },
  });
}
