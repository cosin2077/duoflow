import type { ModelEvent, ModelProvider, ModelStreamFrame } from "@web-assist/agent-core";
import type { AgentRun } from "@web-assist/contracts";
import { createId } from "@web-assist/contracts";

export function instrumentModelProvider(
  provider: ModelProvider,
  findRun: (sessionId: string | undefined) => AgentRun["id"] | undefined,
  record: (runId: AgentRun["id"], type: string, data: unknown) => void,
  isDetailedSseEnabled: () => boolean = () => false,
): ModelProvider {
  return new Proxy(provider, {
    get(target, property, receiver) {
      if (property !== "stream") return Reflect.get(target, property, receiver);
      return (
        request: Parameters<ModelProvider["stream"]>[0],
        signal: AbortSignal,
        callerObserveFrame?: Parameters<ModelProvider["stream"]>[2],
        onResponseStarted?: Parameters<ModelProvider["stream"]>[3],
      ) => {
        const runId = findRun(request.sessionId);
        if (!runId) return target.stream(request, signal, callerObserveFrame, onResponseStarted);
        let detailedSse = false;
        try {
          detailedSse = isDetailedSseEnabled();
        } catch {
          // A settings read failure leaves the default aggregate mode active.
        }
        const requestId = createId("request");
        const startedAt = Date.now();
        const model = target.profile.model;
        let frameSequence = 0;
        let previousFrameAt = startedAt;
        const observeFrame =
          detailedSse || callerObserveFrame !== undefined
            ? (frame: ModelStreamFrame) => {
                try {
                  callerObserveFrame?.(frame);
                } catch {
                  /* Observers cannot break transport. */
                }
                if (!detailedSse) return;
                const receivedAt = Date.now();
                try {
                  record(runId, "model.sse", {
                    requestId,
                    sequence: ++frameSequence,
                    receivedAt,
                    elapsedMs: receivedAt - startedAt,
                    deltaMs: receivedAt - previousFrameAt,
                    ...frame,
                  });
                } catch {
                  // Raw-frame recording is best-effort and cannot affect the stream.
                }
                previousFrameAt = receivedAt;
              }
            : undefined;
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
          let capturedCharacters = 0;
          let lastCheckpointCharacters = 0;
          const checkpointTimer = detailedSse
            ? undefined
            : setInterval(() => {
                if (capturedCharacters <= lastCheckpointCharacters) return;
                lastCheckpointCharacters = capturedCharacters;
                try {
                  record(
                    runId,
                    "model.checkpoint",
                    JSON.parse(JSON.stringify(snapshot())) as unknown,
                  );
                } catch {
                  // Checkpoint persistence is best-effort and cannot affect the provider stream.
                }
              }, 5_000);
          try {
            for await (const event of target.stream(
              request,
              signal,
              observeFrame,
              onResponseStarted,
            )) {
              if (event.type === "text") {
                const accepted = event.delta.slice(0, Math.max(0, 4_000_000 - text.length));
                text += accepted;
                if (accepted.length < event.delta.length) textTruncated = true;
                capturedCharacters += accepted.length;
              } else if (event.type === "reasoning") {
                const accepted = event.delta.slice(0, Math.max(0, 1_000_000 - reasoning.length));
                reasoning += accepted;
                if (accepted.length < event.delta.length) reasoningTruncated = true;
                capturedCharacters += accepted.length;
              } else if (event.type === "tool-call") {
                if (toolCalls.length < 128) toolCalls.push(event);
                else textTruncated = true;
                if (toolCalls.includes(event)) {
                  capturedCharacters +=
                    event.id.length + event.name.length + JSON.stringify(event.arguments).length;
                }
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
          } finally {
            if (checkpointTimer !== undefined) clearInterval(checkpointTimer);
          }
        })();
      };
    },
  });
}
