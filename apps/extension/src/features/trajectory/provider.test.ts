import {
  type ModelEvent,
  type ModelProvider,
  OpenAiCompatibleProvider,
} from "@web-assist/agent-core";
import { createId, ProviderProfileSchema } from "@web-assist/contracts";
import { describe, expect, it, vi } from "vitest";
import { instrumentModelProvider } from "./provider";

const profile = ProviderProfileSchema.parse({
  id: "provider-trajectory",
  name: "Fixture",
  kind: "openai-compatible",
  baseUrl: "https://provider.test/v1",
  model: "fixture",
  apiKey: "fixture-only-key",
});
const stream = (data: string) =>
  new Response(data, { headers: { "content-type": "text/event-stream" } });
const good =
  'data: {"choices":[{"delta":{"content":"done"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n';
describe("provider actual-attempt recording", () => {
  it("captures a complete response in request recording mode", async () => {
    const record = vi.fn();
    const provider = new OpenAiCompatibleProvider(
      profile,
      vi.fn(async () =>
        stream(
          'data: {"choices":[{"delta":{"content":"answer","reasoning_content":"thinking"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
        ),
      ) as typeof fetch,
    );
    const wrapped = instrumentModelProvider(
      provider,
      () => createId("run"),
      record,
      () => "requests",
    );
    for await (const _event of wrapped.stream(
      { messages: [{ role: "user", content: "question" }], tools: [] },
      new AbortController().signal,
    )) {
      // Drain the actual provider stream.
    }
    const completed = record.mock.calls.find(
      ([, type]) => type === "model.response",
    )?.[2] as Record<string, unknown>;
    expect(completed).toMatchObject({
      text: "answer",
      reasoning: "thinking",
      response: {
        choices: [{ message: { content: "answer", reasoning_content: "thinking" } }],
        capture: { complete: true },
      },
    });
  });
  it("captures exact submitted bodies, retry IDs and one final aggregate without modifying transport", async () => {
    const bodies: string[] = [];
    const http = vi.fn(async (_url: unknown, init?: RequestInit) => {
      bodies.push(String(init?.body));
      return bodies.length === 1
        ? new Response(
            JSON.stringify({ error: { message: "Unsupported parameter: max_completion_tokens" } }),
            { status: 400 },
          )
        : stream(good);
    });
    const recorder = vi.fn();
    const wrapped = instrumentModelProvider(
      new OpenAiCompatibleProvider(profile, http as typeof fetch),
      () => createId("run"),
      recorder,
    );
    const events: ModelEvent[] = [];
    for await (const event of wrapped.stream(
      {
        sessionId: "fixture-session",
        messages: [{ role: "user", content: "hello" }],
        tools: [],
        maxOutputTokens: 123,
      },
      new AbortController().signal,
    ))
      events.push(event);
    expect(bodies).toHaveLength(2);
    const requests = recorder.mock.calls
      .filter(([, type]) => type === "model.http_request")
      .map(([, , data]) => data as { body: unknown; requestId: string; attempt: number });
    expect(requests.map((r) => r.body)).toEqual(bodies.map((body) => JSON.parse(body)));
    expect(requests[0]?.requestId).not.toBe(requests[1]?.requestId);
    expect(requests.map((r) => r.attempt)).toEqual([1, 2]);
    expect(events).toContainEqual({ type: "text", delta: "done" });
    expect(recorder.mock.calls.filter(([, type]) => type === "model.response")).toHaveLength(1);
    expect(
      recorder.mock.calls.some(([, type]) => ["model.sse", "model.checkpoint"].includes(type)),
    ).toBe(false);
  });
  it("keeps caller response/frame/http observers and isolates their exceptions", async () => {
    const provider = new OpenAiCompatibleProvider(
      profile,
      vi.fn(async () => stream(good)) as typeof fetch,
    );
    const started = vi.fn(),
      frames = vi.fn(),
      http = vi.fn(() => {
        throw new Error("observer error");
      });
    const record = vi.fn();
    const wrapped = instrumentModelProvider(provider, () => createId("run"), record);
    const events = [];
    for await (const event of wrapped.stream(
      { messages: [], tools: [] },
      new AbortController().signal,
      frames,
      started,
      http,
    ))
      events.push(event);
    expect(started).toHaveBeenCalledOnce();
    expect(frames).toHaveBeenCalled();
    expect(http).toHaveBeenCalled();
    expect(events).toContainEqual({ type: "text", delta: "done" });
  });
  it("records consumer interruption once with partial output and closes original generator", async () => {
    const closed = vi.fn();
    const provider: ModelProvider = {
      profile,
      async *stream() {
        try {
          yield { type: "text", delta: "partial" };
          yield { type: "text", delta: "unused" };
        } finally {
          closed();
        }
      },
    };
    const record = vi.fn();
    const wrapped = instrumentModelProvider(provider, () => createId("run"), record);
    for await (const _event of wrapped.stream(
      { messages: [], tools: [] },
      new AbortController().signal,
    ))
      break;
    expect(closed).toHaveBeenCalledOnce();
    expect(record).toHaveBeenCalledWith(
      expect.anything(),
      "model.failure",
      expect.objectContaining({ text: "partial", status: "interrupted" }),
      expect.anything(),
    );
  });
  it("does not record a submission when aborted before HTTP", async () => {
    const fetcher = vi.fn(),
      record = vi.fn();
    const wrapped = instrumentModelProvider(
      new OpenAiCompatibleProvider(profile, fetcher),
      () => createId("run"),
      record,
    );
    await expect(
      (async () => {
        for await (const _ of wrapped.stream({ messages: [], tools: [] }, AbortSignal.abort())) {
        }
      })(),
    ).rejects.toBeTruthy();
    expect(fetcher).not.toHaveBeenCalled();
    expect(record.mock.calls.filter(([, type]) => type === "model.http_request")).toHaveLength(0);
  });
  it("preserves the same error object and does not capture unowned sessions", async () => {
    const failure = new Error("fixture");
    const provider: ModelProvider = {
      profile,
      async *stream() {
        yield { type: "text", delta: "partial" };
        throw failure;
      },
    };
    for (const owned of [false, true]) {
      const record = vi.fn();
      const wrapped = instrumentModelProvider(
        provider,
        () => (owned ? createId("run") : undefined),
        record,
      );
      await expect(
        (async () => {
          for await (const _ of wrapped.stream(
            { messages: [], tools: [] },
            new AbortController().signal,
          )) {
          }
        })(),
      ).rejects.toBe(failure);
      if (!owned) expect(record).not.toHaveBeenCalled();
    }
  });
});
