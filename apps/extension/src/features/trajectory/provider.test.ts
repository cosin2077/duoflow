import type { ModelEvent, ModelProvider } from "@web-assist/agent-core";
import { createId, ProviderProfileSchema } from "@web-assist/contracts";
import { describe, expect, it, vi } from "vitest";
import { instrumentModelProvider } from "./provider";

const profile = ProviderProfileSchema.parse({
  id: "provider-trajectory",
  name: "Trajectory provider",
  kind: "openai-compatible",
  baseUrl: "https://provider.example/v1",
  model: "test-model",
});

describe("instrumentModelProvider", () => {
  it("records each attempt while preserving the original response stream", async () => {
    const runId = createId("run");
    const request = {
      sessionId: "conversation-session",
      messages: [{ role: "user" as const, content: "hello" }],
      tools: [],
    };
    const output: ModelEvent[] = [
      { type: "reasoning", delta: "thinking" },
      { type: "text", delta: "answer" },
      { type: "usage", inputTokens: 2, outputTokens: 3, totalTokens: 5 },
      { type: "finish", reason: "stop" },
    ];
    const provider: ModelProvider = {
      profile,
      async *stream() {
        yield* output;
      },
    };
    const recorded: Array<{ runId: string; type: string; data: unknown }> = [];
    const wrapped = instrumentModelProvider(
      provider,
      (sessionId) => (sessionId === request.sessionId ? runId : undefined),
      (id, type, data) => recorded.push({ runId: id, type, data }),
    );
    const received: ModelEvent[] = [];
    for await (const event of wrapped.stream(request, new AbortController().signal))
      received.push(event);

    expect(received).toEqual(output);
    expect(recorded.map(({ type }) => type)).toEqual(["model.request", "model.response"]);
    expect(recorded.every(({ runId: recordedRunId }) => recordedRunId === runId)).toBe(true);
    expect(recorded[0]?.data).toMatchObject({ model: "test-model", request });
    expect(recorded[1]?.data).toMatchObject({
      text: "answer",
      reasoning: "thinking",
      finishReason: "stop",
      usage: output[2],
    });
  });

  it("periodically records bounded aggregate checkpoints without changing streamed events", async () => {
    const runId = createId("run");
    const provider: ModelProvider = {
      profile,
      async *stream() {
        yield { type: "text", delta: "partial" };
        await new Promise((resolve) => setTimeout(resolve, 5_200));
        yield { type: "finish", reason: "stop" };
      },
    };
    const record = vi.fn();
    const wrapped = instrumentModelProvider(provider, () => runId, record);
    const received: ModelEvent[] = [];
    for await (const event of wrapped.stream(
      { messages: [], tools: [] },
      new AbortController().signal,
    )) {
      received.push(event);
    }
    expect(received).toEqual([
      { type: "text", delta: "partial" },
      { type: "finish", reason: "stop" },
    ]);
    expect(record).toHaveBeenCalledWith(
      runId,
      "model.checkpoint",
      expect.objectContaining({ text: "partial", truncated: false }),
    );
    expect(record).toHaveBeenCalledWith(
      runId,
      "model.response",
      expect.objectContaining({ text: "partial", truncated: false }),
    );
  }, 15_000);

  it("records provider frames only when detailed capture is enabled", async () => {
    const runId = createId("run");
    const frame = { data: '{"choices":[]}', event: "message" };
    const provider: ModelProvider = {
      profile,
      async *stream(_request, _signal, observeFrame) {
        observeFrame?.(frame);
        yield { type: "text", delta: "answer" };
        yield { type: "finish", reason: "stop" };
      },
    };
    const record = vi.fn();
    const wrapped = instrumentModelProvider(
      provider,
      () => runId,
      record,
      () => true,
    );
    const received: ModelEvent[] = [];
    for await (const event of wrapped.stream(
      { messages: [], tools: [] },
      new AbortController().signal,
    )) {
      received.push(event);
    }

    expect(received).toEqual([
      { type: "text", delta: "answer" },
      { type: "finish", reason: "stop" },
    ]);
    expect(record).toHaveBeenCalledWith(
      runId,
      "model.sse",
      expect.objectContaining({ requestId: expect.any(String), sequence: 1, ...frame }),
    );
    expect(record).not.toHaveBeenCalledWith(runId, "model.checkpoint", expect.anything());
  });

  it("does not ask providers for raw frames when detailed capture is disabled", async () => {
    const runId = createId("run");
    const provider: ModelProvider = {
      profile,
      async *stream(_request, _signal, observeFrame) {
        expect(observeFrame).toBeUndefined();
        yield { type: "finish", reason: "stop" };
      },
    };
    const record = vi.fn();
    const wrapped = instrumentModelProvider(provider, () => runId, record);
    for await (const _event of wrapped.stream(
      { messages: [], tools: [] },
      new AbortController().signal,
    )) {
      // Consume the stream.
    }
    expect(record).not.toHaveBeenCalledWith(runId, "model.sse", expect.anything());
  });

  it.each([true, false])(
    "forwards valid-response and frame callbacks with run ownership=%s",
    async (owned) => {
      const runId = createId("run");
      const onResponseStarted = vi.fn();
      const observeFrame = vi.fn();
      const record = vi.fn();
      const frame = { data: '{"choices":[]}' };
      const provider: ModelProvider = {
        profile,
        async *stream(_request, _signal, observer, started) {
          started?.();
          observer?.(frame);
          yield { type: "tool-call-progress" };
          yield { type: "finish", reason: "tool_calls" };
        },
      };
      const wrapped = instrumentModelProvider(provider, () => (owned ? runId : undefined), record);
      const events: ModelEvent[] = [];
      for await (const event of wrapped.stream(
        { messages: [], tools: [] },
        new AbortController().signal,
        observeFrame,
        onResponseStarted,
      ))
        events.push(event);
      expect(onResponseStarted).toHaveBeenCalledOnce();
      expect(observeFrame).toHaveBeenCalledWith(frame);
      expect(events[0]).toEqual({ type: "tool-call-progress" });
      expect(record).not.toHaveBeenCalledWith(runId, "model.sse", expect.anything());
    },
  );
  it("records a partial failure and rethrows the same provider error", async () => {
    const runId = createId("run");
    const failure = new Error("provider disconnected");
    const provider: ModelProvider = {
      profile,
      async *stream() {
        yield { type: "text", delta: "partial" };
        throw failure;
      },
    };
    const record = vi.fn();
    const wrapped = instrumentModelProvider(provider, () => runId, record);

    const consume = async () => {
      for await (const _event of wrapped.stream(
        { messages: [], tools: [] },
        new AbortController().signal,
      )) {
        // Consume the stream to reach its failure.
      }
    };
    await expect(consume()).rejects.toBe(failure);
    expect(record).toHaveBeenCalledWith(
      runId,
      "model.failure",
      expect.objectContaining({ text: "partial" }),
    );
  });

  it("passes requests through unchanged when no active run owns the session", async () => {
    const output: ModelEvent[] = [{ type: "finish", reason: "stop" }];
    const provider: ModelProvider = {
      profile,
      async *stream() {
        yield* output;
      },
    };
    const record = vi.fn();
    const wrapped = instrumentModelProvider(provider, () => undefined, record);
    const received: ModelEvent[] = [];
    for await (const event of wrapped.stream(
      { messages: [], tools: [] },
      new AbortController().signal,
    )) {
      received.push(event);
    }
    expect(received).toEqual(output);
    expect(record).not.toHaveBeenCalled();
  });
});
