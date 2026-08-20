import type { EventSourceMessage } from "eventsource-parser";
import { EventSourceParserStream } from "eventsource-parser/stream";

import { ProviderStreamError } from "./errors";

export async function* parseEventStream(response: Response): AsyncGenerator<EventSourceMessage> {
  if (!response.body) {
    throw new ProviderStreamError("PROVIDER_ERROR", "The model provider returned no response body");
  }

  const events = response.body
    .pipeThrough(new TextDecoderStream())
    .pipeThrough(new EventSourceParserStream({ onError: "terminate" }));
  const reader = events.getReader();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) return;
      yield value;
    }
  } finally {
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
