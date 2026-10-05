import type { EventSourceMessage } from "eventsource-parser";
import { EventSourceParserStream } from "eventsource-parser/stream";

import { ProviderStreamError } from "./errors";
import type { ModelStreamObserver } from "./types";

export interface EventStreamDiagnostics {
  rawPreview: string;
  rawTail?: string;
}

export async function* parseEventStream(
  response: Response,
  diagnostics?: EventStreamDiagnostics,
  observeFrame?: ModelStreamObserver,
): AsyncGenerator<EventSourceMessage> {
  if (!response.body) {
    throw new ProviderStreamError("PROVIDER_ERROR", "The model provider returned no response body");
  }

  const events = response.body
    .pipeThrough(new TextDecoderStream())
    .pipeThrough(
      new TransformStream<string, string>({
        transform(chunk, controller) {
          if (diagnostics !== undefined && diagnostics.rawPreview.length < 300) {
            diagnostics.rawPreview += chunk.slice(0, 300 - diagnostics.rawPreview.length);
          }
          if (diagnostics?.rawTail !== undefined) {
            diagnostics.rawTail = `${diagnostics.rawTail}${chunk}`.slice(-8_192);
          }
          controller.enqueue(chunk);
        },
      }),
    )
    .pipeThrough(new EventSourceParserStream({ onError: "terminate" }));
  const reader = events.getReader();
  let finished = false;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        finished = true;
        return;
      }
      if (observeFrame) {
        try {
          observeFrame({
            data: value.data,
            ...(value.event === undefined ? {} : { event: value.event }),
            ...(value.id === undefined ? {} : { id: value.id }),
          });
        } catch {
          // Diagnostics must never affect provider transport or model output.
        }
      }
      yield value;
    }
  } finally {
    if (!finished) await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

export function parseProviderJson(data: string): unknown {
  try {
    return JSON.parse(data);
  } catch {
    throw new ProviderStreamError("PROVIDER_ERROR", "The model provider returned malformed JSON");
  }
}
