import { ProviderProfileSchema } from "@duoflow/contracts";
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
  it("settles consumer return and releases the reader when transport cancellation never settles", async () => {
    let settleCancel: (() => void) | undefined;
    const cancelled = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          settleCancel = resolve;
        }),
    );
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("data: first\n\n"));
      },
      cancel: cancelled,
    });
    const events = parseEventStream(new Response(body));
    expect((await events.next()).value?.data).toBe("first");
    let returned = false;
    const closing = events.return(undefined).then(() => {
      returned = true;
    });
    try {
      await vi.waitFor(() => expect(returned).toBe(true), { timeout: 100 });
      expect(cancelled).toHaveBeenCalledOnce();
      expect(body.locked).toBe(false);
    } finally {
      settleCancel?.();
      await closing;
    }
  });
  it("preserves parsing errors while cancelling an unfinished transport", async () => {
    const cancelled = vi.fn();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("data: invalid JSON\n\n"));
      },
      cancel: cancelled,
    });
    const provider = new OpenAiCompatibleProvider(
      ProviderProfileSchema.parse({
        id: "bad-payload",
        name: "Fixture",
        kind: "openai-compatible",
        baseUrl: "https://fixture.invalid",
        model: "fixture",
        apiKey: "fixture-only",
      }),
      async () => new Response(stream),
    );
    const drain = async () => {
      for await (const _event of provider.stream(
        { messages: [], tools: [] },
        new AbortController().signal,
      )) {
      }
    };
    await expect(drain()).rejects.toThrow(/malformed JSON/u);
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

it("immediately aborts a stalled SSE reader.read() when AbortSignal fires", async () => {
  const cancelled = vi.fn();
  const stalledStream = new ReadableStream<Uint8Array>({
    start() {
      // Never enqueues any bytes or closes — simulates a silent upstream proxy / thinking model
    },
    cancel: cancelled,
  });
  const controller = new AbortController();
  const events = parseEventStream(
    new Response(stalledStream),
    undefined,
    undefined,
    controller.signal,
  );
  const nextPromise = events.next();
  controller.abort(new DOMException("USER_STOPPED", "AbortError"));
  await expect(nextPromise).rejects.toMatchObject({ code: "ABORTED" });
  await vi.waitFor(() => expect(cancelled).toHaveBeenCalledOnce());
});
