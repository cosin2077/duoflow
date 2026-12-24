import { describe, expect, it } from "vitest";
import { ProviderStreamError } from "./errors";
import {
  buildOpenAiResponsesRequestBody,
  OpenAiResponsesProvider,
  responsesEndpoint,
} from "./openai-responses";
import type { ModelEvent, ModelRequest } from "./types";

function sseResponse(events: Array<{ event?: string; data: unknown }>, status = 200): Response {
  const payload = events
    .map(({ event, data }) => {
      const serialized = typeof data === "string" ? data : JSON.stringify(data);
      return `${event ? `event: ${event}\n` : ""}data: ${serialized}\n\n`;
    })
    .join("");
  return new Response(
    new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(payload));
        controller.close();
      },
    }),
    { status, headers: { "content-type": "text/event-stream" } },
  );
}

async function collect(stream: AsyncIterable<ModelEvent>): Promise<ModelEvent[]> {
  const out: ModelEvent[] = [];
  for await (const event of stream) out.push(event);
  return out;
}

const baseProfile = {
  id: "p-responses",
  name: "OpenAI Responses",
  kind: "openai-responses" as const,
  baseUrl: "https://api.openai.com/v1",
  model: "gpt-5",
  apiKey: "sk-test-secret",
};

describe("OpenAiResponsesProvider", () => {
  it("normalizes /responses endpoint without doubling suffix", () => {
    expect(responsesEndpoint("https://api.openai.com/v1")).toBe(
      "https://api.openai.com/v1/responses",
    );
    expect(responsesEndpoint("https://api.openai.com/v1/")).toBe(
      "https://api.openai.com/v1/responses",
    );
    expect(responsesEndpoint("https://api.openai.com/v1/responses")).toBe(
      "https://api.openai.com/v1/responses",
    );
    expect(responsesEndpoint("https://api.openai.com/v1/responses/")).toBe(
      "https://api.openai.com/v1/responses",
    );
  });

  it("serializes system instructions, multimodal user input, assistant tool calls, tool outputs, flat tools, reasoning, and json_schema", () => {
    const request: ModelRequest = {
      sessionId: "sess-123",
      maxOutputTokens: 4096,
      temperature: 0.2,
      reasoningEffort: "high",
      responseFormat: {
        type: "json_schema",
        json_schema: {
          name: "plan_output",
          strict: true,
          schema: { type: "object", properties: { ok: { type: "boolean" } }, required: ["ok"] },
        },
      },
      messages: [
        { role: "system", content: "You are a helpful browser agent." },
        {
          role: "user",
          content: [
            { type: "text", text: "Click login" },
            { type: "image", mediaType: "image/png", data: "AAAA" },
          ],
        },
        {
          role: "assistant",
          content: "Clicking now.",
          toolCalls: [
            {
              id: "call_1",
              name: "click",
              arguments: { index: 3, protectedArguments: { secret: "x" } },
            },
          ],
        },
        {
          role: "tool",
          content: "",
          toolResult: {
            toolCallId: "call_1",
            name: "click",
            outputTrust: "trusted-status",
            result: '{"clicked":true}',
          },
        },
      ],
      tools: [
        {
          name: "click",
          description: "Click an element",
          parameters: {
            type: "object",
            properties: {
              url: { type: "string", format: "uri" },
              index: { type: "number" },
            },
          },
          capability: {
            scope: "page",
            effect: "reversible-write",
            risk: "low",
            executor: "content",
            replay: "never",
            permissions: [],
          },
          runtime: {
            outputTrust: "trusted-status",
            timeoutMs: 10_000,
            surfaces: ["agent"],
          },
        },
      ],
    };

    const body = buildOpenAiResponsesRequestBody("gpt-5", request);
    expect(body).toEqual({
      model: "gpt-5",
      stream: true,
      store: false,
      instructions: "You are a helpful browser agent.",
      input: [
        {
          type: "message",
          role: "user",
          content: [
            { type: "input_text", text: "Click login" },
            { type: "input_image", image_url: "data:image/png;base64,AAAA" },
          ],
        },
        {
          type: "message",
          role: "assistant",
          content: [{ type: "output_text", text: "Clicking now." }],
        },
        {
          type: "function_call",
          call_id: "call_1",
          name: "click",
          arguments: '{"index":3}',
        },
        {
          type: "function_call_output",
          call_id: "call_1",
          output: '{"clicked":true}',
        },
      ],
      tools: [
        {
          type: "function",
          name: "click",
          description: "Click an element",
          parameters: {
            type: "object",
            properties: {
              url: { type: "string" },
              index: { type: "number" },
            },
          },
          strict: false,
        },
      ],
      max_output_tokens: 4096,
      temperature: 0.2,
      reasoning: { effort: "high", summary: "auto" },
      prompt_cache_key: "sess-123",
      text: {
        format: {
          type: "json_schema",
          name: "plan_output",
          strict: true,
          schema: { type: "object", properties: { ok: { type: "boolean" } }, required: ["ok"] },
        },
      },
    });
  });

  it("minimizes reasoning for reasoning models and omits it for non-reasoning models when thinking is false or off", () => {
    const gpt4oOff = buildOpenAiResponsesRequestBody("gpt-4o", {
      messages: [{ role: "user", content: "hi" }],
      tools: [],
      reasoningEffort: "off",
    });
    expect(gpt4oOff.reasoning).toBeUndefined();

    const gpt5Off = buildOpenAiResponsesRequestBody("gpt-5", {
      messages: [{ role: "user", content: "hi" }],
      tools: [],
      reasoningEffort: "off",
    });
    expect(gpt5Off.reasoning).toEqual({ effort: "minimal" });

    const gpt52NoThinking = buildOpenAiResponsesRequestBody("gpt-5.2", {
      messages: [{ role: "user", content: "hi" }],
      tools: [],
      thinking: false,
      reasoningEffort: "high",
    });
    expect(gpt52NoThinking.reasoning).toEqual({ effort: "none" });

    const o3NoThinking = buildOpenAiResponsesRequestBody("o3-mini", {
      messages: [{ role: "user", content: "hi" }],
      tools: [],
      thinking: false,
    });
    expect(o3NoThinking.reasoning).toEqual({ effort: "low" });
  });

  it("omits prompt_cache_key when cacheControlMode is none and preserves it for read_only", () => {
    const noneBody = buildOpenAiResponsesRequestBody("gpt-5", {
      sessionId: "sess-123",
      messages: [{ role: "user", content: "hi" }],
      tools: [],
      cacheControlMode: "none",
    });
    expect(noneBody.prompt_cache_key).toBeUndefined();

    const readOnlyBody = buildOpenAiResponsesRequestBody("gpt-5", {
      sessionId: "sess-123",
      messages: [{ role: "user", content: "hi" }],
      tools: [],
      cacheControlMode: "read_only",
    });
    expect(readOnlyBody.prompt_cache_key).toBe("sess-123");
  });

  it("streams reasoning, text, usage (with cache & reasoning tokens), and completed finish", async () => {
    let capturedUrl = "";
    let capturedAuth = "";
    const provider = new OpenAiResponsesProvider(baseProfile, async (input, init) => {
      capturedUrl = String(input);
      const headers = new Headers(init?.headers);
      capturedAuth = headers.get("authorization") ?? "";
      return sseResponse([
        {
          event: "response.created",
          data: { type: "response.created", response: { id: "resp_1" } },
        },
        {
          event: "response.reasoning_summary_text.delta",
          data: { type: "response.reasoning_summary_text.delta", delta: "Thinking... " },
        },
        {
          event: "response.output_text.delta",
          data: { type: "response.output_text.delta", delta: "Hello " },
        },
        {
          event: "response.output_text.delta",
          data: { type: "response.output_text.delta", delta: "world!" },
        },
        {
          event: "response.completed",
          data: {
            type: "response.completed",
            response: {
              id: "resp_1",
              status: "completed",
              usage: {
                input_tokens: 120,
                output_tokens: 45,
                total_tokens: 165,
                input_tokens_details: { cached_tokens: 80 },
                output_tokens_details: { reasoning_tokens: 15 },
              },
            },
          },
        },
      ]);
    });

    let started = 0;
    const events = await collect(
      provider.stream(
        { messages: [{ role: "user", content: "hello" }], tools: [] },
        new AbortController().signal,
        undefined,
        () => {
          started += 1;
        },
      ),
    );

    expect(capturedUrl).toBe("https://api.openai.com/v1/responses");
    expect(capturedAuth).toBe("Bearer sk-test-secret");
    expect(started).toBe(1);
    expect(events).toEqual([
      { type: "reasoning", delta: "Thinking... " },
      { type: "text", delta: "Hello " },
      { type: "text", delta: "world!" },
      {
        type: "usage",
        inputTokens: 120,
        outputTokens: 45,
        totalTokens: 165,
        cacheReadTokens: 80,
        reasoningTokens: 15,
      },
      { type: "finish", reason: "completed" },
    ]);
  });

  it("streams parallel function_call items via deltas and done events", async () => {
    const provider = new OpenAiResponsesProvider(baseProfile, async () =>
      sseResponse([
        {
          event: "response.output_item.added",
          data: {
            type: "response.output_item.added",
            output_index: 0,
            item: {
              id: "fc_1",
              type: "function_call",
              call_id: "call_a",
              name: "click",
              arguments: "",
            },
          },
        },
        {
          event: "response.function_call_arguments.delta",
          data: {
            type: "response.function_call_arguments.delta",
            item_id: "fc_1",
            output_index: 0,
            delta: '{"index":',
          },
        },
        {
          event: "response.function_call_arguments.delta",
          data: {
            type: "response.function_call_arguments.delta",
            item_id: "fc_1",
            output_index: 0,
            delta: "7}",
          },
        },
        {
          event: "response.output_item.done",
          data: {
            type: "response.output_item.done",
            output_index: 1,
            item: {
              id: "fc_2",
              type: "function_call",
              call_id: "call_b",
              name: "wait",
              arguments: '{"ms":500}',
            },
          },
        },
        {
          event: "response.completed",
          data: { type: "response.completed", response: { id: "resp_2", status: "completed" } },
        },
      ]),
    );

    const events = await collect(
      provider.stream(
        { messages: [{ role: "user", content: "do two things" }], tools: [] },
        new AbortController().signal,
      ),
    );

    expect(events.filter((e) => e.type === "tool-call")).toEqual([
      { type: "tool-call", id: "call_a", name: "click", arguments: { index: 7 } },
      { type: "tool-call", id: "call_b", name: "wait", arguments: { ms: 500 } },
    ]);
    expect(events.at(-1)).toEqual({
      type: "finish",
      reason: "tool_calls",
      toolCallsPresent: true,
    });
  });

  it("maps response.incomplete max_output_tokens to truncated and content_filter to filtered", async () => {
    const truncatedProvider = new OpenAiResponsesProvider(baseProfile, async () =>
      sseResponse([
        {
          event: "response.output_text.delta",
          data: { type: "response.output_text.delta", delta: "partial" },
        },
        {
          event: "response.incomplete",
          data: {
            type: "response.incomplete",
            response: {
              id: "resp_3",
              status: "incomplete",
              incomplete_details: { reason: "max_output_tokens" },
            },
          },
        },
      ]),
    );

    const truncatedEvents = await collect(
      truncatedProvider.stream(
        { messages: [{ role: "user", content: "long" }], tools: [] },
        new AbortController().signal,
      ),
    );
    expect(truncatedEvents.at(-1)).toEqual({ type: "finish", reason: "truncated" });

    const filteredProvider = new OpenAiResponsesProvider(baseProfile, async () =>
      sseResponse([
        {
          event: "response.incomplete",
          data: {
            type: "response.incomplete",
            response: {
              id: "resp_4",
              status: "incomplete",
              incomplete_details: { reason: "content_filter" },
            },
          },
        },
      ]),
    );

    const filteredEvents = await collect(
      filteredProvider.stream(
        { messages: [{ role: "user", content: "blocked" }], tools: [] },
        new AbortController().signal,
      ),
    );
    expect(filteredEvents.at(-1)).toEqual({ type: "finish", reason: "filtered" });
  });

  it("throws ProviderStreamError on response.failed and missing terminal marker", async () => {
    const failedProvider = new OpenAiResponsesProvider(baseProfile, async () =>
      sseResponse([
        {
          event: "response.failed",
          data: {
            type: "response.failed",
            response: {
              id: "resp_err",
              status: "failed",
              error: { code: "rate_limit_exceeded", message: "Too many requests" },
            },
          },
        },
      ]),
    );

    await expect(
      collect(
        failedProvider.stream(
          { messages: [{ role: "user", content: "hi" }], tools: [] },
          new AbortController().signal,
        ),
      ),
    ).rejects.toThrow(ProviderStreamError);

    const truncatedStreamProvider = new OpenAiResponsesProvider(baseProfile, async () =>
      sseResponse([
        {
          event: "response.output_text.delta",
          data: { type: "response.output_text.delta", delta: "cut off" },
        },
      ]),
    );

    await expect(
      collect(
        truncatedStreamProvider.stream(
          { messages: [{ role: "user", content: "hi" }], tools: [] },
          new AbortController().signal,
        ),
      ),
    ).rejects.toThrow(/ended before a terminal marker/iu);
  });
});
