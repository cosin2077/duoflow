import { ProviderProfileSchema } from "@web-assist/contracts";
import { describe, expect, it, vi } from "vitest";
import { OpenAiCompatibleProvider } from "./openai-compatible";
import { parseEventStream } from "./sse";

describe("native streaming transport lifecycle", () => {
  it("cancels the transport when an SSE consumer stops before the server closes", async () => {
    const cancelled = vi.fn();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("data: first\n\n"));
      },
      cancel: cancelled,
    });
    const events = parseEventStream(new Response(stream));
    expect((await events.next()).value?.data).toBe("first");
    await events.return(undefined);
    await vi.waitFor(() => expect(cancelled).toHaveBeenCalledOnce());
  });
  it("preserves parsing errors while cancelling an unfinished transport", async () => {
    const cancelled = vi.fn();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("retry: invalid\n\n"));
      },
      cancel: cancelled,
    });
    const events = parseEventStream(new Response(stream));
    await expect(events.next()).rejects.toThrow();
    await vi.waitFor(() => expect(cancelled).toHaveBeenCalledOnce());
  });
});

it("cancels the native provider body after DONE while retaining emitted text", async () => {
  const cancelled = vi.fn();
  const profile = ProviderProfileSchema.parse({
    id: "stream-cancel",
    name: "Fixture",
    kind: "openai-compatible",
    baseUrl: "https://provider.example/v1",
    model: "fixture",
    apiKey: "fixture-only-key",
  });
  const data =
    'data: {"choices":[{"delta":{"content":"result"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n';
  const response = new Response(
    new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(data));
      },
      cancel: cancelled,
    }),
    { headers: { "content-type": "text/event-stream" } },
  );
  const provider = new OpenAiCompatibleProvider(profile, async () => response);
  const output = [];
  for await (const event of provider.stream(
    { messages: [], tools: [] },
    new AbortController().signal,
  ))
    output.push(event);
  expect(output).toContainEqual({ type: "text", delta: "result" });
  await vi.waitFor(() => expect(cancelled).toHaveBeenCalledOnce());
});
