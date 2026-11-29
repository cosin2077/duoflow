import type { ModelEvent, ModelProvider } from "@duoflow/agent-core";
import type { ProviderProfile } from "@duoflow/contracts";

import {
  MEMORY_SUMMARY_INPUT_MAX_CHARS,
  MEMORY_SUMMARY_MAX_CHARS,
  MEMORY_SUMMARY_MAX_OUTPUT_TOKENS,
  MEMORY_SUMMARY_RESPONSE_START_TIMEOUT_MS,
  MEMORY_SUMMARY_STREAM_IDLE_TIMEOUT_MS,
  type MemorySummarizer,
} from "./memory";

const SUMMARY_SYSTEM_PROMPT =
  `提炼可复用事实、偏好和操作结论，去重并省略背景过程。最多 12 条、共 ${MEMORY_SUMMARY_MAX_CHARS} 字。只输出短条目，不解释，不补充原文没有的信息。`;

interface MemorySummaryDependencies {
  loadProfile(pageUrl: string): Promise<ProviderProfile>;
  createProvider(profile: ProviderProfile): ModelProvider;
}

function nextWithTimeout<T>(
  operation: Promise<T>,
  signal: AbortSignal,
  timeoutMs: number,
  message: string,
): Promise<T> {
  return new Promise((resolve, reject) => {
    let timer: ReturnType<typeof globalThis.setTimeout>;
    const cleanup = () => {
      globalThis.clearTimeout(timer);
      signal.removeEventListener("abort", abort);
    };
    const abort = () => {
      cleanup();
      reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
    };
    timer = globalThis.setTimeout(() => {
      cleanup();
      reject(new Error(message));
    }, timeoutMs);
    if (signal.aborted) {
      cleanup();
      reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
      return;
    }
    signal.addEventListener("abort", abort, { once: true });
    operation.then(
      (value) => {
        cleanup();
        resolve(value);
      },
      (error: unknown) => {
        cleanup();
        reject(error);
      },
    );
  });
}

export function createMemorySummarizer({
  loadProfile,
  createProvider,
}: MemorySummaryDependencies): MemorySummarizer {
  return async (input, signal) => {
    const pageUrl = input.pageUrl ?? (input.site ? `https://${input.site}/` : "about:blank");
    const profile = await loadProfile(pageUrl);
    if (!profile.apiKey?.trim() || !profile.model.trim()) return null;
    const provider = createProvider(profile);
    const streamController = new AbortController();
    const streamSignal = AbortSignal.any([signal, streamController.signal]);
    const iterator = provider
      .stream(
        {
          ...(input.sessionId === undefined ? {} : { sessionId: input.sessionId }),
          messages: [
            { role: "system", content: SUMMARY_SYSTEM_PROMPT },
            { role: "user", content: input.content.slice(-MEMORY_SUMMARY_INPUT_MAX_CHARS) },
          ],
          tools: [],
          maxOutputTokens: MEMORY_SUMMARY_MAX_OUTPUT_TOKENS,
        },
        streamSignal,
      )
      [Symbol.asyncIterator]();
    let content = "";
    let receivedEvent = false;
    try {
      while (true) {
        signal.throwIfAborted();
        let pending: Promise<IteratorResult<ModelEvent>>;
        try {
          pending = iterator.next();
          const result = await nextWithTimeout(
            pending,
            signal,
            receivedEvent
              ? MEMORY_SUMMARY_STREAM_IDLE_TIMEOUT_MS
              : MEMORY_SUMMARY_RESPONSE_START_TIMEOUT_MS,
            receivedEvent
              ? "Memory summary stream became idle"
              : "Memory summary response timed out",
          );
          if (result.done) break;
          receivedEvent = true;
          if (result.value.type === "text") content += result.value.delta;
        } catch (error) {
          streamController.abort(error);
          void Promise.resolve(iterator.return?.()).catch(() => undefined);
          throw error;
        }
      }
    } finally {
      if (signal.aborted) void Promise.resolve(iterator.return?.()).catch(() => undefined);
    }
    const summary = content.trim().slice(0, MEMORY_SUMMARY_MAX_CHARS);
    return summary || null;
  };
}
