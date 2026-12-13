import {
  CanonicalMessageSchema,
  createId,
  ProviderProfileSchema,
  ToolDefinitionSchema,
} from "@duoflow/contracts";
import { describe, expect, it, vi } from "vitest";
import { type AgentToolDispatcher, runAgent } from "../agent/run-agent";
import { AnthropicProvider } from "./anthropic";
import { GeminiProvider } from "./gemini";
import { OpenAiCompatibleProvider } from "./openai-compatible";
import type { ModelEvent, ModelProvider } from "./types";

const profile = (kind: "openai-compatible" | "anthropic" | "gemini") =>
  ProviderProfileSchema.parse({
    id: "boundary",
    name: "Boundary fixture",
    kind,
    baseUrl: "https://fixture.invalid/v1",
    model: "fixture",
    apiKey: "fixture-only-key",
    customHeaders: { "x-private": "fixture-private" },
  });
const data = (value: unknown) => `data: ${JSON.stringify(value)}\n\n`;
async function collect(provider: ModelProvider) {
  const events: ModelEvent[] = [];
  for await (const event of provider.stream(
    { messages: [], tools: [] },
    new AbortController().signal,
  ))
    events.push(event);
  return events;
}
function pacedResponse(frames: string[], signal: AbortSignal, interval: number) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let closed = false;
  let abort = () => {};
  const cleanup = () => {
    if (timer !== undefined) clearTimeout(timer);
    signal.removeEventListener("abort", abort);
    closed = true;
  };
  return new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        abort = () => {
          if (closed) return;
          cleanup();
          controller.error(signal.reason);
        };
        signal.addEventListener("abort", abort, { once: true });
        let index = 0;
        const next = () => {
          if (closed) return;
          if (index === frames.length) {
            cleanup();
            controller.close();
            return;
          }
          controller.enqueue(new TextEncoder().encode(frames[index++]));
          timer = setTimeout(next, interval);
        };
        next();
      },
      cancel: cleanup,
    }),
    { headers: { "content-type": "text/event-stream" } },
  );
}
const tool = ToolDefinitionSchema.parse({
  name: "page_snapshot",
  description: "Read current page",
  parameters: { type: "object", properties: {} },
  capability: {
    scope: "page",
    effect: "read",
    risk: "low",
    executor: "content",
    replay: "safe",
    permissions: [],
  },
  runtime: { outputTrust: "page", timeoutMs: 30000, surfaces: ["agent"] },
});
const message = () =>
  CanonicalMessageSchema.parse({
    id: createId("message"),
    conversationId: createId("conversation"),
    role: "user",
    content: "Inspect page",
    createdAt: 1,
    updatedAt: 1,
  });

describe("provider framing and generation boundaries", () => {
  it.each(["", "\n", "\r\n"])(
    "retains the final actual event at EOF with ending %j",
    async (ending) => {
      const body = `data: ${JSON.stringify({ choices: [{ delta: { content: "final answer" }, finish_reason: "stop" }] })}${ending}`;
      const provider = new OpenAiCompatibleProvider(
        profile("openai-compatible"),
        async () => new Response(body),
      );
      expect(await collect(provider)).toEqual([
        { type: "text", delta: "final answer" },
        { type: "finish", reason: "completed" },
      ]);
    },
  );
  it.each(["data: [DONE]", "data:   [DONE]  \n\n"])(
    "accepts gateway completion marker %j",
    async (marker) => {
      const provider = new OpenAiCompatibleProvider(
        profile("openai-compatible"),
        async () =>
          new Response(
            data({ choices: [{ delta: { content: "answer" }, finish_reason: null }] }) + marker,
          ),
      );
      expect(await collect(provider)).toContainEqual({ type: "finish", reason: "unknown" });
    },
  );
  it("ignores transport fields while preserving model payload and terminal evidence", async () => {
    const body =
      `: keepalive\nretry: invalid\nx-proxy: metadata\n` +
      data({ choices: [{ delta: { content: "answer" }, finish_reason: "stop" }] });
    expect(
      await collect(
        new OpenAiCompatibleProvider(profile("openai-compatible"), async () => new Response(body)),
      ),
    ).toContainEqual({ type: "text", delta: "answer" });
  });
  it("never invents a terminal marker or tool call for EOF after unfinished output", async () => {
    const provider = new OpenAiCompatibleProvider(
      profile("openai-compatible"),
      async () =>
        new Response(
          `data: ${JSON.stringify({ choices: [{ delta: { content: "partial" }, finish_reason: null }] })}`,
        ),
    );
    const events: ModelEvent[] = [];
    await expect(
      (async () => {
        for await (const event of provider.stream(
          { messages: [], tools: [] },
          new AbortController().signal,
        ))
          events.push(event);
      })(),
    ).rejects.toMatchObject({ providerCode: "gateway_stream_terminated" });
    expect(events).toEqual([{ type: "text", delta: "partial" }]);
  });
  it("still rejects an incomplete JSON payload at EOF as retryable", async () => {
    await expect(
      collect(
        new OpenAiCompatibleProvider(
          profile("openai-compatible"),
          async () => new Response('data: {"choices":['),
        ),
      ),
    ).rejects.toMatchObject({
      code: "PROVIDER_ERROR",
      retryable: true,
      message: expect.stringMatching(/malformed JSON/u),
    });
  });
  it("recognizes Anthropic in-stream errors even after a stop delta", async () => {
    const body = [
      { type: "message_start", message: { usage: { input_tokens: 2 } } },
      { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 1 } },
      { type: "error", error: { type: "overloaded_error", message: "overloaded fixture-private" } },
    ]
      .map(data)
      .join("");
    await expect(
      collect(new AnthropicProvider(profile("anthropic"), async () => new Response(body))),
    ).rejects.toMatchObject({
      code: "PROVIDER_ERROR",
      retryable: true,
      message: expect.stringContaining("overloaded [redacted]"),
    });
  });
  it("preserves Gemini in-stream error status and safe diagnostics", async () => {
    const body = data({
      error: {
        code: 429,
        status: "RESOURCE_EXHAUSTED",
        message: "limit fixture-only-key fixture-private",
      },
    });
    await expect(
      collect(new GeminiProvider(profile("gemini"), async () => new Response(body))),
    ).rejects.toMatchObject({
      code: "PROVIDER_ERROR",
      status: 429,
      retryable: true,
      message: expect.stringContaining("limit [redacted] [redacted]"),
    });
  });
  it("uses real tool argument fragments as progress before dispatching one complete call", async () => {
    const frames = [
      data({
        choices: [
          {
            delta: {
              tool_calls: [
                {
                  index: 0,
                  id: "stream-call",
                  function: { name: "page_snapshot", arguments: "{" },
                },
              ],
            },
          },
        ],
      }),
      data({
        choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '"depth":' } }] } }],
      }),
      data({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: "2}" } }] } }] }),
      data({ choices: [{ delta: {}, finish_reason: "tool_calls" }] }),
      "data: [DONE]\n\n",
    ];
    const fetch = vi.fn(async (_input, init) => {
      const body = JSON.parse(String(init?.body)) as { messages: Array<{ role: string }> };
      return body.messages.some((item) => item.role === "tool")
        ? new Response(data({ choices: [{ delta: { content: "done" }, finish_reason: "stop" }] }))
        : pacedResponse(frames, init?.signal as AbortSignal, 40);
    });
    const dispatch = vi.fn<AgentToolDispatcher["dispatch"]>(async () => ({ ok: true }));
    const result = await runAgent({
      runId: createId("run"),
      messages: [message()],
      tools: [tool],
      provider: new OpenAiCompatibleProvider(profile("openai-compatible"), fetch),
      dispatcher: { dispatch },
      retry: {
        maxRetries: 2,
        retryDelayMs: 0,
        responseStartTimeoutMs: 500,
        firstOutputTimeoutMs: 100,
        streamIdleTimeoutMs: 100,
      },
      async checkpoint() {},
    });
    expect(result.status).toBe("completed");
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(dispatch.mock.calls[0]?.[0]).toMatchObject({ arguments: { depth: 2 } });
  });
  it("does not count empty tool placeholders as generated progress", async () => {
    const frames = Array.from({ length: 6 }, () =>
      data({ choices: [{ delta: { tool_calls: [{ index: 0 }] } }] }),
    );
    const fetch = vi.fn(async (_input, init) =>
      pacedResponse(frames, init?.signal as AbortSignal, 40),
    );
    const dispatch = vi.fn<AgentToolDispatcher["dispatch"]>(async () => ({ ok: true }));
    await expect(
      runAgent({
        runId: createId("run"),
        messages: [message()],
        tools: [tool],
        provider: new OpenAiCompatibleProvider(profile("openai-compatible"), fetch),
        dispatcher: { dispatch },
        retry: {
          maxRetries: 0,
          responseStartTimeoutMs: 500,
          firstOutputTimeoutMs: 100,
          streamIdleTimeoutMs: 100,
        },
        async checkpoint() {},
      }),
    ).rejects.toMatchObject({ timeoutPhase: "pre_output" });
    expect(fetch).toHaveBeenCalledOnce();
    expect(dispatch).not.toHaveBeenCalled();
  });
  it("does not let Anthropic empty text heartbeats extend a generated-output idle deadline", async () => {
    const frames = [
      data({
        type: "content_block_delta",
        index: 0,
        delta: { type: "text_delta", text: "partial" },
      }),
      ...Array.from({ length: 6 }, () =>
        data({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "" } }),
      ),
    ];
    const fetch = vi.fn(async (_input, init) =>
      pacedResponse(frames, init?.signal as AbortSignal, 40),
    );
    await expect(
      runAgent({
        runId: createId("run"),
        messages: [message()],
        tools: [],
        provider: new AnthropicProvider(profile("anthropic"), fetch),
        dispatcher: {
          async dispatch() {
            return { ok: true };
          },
        },
        retry: {
          maxRetries: 2,
          retryDelayMs: 0,
          responseStartTimeoutMs: 500,
          firstOutputTimeoutMs: 100,
          streamIdleTimeoutMs: 100,
        },
        async checkpoint() {},
      }),
    ).rejects.toMatchObject({ timeoutPhase: "stream_idle" });
    expect(fetch).toHaveBeenCalledOnce();
  });
  it("never replays or dispatches an Anthropic tool-only stream that fails before block stop", async () => {
    const body =
      data({
        type: "content_block_start",
        index: 0,
        content_block: { type: "tool_use", id: "call-1", name: "page_snapshot", input: {} },
      }) + data({ type: "error", error: { type: "overloaded_error", message: "unavailable" } });
    const fetch = vi.fn(async () => new Response(body));
    const dispatch = vi.fn<AgentToolDispatcher["dispatch"]>(async () => ({ ok: true }));
    await expect(
      runAgent({
        runId: createId("run"),
        messages: [message()],
        tools: [tool],
        provider: new AnthropicProvider(profile("anthropic"), fetch),
        dispatcher: { dispatch },
        retry: { maxRetries: 2, retryDelayMs: 0 },
        async checkpoint() {},
      }),
    ).rejects.toMatchObject({ code: "PROVIDER_ERROR", retryable: true });
    expect(fetch).toHaveBeenCalledOnce();
    expect(dispatch).not.toHaveBeenCalled();
  });
  it("does not retry a interrupted tool-only generation after receiving real fragments", async () => {
    const body = data({
      choices: [
        {
          delta: {
            tool_calls: [
              {
                index: 0,
                id: "incomplete-call",
                function: { name: "page_snapshot", arguments: "{" },
              },
            ],
          },
        },
      ],
    });
    const fetch = vi.fn(async () => new Response(body));
    const dispatch = vi.fn<AgentToolDispatcher["dispatch"]>(async () => ({ ok: true }));
    await expect(
      runAgent({
        runId: createId("run"),
        messages: [message()],
        tools: [tool],
        provider: new OpenAiCompatibleProvider(profile("openai-compatible"), fetch),
        dispatcher: { dispatch },
        retry: { maxRetries: 2, retryDelayMs: 0 },
        async checkpoint() {},
      }),
    ).rejects.toMatchObject({ providerCode: "gateway_stream_terminated" });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(dispatch).not.toHaveBeenCalled();
  });
});
