import { createParser, type EventSourceMessage } from "eventsource-parser";

import { normalizeProviderError, ProviderStreamError } from "./errors";
import type { ModelStreamObserver } from "./types";

export interface EventStreamDiagnostics {
  rawPreview: string;
  rawTail?: string;
}

export async function* parseEventStream(
  response: Response,
  diagnostics?: EventStreamDiagnostics,
  observeFrame?: ModelStreamObserver,
  signal?: AbortSignal,
): AsyncGenerator<EventSourceMessage> {
  if (signal?.aborted) {
    throw normalizeProviderError(signal.reason ?? new DOMException("Aborted", "AbortError"));
  }
  if (!response.body) {
    throw new ProviderStreamError("PROVIDER_ERROR", "The model provider returned no response body");
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let events: EventSourceMessage[] = [];
  // SSE extension fields and invalid retry hints are ignored by the protocol.
  // Provider payload validation remains the responsibility of each adapter.
  const parser = createParser({ onEvent: (event) => events.push(event) });
  const capture = (chunk: string) => {
    if (diagnostics !== undefined && diagnostics.rawPreview.length < 300) {
      diagnostics.rawPreview += chunk.slice(0, 300 - diagnostics.rawPreview.length);
    }
    if (diagnostics?.rawTail !== undefined) {
      diagnostics.rawTail = `${diagnostics.rawTail}${chunk}`.slice(-8_192);
    }
  };
  let finished = false;
  let rejectOnAbort: ((reason: unknown) => void) | undefined;
  const abortPromise = signal
    ? new Promise<never>((_, reject) => {
        rejectOnAbort = reject;
      })
    : undefined;
  void abortPromise?.catch(() => undefined);
  const onAbort = () => {
    rejectOnAbort?.(signal?.reason ?? new DOMException("Aborted", "AbortError"));
    void reader.cancel().catch(() => undefined);
  };
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    while (true) {
      if (signal?.aborted) {
        throw normalizeProviderError(signal.reason ?? new DOMException("Aborted", "AbortError"));
      }
      let chunk: ReadableStreamReadResult<Uint8Array>;
      try {
        chunk = abortPromise
          ? await Promise.race([reader.read(), abortPromise])
          : await reader.read();
      } catch (error) {
        throw normalizeProviderError(error);
      }
      if (signal?.aborted) {
        throw normalizeProviderError(signal.reason ?? new DOMException("Aborted", "AbortError"));
      }
      const decoded = chunk.done ? decoder.decode() : decoder.decode(chunk.value, { stream: true });
      capture(decoded);
      // Flush an actual final data line at clean EOF, matching gateway/upstream
      // compatibility. This adds framing only, never a model terminal marker.
      parser.feed(chunk.done ? `${decoded}\n\n` : decoded);
      for (const event of events) {
        if (observeFrame) {
          try {
            observeFrame({
              data: event.data,
              ...(event.event === undefined ? {} : { event: event.event }),
              ...(event.id === undefined ? {} : { id: event.id }),
            });
          } catch {
            // Diagnostics must never affect provider transport or model output.
          }
        }
        yield event;
      }
      events = [];
      if (chunk.done) {
        finished = true;
        return;
      }
    }
  } finally {
    signal?.removeEventListener("abort", onAbort);
    // A custom transport may never settle cancellation. Initiate it, release the
    // raw reader immediately, and preserve the provider's result/original error.
    if (!finished) void reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

export function parseProviderJson(data: string): unknown {
  try {
    return JSON.parse(data);
  } catch {
    throw new ProviderStreamError(
      "PROVIDER_ERROR",
      "The model provider returned malformed JSON",
      true,
    );
  }
}
