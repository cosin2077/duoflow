import { readFile } from "node:fs/promises";
import { CanonicalMessageSchema, createId, ProviderProfileSchema } from "@duoflow/contracts";
import { describe, expect, it, vi } from "vitest";

import { AnthropicProvider } from "./anthropic";
import { ProviderStreamError, providerHttpError, providerStreamError } from "./errors";
import { GeminiProvider } from "./gemini";
import { buildOpenAiRequestBody, OpenAiCompatibleProvider } from "./openai-compatible";
import type {
  ModelEvent,
  ModelProvider,
  ModelRequest,
  ModelStreamFrame,
  ProviderFetch,
} from "./types";

async function fixture(name: string): Promise<string> {
  return readFile(new URL(`./fixtures/${name}`, import.meta.url), "utf8");
}

function fragmentedResponse(source: string, status = 200): Response {
  const bytes = new TextEncoder().encode(source);
  const boundaries = [3, 11, 29, bytes.length];
  let offset = 0;
  return new Response(
    new ReadableStream({
      pull(controller) {
        const boundary = boundaries.shift();
        if (boundary === undefined) {
          controller.close();
          return;
        }
        controller.enqueue(bytes.subarray(offset, boundary));
        offset = boundary;
      },
    }),
    { status, headers: { "content-type": "text/event-stream" } },
  );
}

function profile(kind: "openai-compatible" | "anthropic" | "gemini") {
  return ProviderProfileSchema.parse({
    id: `provider-${kind}`,
    name: kind,
    kind,
    baseUrl: "https://provider.example/v1",
    model: "test-model",
    apiKey: "sensitive-api-key",
  });
}

function request() {
  return {
    messages: [
      CanonicalMessageSchema.parse({
        id: createId("message"),
        conversationId: createId("conversation"),
        role: "user",
        content: "Inspect the page",
        createdAt: 1,
        updatedAt: 1,
      }),
    ],
    tools: [],
  };
}

function imageRequest(): ModelRequest {
  return {
    messages: [
      {
        role: "user",
        content: [
          { type: "text", text: "Describe the screenshot" },
          { type: "image", mediaType: "image/png", data: "aW1hZ2U=" },
        ],
      },
    ],
    tools: [],
  } as unknown as ModelRequest;
}

function toolRoundMessages() {
  const conversationId = createId("conversation");
  const base = { conversationId, createdAt: 1, updatedAt: 1 };
  return [
    CanonicalMessageSchema.parse({
      ...base,
      id: createId("message"),
      role: "system",
      content: "Follow the system policy",
    }),
    CanonicalMessageSchema.parse({
      ...base,
      id: createId("message"),
      role: "user",
      content: "Inspect the page",
    }),
    CanonicalMessageSchema.parse({
      ...base,
      id: createId("message"),
      role: "assistant",
      content: "I will inspect it.",
      toolCalls: [
        {
          id: "provider-call-1",
          name: "page_snapshot",
          arguments: { depth: 2 },
        },
      ],
    }),
    CanonicalMessageSchema.parse({
      ...base,
      id: createId("message"),
      role: "tool",
      content: '{"title":"Fixture"}',
      toolResult: {
        toolCallId: "provider-call-1",
        name: "page_snapshot",
        result: '{"title":"Fixture"}',
        outputTrust: "page",
      },
    }),
  ];
}

async function collect(
  provider: ModelProvider,
  signal = new AbortController().signal,
  input: ModelRequest = request(),
  observeFrame?: (frame: ModelStreamFrame) => void,
  onResponseStarted?: () => void,
) {
  const events: ModelEvent[] = [];
  for await (const event of provider.stream(input, signal, observeFrame, onResponseStarted)) {
    events.push(event);
  }
  return events;
}

async function captureSessionHeader(
  kind: "openai-compatible" | "anthropic" | "gemini",
  options: {
    sessionId?: string;
    customHeaders?: Record<string, string>;
  } = {},
) {
  let headers: Headers | undefined;
  const fetch: ProviderFetch = vi.fn(async (_input, init) => {
    headers = new Headers(init?.headers);
    throw new Error("stop after capturing request headers");
  });
  const configured = ProviderProfileSchema.parse({
    ...profile(kind),
    ...(options.customHeaders === undefined ? {} : { customHeaders: options.customHeaders }),
  });
  const provider =
    kind === "anthropic"
      ? new AnthropicProvider(configured, fetch)
      : kind === "gemini"
        ? new GeminiProvider(configured, fetch)
        : new OpenAiCompatibleProvider(configured, fetch);
  const input = {
    ...request(),
    ...(options.sessionId === undefined ? {} : { sessionId: options.sessionId }),
  };
  await collect(provider, new AbortController().signal, input).catch(() => undefined);
  if (!headers) throw new Error("provider did not send a request");
  return headers;
}

describe("model provider adapters", () => {
  it.each(["openai-compatible", "anthropic", "gemini"] as const)(
    "keeps %s budget provenance out of the actual API body",
    async (kind) => {
      let body = "";
      const fetch: ProviderFetch = vi.fn(async (_input, init) => {
        body = String(init?.body);
        return fragmentedResponse(
          await fixture(
            kind === "anthropic"
              ? "anthropic-stream.txt"
              : kind === "gemini"
                ? "gemini-stream.txt"
                : "openai-tool-stream.txt",
          ),
        );
      });
      const provider =
        kind === "anthropic"
          ? new AnthropicProvider(profile(kind), fetch)
          : kind === "gemini"
            ? new GeminiProvider(profile(kind), fetch)
            : new OpenAiCompatibleProvider(profile(kind), fetch);
      await collect(provider, new AbortController().signal, {
        messages: [{ role: "user", content: "question", sourceMessageId: createId("message") }],
        tools: [],
      });
      expect(body).not.toContain("sourceMessageId");
      expect(body).not.toContain("message_");
      expect(body).toContain("question");
    },
  );

  it.each([
    ["openai-compatible", "openai-tool-stream.txt"],
    ["anthropic", "anthropic-stream.txt"],
    ["gemini", "gemini-stream.txt"],
  ] as const)("observes raw %s SSE frames without changing model events", async (kind, file) => {
    const fetch: ProviderFetch = vi.fn(async () => fragmentedResponse(await fixture(file)));
    const configured =
      kind === "anthropic"
        ? new AnthropicProvider(profile(kind), fetch)
        : kind === "gemini"
          ? new GeminiProvider(profile(kind), fetch)
          : new OpenAiCompatibleProvider(profile(kind), fetch);
    const observed: ModelStreamFrame[] = [];
    const onResponseStarted = vi.fn();
    const events = await collect(
      configured,
      new AbortController().signal,
      request(),
      (frame) => observed.push(frame),
      onResponseStarted,
    );

    expect(observed.length).toBeGreaterThan(0);
    expect(onResponseStarted).toHaveBeenCalledTimes(1);
    expect(observed.every((frame) => typeof frame.data === "string")).toBe(true);
    expect(events.length).toBeGreaterThan(0);
    expect(events.some((event) => event.type === "text" || event.type === "finish")).toBe(true);
  });

  it("normalizes fragmented OpenAI text, reasoning, tools, and usage", async () => {
    const fetch: ProviderFetch = vi.fn(async () =>
      fragmentedResponse(await fixture("openai-tool-stream.txt")),
    );
    const events = await collect(new OpenAiCompatibleProvider(profile("openai-compatible"), fetch));

    expect(events).toContainEqual({ type: "text", delta: "Checking " });
    expect(events).toContainEqual({ type: "reasoning", delta: "Need title" });
    expect(events).toContainEqual({
      type: "tool-call",
      id: "call_1",
      name: "page_snapshot",
      arguments: { depth: 2 },
    });
    expect(events).toContainEqual({
      type: "usage",
      inputTokens: 8,
      outputTokens: 5,
      totalTokens: 13,
    });
    expect(events.at(-1)).toEqual({
      type: "finish",
      reason: "tool_calls",
      toolCallsPresent: true,
    });
  });

  it("keeps cached input separate from total input usage", async () => {
    const stream = [
      'data: {"choices":[{"delta":{"content":"Done"},"finish_reason":"stop"}]}',
      'data: {"choices":[],"usage":{"prompt_tokens":100,"completion_tokens":10,"total_tokens":110,"prompt_tokens_details":{"cached_tokens":80},"completion_tokens_details":{"reasoning_tokens":3}}}',
      "data: [DONE]",
      "",
    ].join("\n\n");
    const provider = new OpenAiCompatibleProvider(
      profile("openai-compatible"),
      vi.fn(async () => fragmentedResponse(stream)),
    );

    await expect(collect(provider)).resolves.toContainEqual({
      type: "usage",
      inputTokens: 100,
      outputTokens: 10,
      totalTokens: 110,
      cacheReadTokens: 80,
      reasoningTokens: 3,
    });
  });

  it("uses protocol completion as a fallback when a gateway omits finish_reason", async () => {
    const stream = [
      'data: {"choices":[{"delta":{"content":"Done"},"finish_reason":null}]}',
      "data: [DONE]",
      "",
    ].join("\n\n");
    const provider = new OpenAiCompatibleProvider(
      profile("openai-compatible"),
      vi.fn(async () => fragmentedResponse(stream)),
    );

    await expect(collect(provider)).resolves.toContainEqual({
      type: "finish",
      reason: "unknown",
    });
  });

  it("marks a clean EOF after choices as retryable and preserves stream diagnostics", async () => {
    const response = new Response(
      'data: {"choices":[{"delta":{"content":"半截"},"finish_reason":null}]}\n\n',
      {
        status: 200,
        headers: {
          "content-type": "text/event-stream",
          "x-provider-name": "edge-gateway",
          "x-request-id": "request-42",
        },
      },
    );
    const error = await collect(
      new OpenAiCompatibleProvider(
        profile("openai-compatible"),
        vi.fn(async () => response),
      ),
    ).catch((cause: unknown) => cause);

    expect(error).toBeInstanceOf(ProviderStreamError);
    expect(error).toMatchObject({
      code: "PROVIDER_ERROR",
      providerCode: "gateway_stream_terminated",
      retryable: true,
      status: 200,
      provider: "edge-gateway",
      requestId: "request-42",
      contentType: "text/event-stream",
      eventCount: 1,
      charCount: 2,
    });
    expect((error as Error).message).toMatch(
      /HTTP 200.*provider edge-gateway.*request_id request-42/iu,
    );
    expect((error as Error).message).toMatch(
      /received 1 event and 2 characters.*no provider error details/iu,
    );
  });

  it("counts an empty role metadata event but no model output before early EOF", async () => {
    const response = new Response(
      'data: {"choices":[{"delta":{"role":"assistant"},"finish_reason":null}]}\n\n',
      { status: 200, headers: { "content-type": "text/event-stream" } },
    );
    const error = await collect(
      new OpenAiCompatibleProvider(
        profile("openai-compatible"),
        vi.fn(async () => response),
      ),
    ).catch((cause: unknown) => cause);

    expect(error).toMatchObject({
      providerCode: "gateway_stream_terminated",
      retryable: true,
      eventCount: 1,
      charCount: 0,
    });
  });

  it("accepts finish_reason as a terminal signal when [DONE] is omitted", async () => {
    const response = new Response(
      'data: {"choices":[{"delta":{"content":"Complete"},"finish_reason":"stop"}]}\n\n',
      { status: 200, headers: { "content-type": "text/event-stream" } },
    );
    const provider = new OpenAiCompatibleProvider(
      profile("openai-compatible"),
      vi.fn(async () => response),
    );

    await expect(collect(provider)).resolves.toContainEqual({
      type: "finish",
      reason: "completed",
    });
  });

  it("preserves structured retryable errors sent inside an SSE stream", async () => {
    const payload = {
      code: "gateway_stream_terminated",
      message: "Upstream stream ended before terminal chunk",
      origin: "gateway",
      upstream_finish_received: false,
    };
    const response = new Response(`data: ${JSON.stringify({ error: payload })}\n\n`, {
      status: 200,
      headers: { "content-type": "text/event-stream" },
    });
    const error = await collect(
      new OpenAiCompatibleProvider(
        profile("openai-compatible"),
        vi.fn(async () => response),
      ),
    ).catch((cause: unknown) => cause);

    expect(error).toMatchObject({
      providerCode: "gateway_stream_terminated",
      retryable: true,
      providerDetails: { origin: "gateway", upstream_finish_received: false },
    });
    expect((error as Error).message).toContain("Upstream stream ended before terminal chunk");
  });

  it("keeps outer gateway diagnostics when an SSE error follows partial output", async () => {
    const response = new Response(
      [
        'data: {"choices":[{"delta":{"content":"半截"}}]}',
        `data: ${JSON.stringify({
          code: "provider_request_rejected",
          error: JSON.stringify({ error: { message: "upstream context limit" } }),
          last_error_message: "Prompt exceeds max length",
          details: { failovers: 2 },
        })}`,
        "",
      ].join("\n\n"),
      {
        status: 200,
        headers: { "content-type": "text/event-stream", "x-request-id": "req-stream-1" },
      },
    );
    const error = await collect(
      new OpenAiCompatibleProvider(
        profile("openai-compatible"),
        vi.fn(async () => response),
      ),
    ).catch((cause: unknown) => cause);

    expect(error).toMatchObject({
      providerCode: "provider_request_rejected",
      retryable: false,
      lastErrorMessage: "Prompt exceeds max length",
      providerDetails: { details: { failovers: 2 } },
    });
    expect((error as Error).message).toContain("upstream context limit");
    expect((error as Error).message).toContain("Prompt exceeds max length");
  });

  it("recovers a plain JSON gateway error appended after SSE output", async () => {
    const response = new Response(
      [
        'data: {"choices":[{"delta":{"content":"半截"}}]}',
        JSON.stringify({
          code: "provider_request_rejected",
          error: JSON.stringify({ error: { message: "upstream context limit" } }),
          last_error_message: "Prompt exceeds max length",
          details: { failovers: 2 },
        }),
      ].join("\n\n"),
      { status: 200, headers: { "content-type": "text/event-stream" } },
    );
    const error = await collect(
      new OpenAiCompatibleProvider(
        profile("openai-compatible"),
        vi.fn(async () => response),
      ),
    ).catch((cause: unknown) => cause);

    expect(error).toMatchObject({
      providerCode: "provider_request_rejected",
      retryable: false,
      lastErrorMessage: "Prompt exceeds max length",
      providerDetails: { details: { failovers: 2 } },
    });
    expect((error as Error).message).toContain("upstream context limit");
    expect((error as Error).message).toContain("Prompt exceeds max length");
  });

  it("redacts credentials from stream error text and structured metadata", async () => {
    const secret = "sensitive-api-key";
    const response = new Response(
      `data: ${JSON.stringify({
        error: {
          code: "provider_rejected",
          message: `token=${secret}`,
          details: { credential: secret },
        },
      })}\n\n`,
      { status: 200, headers: { "content-type": "text/event-stream" } },
    );
    const error = await collect(
      new OpenAiCompatibleProvider(
        profile("openai-compatible"),
        vi.fn(async () => response),
      ),
    ).catch((cause: unknown) => cause);

    expect(error).toBeInstanceOf(ProviderStreamError);
    expect((error as Error).message).not.toContain(secret);
    expect(JSON.stringify((error as ProviderStreamError).providerDetails)).not.toContain(secret);
    expect((error as ProviderStreamError).providerDetails).toEqual({
      details: { credential: "[redacted]" },
    });
  });

  it("normalizes all OpenAI-compatible reasoning delta shapes without duplicating details", async () => {
    const stream = [
      'data: {"choices":[{"delta":{"reasoning":"direct"},"finish_reason":null}]}',
      'data: {"choices":[{"delta":{"thinking":" thinking"},"finish_reason":null}]}',
      'data: {"choices":[{"delta":{"reasoning_details":[{"text":" details"}]},"finish_reason":null}]}',
      'data: {"choices":[{"delta":{"reasoning_content":" preferred","reasoning_details":[{"text":" duplicate"}]},"finish_reason":"stop"}]}',
      "data: [DONE]",
      "",
    ].join("\n\n");
    const fetch: ProviderFetch = vi.fn(async () => fragmentedResponse(stream));

    const events = await collect(new OpenAiCompatibleProvider(profile("openai-compatible"), fetch));

    expect(events.filter(({ type }) => type === "reasoning")).toEqual([
      { type: "reasoning", delta: "direct" },
      { type: "reasoning", delta: " thinking" },
      { type: "reasoning", delta: " details" },
      { type: "reasoning", delta: " preferred" },
    ]);
  });

  it.each([
    "network_error",
    "ERROR",
    "timeout",
    "server_error",
    "connection_error",
    "upstream_error",
  ])(
    "treats the OpenAI-compatible %s finish reason as a retryable provider failure",
    async (reason) => {
      const stream = [
        `data: {"choices":[{"delta":{},"finish_reason":"stop","native_finish_reason":"${reason}"}]}`,
        "data: [DONE]",
        "",
      ].join("\n\n");
      const provider = new OpenAiCompatibleProvider(
        profile("openai-compatible"),
        vi.fn(async () => fragmentedResponse(stream)),
      );

      await expect(collect(provider)).rejects.toMatchObject({
        name: "ProviderStreamError",
        code: "PROVIDER_ERROR",
        retryable: true,
      });
    },
  );

  it.each([undefined, null, "", "stop", "tool_calls"])(
    "rejects native failure independently of finish_reason=%s before yielding tool calls",
    async (finishReason) => {
      const stream = [
        `data: ${JSON.stringify({
          choices: [
            {
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: "failed-call",
                    function: { name: "page_snapshot", arguments: "{}" },
                  },
                ],
              },
              ...(finishReason === undefined ? {} : { finish_reason: finishReason }),
              native_finish_reason: "network_error",
            },
          ],
        })}`,
        "data: [DONE]",
        "",
      ].join("\n\n");
      const provider = new OpenAiCompatibleProvider(
        profile("openai-compatible"),
        vi.fn(async () => fragmentedResponse(stream)),
      );
      const events: ModelEvent[] = [];
      await expect(
        (async () => {
          for await (const event of provider.stream(request(), new AbortController().signal))
            events.push(event);
        })(),
      ).rejects.toMatchObject({ code: "PROVIDER_ERROR", retryable: true });
      expect(events.some((event) => event.type === "tool-call" || event.type === "finish")).toBe(
        false,
      );
    },
  );

  it("rejects a raw failure reason even when a separate native reason is benign", async () => {
    const provider = new OpenAiCompatibleProvider(
      profile("openai-compatible"),
      vi.fn(async () =>
        fragmentedResponse(
          'data: {"choices":[{"delta":{},"finish_reason":"network_error","native_finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
        ),
      ),
    );
    await expect(collect(provider)).rejects.toMatchObject({
      code: "PROVIDER_ERROR",
      retryable: true,
    });
  });

  it("rejects a successful HTTP response that contains no OpenAI-compatible SSE events", async () => {
    const provider = new OpenAiCompatibleProvider(
      profile("openai-compatible"),
      vi.fn(
        async () =>
          new Response('{"success":true}', {
            status: 202,
            statusText: "CachedForSync",
            headers: { "content-type": "application/json" },
          }),
      ),
    );

    await expect(collect(provider)).rejects.toMatchObject({
      name: "ProviderStreamError",
      code: "PROVIDER_ERROR",
      message: expect.stringMatching(
        /invalid.*stream.*202.*CachedForSync.*application\/json.*success/iu,
      ),
    });
  });

  it("does not accept an OpenAI-compatible DONE marker without a choices event", async () => {
    const provider = new OpenAiCompatibleProvider(
      profile("openai-compatible"),
      vi.fn(async () => fragmentedResponse("data: [DONE]\n\n")),
    );

    await expect(collect(provider)).rejects.toMatchObject({
      name: "ProviderStreamError",
      code: "PROVIDER_ERROR",
      message: expect.stringMatching(/invalid.*stream.*no SSE choices events.*\[DONE\]/iu),
    });
  });

  it("serializes disabled thinking only when explicitly requested", async () => {
    const bodies: unknown[] = [];
    const fetch: ProviderFetch = vi.fn(async (_input, init) => {
      bodies.push(JSON.parse(String(init?.body)));
      return fragmentedResponse(
        'data: {"choices":[{"delta":{"content":"Done"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
      );
    });
    const provider = new OpenAiCompatibleProvider(profile("openai-compatible"), fetch);
    for await (const _event of provider.stream(
      { ...request(), thinking: false },
      new AbortController().signal,
    )) {
      /* drain */
    }
    for await (const _event of provider.stream(request(), new AbortController().signal)) {
      /* drain */
    }
    expect(bodies[0]).toMatchObject({ thinking: { type: "disabled" } });
    expect(bodies[1]).not.toHaveProperty("thinking");
  });

  it("returns prior assistant reasoning to OpenAI-compatible providers", async () => {
    let body: unknown;
    const fetch: ProviderFetch = vi.fn(async (_input, init) => {
      body = JSON.parse(String(init?.body));
      return fragmentedResponse(
        'data: {"choices":[{"delta":{"content":"Done"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
      );
    });
    const assistant = CanonicalMessageSchema.parse({
      id: createId("message"),
      conversationId: createId("conversation"),
      role: "assistant",
      content: "Earlier answer",
      reasoning: "Earlier reasoning",
      createdAt: 1,
      updatedAt: 1,
    });
    const provider = new OpenAiCompatibleProvider(profile("openai-compatible"), fetch);
    for await (const _event of provider.stream(
      { messages: [assistant], tools: [] },
      new AbortController().signal,
    )) {
      // Drain the stream so the request body and finish event are both validated.
    }

    expect(body).toMatchObject({
      messages: [
        { role: "assistant", content: "Earlier answer", reasoning_content: "Earlier reasoning" },
      ],
    });
  });

  it("forwards a strict JSON Schema response format to OpenAI-compatible providers", async () => {
    let body: unknown;
    const fetch: ProviderFetch = vi.fn(async (_input, init) => {
      body = JSON.parse(String(init?.body));
      return fragmentedResponse(
        'data: {"choices":[{"delta":{"content":"{\\"decision\\":\\"stop\\"}"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
      );
    });
    const provider = new OpenAiCompatibleProvider(profile("openai-compatible"), fetch);
    const responseFormat = {
      type: "json_schema" as const,
      json_schema: {
        name: "auto_steering_decision",
        strict: true,
        schema: {
          type: "object",
          properties: { decision: { type: "string", enum: ["continue", "stop"] } },
          required: ["decision"],
          additionalProperties: false,
        },
      },
    };

    for await (const _event of provider.stream(
      { ...request(), responseFormat } as ModelRequest,
      new AbortController().signal,
    )) {
      // Drain the stream so the serialized request body is available.
    }

    expect(body).toMatchObject({ response_format: responseFormat });
  });

  it("rebuilds an OpenAI-compatible tool round with native call linkage", async () => {
    let body: unknown;
    const fetch: ProviderFetch = vi.fn(async (_input, init) => {
      body = JSON.parse(String(init?.body)) as unknown;
      return fragmentedResponse(
        'data: {"choices":[{"delta":{"content":"Done"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
      );
    });
    const provider = new OpenAiCompatibleProvider(profile("openai-compatible"), fetch);

    for await (const _event of provider.stream(
      { messages: toolRoundMessages(), tools: [] },
      new AbortController().signal,
    )) {
      // Drain the provider stream.
    }

    expect(body).toEqual({
      model: "test-model",
      stream: true,
      stream_options: { include_usage: true },
      messages: [
        { role: "system", content: "Follow the system policy" },
        { role: "user", content: "Inspect the page" },
        {
          role: "assistant",
          content: "I will inspect it.",
          tool_calls: [
            {
              id: "provider-call-1",
              type: "function",
              function: { name: "page_snapshot", arguments: '{"depth":2}' },
            },
          ],
        },
        {
          role: "tool",
          content: '{"title":"Fixture"}',
          tool_call_id: "provider-call-1",
        },
      ],
    });
  });

  it("maps image input to the OpenAI-compatible image_url contract", async () => {
    let body: unknown;
    const fetch: ProviderFetch = vi.fn(async (_input, init) => {
      body = JSON.parse(String(init?.body));
      return fragmentedResponse(
        'data: {"choices":[{"delta":{"content":"Visible"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
      );
    });
    const provider = new OpenAiCompatibleProvider(profile("openai-compatible"), fetch);

    for await (const _event of provider.stream(imageRequest(), new AbortController().signal)) {
      // Drain the provider stream.
    }

    expect(body).toMatchObject({
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: "Describe the screenshot" },
            { type: "image_url", image_url: { url: "data:image/png;base64,aW1hZ2U=" } },
          ],
        },
      ],
    });
  });

  it("rebuilds an Anthropic tool round and preserves the system instruction", async () => {
    let body: unknown;
    const fetch: ProviderFetch = vi.fn(async (_input, init) => {
      body = JSON.parse(String(init?.body)) as unknown;
      return fragmentedResponse(await fixture("anthropic-stream.txt"));
    });
    const provider = new AnthropicProvider(profile("anthropic"), fetch);

    for await (const _event of provider.stream(
      { messages: toolRoundMessages(), tools: [] },
      new AbortController().signal,
    )) {
      // Drain the provider stream.
    }

    expect(body).toEqual({
      model: "test-model",
      stream: true,
      max_tokens: 4_096,
      system: [
        {
          type: "text",
          text: "Follow the system policy",
          cache_control: { type: "ephemeral" },
        },
      ],
      messages: [
        { role: "user", content: "Inspect the page" },
        {
          role: "assistant",
          content: [
            { type: "text", text: "I will inspect it." },
            {
              type: "tool_use",
              id: "provider-call-1",
              name: "page_snapshot",
              input: { depth: 2 },
            },
          ],
        },
        {
          role: "user",
          content: [
            {
              type: "tool_result",
              tool_use_id: "provider-call-1",
              content: '{"title":"Fixture"}',
              cache_control: { type: "ephemeral" },
            },
          ],
        },
      ],
      tools: [],
    });
  });

  it("maps image input to the Anthropic image source contract", async () => {
    let body: unknown;
    const fetch: ProviderFetch = vi.fn(async (_input, init) => {
      body = JSON.parse(String(init?.body));
      return fragmentedResponse(await fixture("anthropic-stream.txt"));
    });
    const provider = new AnthropicProvider(profile("anthropic"), fetch);

    for await (const _event of provider.stream(imageRequest(), new AbortController().signal)) {
      // Drain the provider stream.
    }

    expect(body).toMatchObject({
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: "Describe the screenshot" },
            {
              type: "image",
              source: { type: "base64", media_type: "image/png", data: "aW1hZ2U=" },
            },
          ],
        },
      ],
    });
  });

  it.each([false, true])("forwards Gemini output limits with JSON mode=%s", async (jsonMode) => {
    let body: unknown;
    const fetch: ProviderFetch = vi.fn(async (_input, init) => {
      body = JSON.parse(String(init?.body));
      return fragmentedResponse(await fixture("gemini-stream.txt"));
    });
    const provider = new GeminiProvider(profile("gemini"), fetch);
    const schema = { type: "object", properties: { answer: { type: "string" } } };
    const responseFormat: ModelRequest["responseFormat"] = {
      type: "json_schema",
      json_schema: { name: "result", strict: true, schema },
    };
    for await (const _event of provider.stream(
      { ...request(), maxOutputTokens: 123, ...(jsonMode ? { responseFormat } : {}) },
      new AbortController().signal,
    )) {
      /* Drain the actual request boundary. */
    }
    expect(body).toMatchObject({ generationConfig: { maxOutputTokens: 123 } });
    if (jsonMode)
      expect(body).toMatchObject({
        generationConfig: { responseMimeType: "application/json", responseJsonSchema: schema },
      });
  });

  it("assigns distinct Gemini call identities across requests and preserves provider identities", async () => {
    const provider = new GeminiProvider(profile("gemini"), async () =>
      fragmentedResponse(
        'data: {"candidates":[{"content":{"parts":[{"functionCall":{"name":"page_snapshot","args":{}}}]},"finishReason":"STOP"}]}\n\n',
      ),
    );
    const first = (await collect(provider)).find((event) => event.type === "tool-call");
    const second = (await collect(provider)).find((event) => event.type === "tool-call");
    expect(first?.type === "tool-call" ? first.id : undefined).toBeDefined();
    expect(first?.type === "tool-call" ? first.id : undefined).not.toBe(
      second?.type === "tool-call" ? second.id : undefined,
    );
    const identified = new GeminiProvider(profile("gemini"), async () =>
      fragmentedResponse(
        'data: {"candidates":[{"content":{"parts":[{"functionCall":{"id":"provider-call-42","name":"page_snapshot","args":{}}}]},"finishReason":"STOP"}]}\n\n',
      ),
    );
    expect(await collect(identified)).toContainEqual({
      type: "tool-call",
      id: "provider-call-42",
      name: "page_snapshot",
      arguments: {},
    });
  });

  it("recognizes a Gemini tool batch when the finish arrives in a separate frame", async () => {
    const source = [
      'data: {"candidates":[{"content":{"parts":[{"functionCall":{"name":"page_snapshot","args":{}}}]}}]}',
      'data: {"candidates":[{"finishReason":"STOP"}]}',
      "",
    ].join("\n\n");
    const provider = new GeminiProvider(
      profile("gemini"),
      vi.fn(async () => fragmentedResponse(source)),
    );
    const events = await collect(provider);
    expect(events).toContainEqual({ type: "finish", reason: "tool_calls", toolCallsPresent: true });
  });

  it("rebuilds a Gemini tool round and preserves the system instruction", async () => {
    let body: unknown;
    const fetch: ProviderFetch = vi.fn(async (_input, init) => {
      body = JSON.parse(String(init?.body)) as unknown;
      return fragmentedResponse(await fixture("gemini-stream.txt"));
    });
    const provider = new GeminiProvider(profile("gemini"), fetch);

    for await (const _event of provider.stream(
      { messages: toolRoundMessages(), tools: [] },
      new AbortController().signal,
    )) {
      // Drain the provider stream.
    }

    expect(body).toEqual({
      systemInstruction: { parts: [{ text: "Follow the system policy" }] },
      contents: [
        { role: "user", parts: [{ text: "Inspect the page" }] },
        {
          role: "model",
          parts: [
            { text: "I will inspect it." },
            {
              functionCall: {
                id: "provider-call-1",
                name: "page_snapshot",
                args: { depth: 2 },
              },
            },
          ],
        },
        {
          role: "user",
          parts: [
            {
              functionResponse: {
                id: "provider-call-1",
                name: "page_snapshot",
                response: { result: '{"title":"Fixture"}' },
              },
            },
          ],
        },
      ],
    });
  });

  it("maps image input to the Gemini inlineData contract", async () => {
    let body: unknown;
    const fetch: ProviderFetch = vi.fn(async (_input, init) => {
      body = JSON.parse(String(init?.body));
      return fragmentedResponse(await fixture("gemini-stream.txt"));
    });
    const provider = new GeminiProvider(profile("gemini"), fetch);

    for await (const _event of provider.stream(imageRequest(), new AbortController().signal)) {
      // Drain the provider stream.
    }

    expect(body).toMatchObject({
      contents: [
        {
          role: "user",
          parts: [
            { text: "Describe the screenshot" },
            { inlineData: { mimeType: "image/png", data: "aW1hZ2U=" } },
          ],
        },
      ],
    });
  });

  it("normalizes Anthropic tool blocks and token usage", async () => {
    const fetch: ProviderFetch = vi.fn(async () =>
      fragmentedResponse(await fixture("anthropic-stream.txt")),
    );
    const events = await collect(new AnthropicProvider(profile("anthropic"), fetch));

    expect(events).toContainEqual({ type: "text", delta: "Found it" });
    expect(events).toContainEqual({
      type: "tool-call",
      id: "tool_1",
      name: "click_element",
      arguments: { index: 3 },
    });
    expect(events).toContainEqual({
      type: "usage",
      inputTokens: 9,
      outputTokens: 7,
      totalTokens: 16,
    });
  });

  it("normalizes Gemini content and usage", async () => {
    const fetch: ProviderFetch = vi.fn(async () =>
      fragmentedResponse(await fixture("gemini-stream.txt")),
    );
    const events = await collect(new GeminiProvider(profile("gemini"), fetch));

    expect(events).toEqual([
      { type: "text", delta: "Ready" },
      { type: "usage", inputTokens: 4, outputTokens: 2, totalTokens: 6 },
      { type: "finish", reason: "stop" },
    ]);
  });

  it("rejects malformed provider events", async () => {
    const fetch: ProviderFetch = vi.fn(async () => fragmentedResponse("data: {not-json}\n\n"));

    await expect(
      collect(new OpenAiCompatibleProvider(profile("openai-compatible"), fetch)),
    ).rejects.toBeInstanceOf(ProviderStreamError);
  });

  it("normalizes aborts without treating them as provider failures", async () => {
    const fetch: ProviderFetch = vi.fn(async (_input, init) => {
      if (init?.signal?.aborted) throw new DOMException("aborted", "AbortError");
      return fragmentedResponse("");
    });
    const controller = new AbortController();
    controller.abort();

    await expect(
      collect(new OpenAiCompatibleProvider(profile("openai-compatible"), fetch), controller.signal),
    ).rejects.toMatchObject({ code: "ABORTED" });
  });

  it("caps HTTP errors and removes credentials", async () => {
    const secret = "sensitive-api-key";
    const fetch: ProviderFetch = vi.fn(
      async () => new Response(`${secret}:${"x".repeat(5000)}`, { status: 401 }),
    );

    const error = await collect(
      new OpenAiCompatibleProvider(profile("openai-compatible"), fetch),
    ).catch((cause: unknown) => cause);

    expect(error).toBeInstanceOf(ProviderStreamError);
    expect((error as Error).message).not.toContain(secret);
    expect((error as Error).message.length).toBeLessThan(2300);
  });

  it.each([
    ["90", 90_000],
    ["1.25", 1_250],
  ])(
    "keeps the provider Retry-After value in HTTP error metadata (%s seconds)",
    async (header, expected) => {
      const fetch: ProviderFetch = vi.fn(
        async () =>
          new Response("rate limited", { status: 429, headers: { "retry-after": header } }),
      );
      const error = await collect(
        new OpenAiCompatibleProvider(profile("openai-compatible"), fetch),
      ).catch((cause: unknown) => cause);

      expect(error).toMatchObject({ status: 429, retryAfterMs: expected, retryable: true });
    },
  );

  it("parses an HTTP-date Retry-After relative to the response time", async () => {
    const now = Date.now();
    const retryAt = new Date(now + 90_000).toUTCString();
    const fetch: ProviderFetch = vi.fn(
      async () =>
        new Response("rate limited", { status: 503, headers: { "retry-after": retryAt } }),
    );
    const error = await collect(
      new OpenAiCompatibleProvider(profile("openai-compatible"), fetch),
    ).catch((cause: unknown) => cause);

    expect(error).toMatchObject({ status: 503, retryable: true });
    expect((error as ProviderStreamError).retryAfterMs).toBeGreaterThan(0);
    expect((error as ProviderStreamError).retryAfterMs).toBeLessThanOrEqual(90_000);
  });

  it("redacts secrets from nested gateway metadata and diagnostic headers", async () => {
    const secret = "private-provider-value";
    const response = new Response(
      JSON.stringify({
        code: "provider_rejected",
        last_error_message: `token=${secret}`,
        details: { credential: secret },
      }),
      { status: 503, headers: { "x-provider-name": secret, "x-request-id": "request-safe" } },
    );
    const error = await providerHttpError(response, secret);

    expect(error.message).not.toContain(secret);
    expect(error.lastErrorMessage).not.toContain(secret);
    expect(error.provider).not.toContain(secret);
    expect(error.providerDetails).toEqual({ credential: "[redacted]" });
  });

  it.each(["stream", "http"] as const)(
    "redacts %s error codes and nested metadata keys as well as values",
    async (transport) => {
      const secret = "fixture-provider-metadata-secret";
      const details = { [secret]: [{ [secret]: secret }] };
      const payload = { code: secret, message: `failed ${secret}`, details };
      const error =
        transport === "stream"
          ? providerStreamError(payload, [secret])
          : await providerHttpError(new Response(JSON.stringify(payload), { status: 400 }), [
              secret,
            ]);
      expect(error.message).not.toContain(secret);
      expect(error.providerCode).toBe("[redacted]");
      expect(JSON.stringify(error)).not.toContain(secret);
      const redactedDetails = { "[redacted]": [{ "[redacted]": "[redacted]" }] };
      expect(error.providerDetails).toEqual(
        transport === "stream" ? { details: redactedDetails } : redactedDetails,
      );
    },
  );

  it.each(["pending", "rejecting"] as const)(
    "settles capped HTTP errors and releases the reader with %s cancellation",
    async (cancellation) => {
      let settleCancel: (() => void) | undefined;
      const cancelled = vi.fn(() =>
        cancellation === "rejecting"
          ? Promise.reject(new Error("transport cancellation failed"))
          : new Promise<void>((resolve) => {
              settleCancel = resolve;
            }),
      );
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(`upstream failed ${"x".repeat(2049)}`));
        },
        cancel: cancelled,
      });
      const response = new Response(body, { status: 503, headers: { "retry-after": "2" } });
      let returned: ProviderStreamError | undefined;
      const result = providerHttpError(response).then((error) => {
        returned = error;
      });
      try {
        await vi.waitFor(() => expect(returned).toBeInstanceOf(ProviderStreamError), {
          timeout: 100,
        });
        expect(returned).toMatchObject({ status: 503, retryable: true, retryAfterMs: 2000 });
        expect(returned?.message).toContain("upstream failed");
        expect(cancelled).toHaveBeenCalledOnce();
        expect(body.locked).toBe(false);
      } finally {
        settleCancel?.();
        await result;
      }
    },
  );

  it("releases the HTTP body reader when reading the error body fails", async () => {
    const failure = new Error("HTTP error body read failed");
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.error(failure);
      },
    });
    await expect(providerHttpError(new Response(body, { status: 500 }))).rejects.toBe(failure);
    expect(body.locked).toBe(false);
  });

  it("sends custom provider headers and removes their values from HTTP errors", async () => {
    const secret = "fixture-custom-header-secret";
    const configured = ProviderProfileSchema.parse({
      ...profile("openai-compatible"),
      customHeaders: { "x-provider-key": secret },
    });
    let receivedHeaders: Headers | undefined;
    const fetch: ProviderFetch = vi.fn(async (_input, init) => {
      receivedHeaders = new Headers(init?.headers);
      return new Response(`request failed: ${secret}`, { status: 401 });
    });

    const error = await collect(new OpenAiCompatibleProvider(configured, fetch)).catch(
      (cause: unknown) => cause,
    );

    expect(receivedHeaders?.get("x-provider-key")).toBe(secret);
    expect(error).toBeInstanceOf(ProviderStreamError);
    expect((error as Error).message).not.toContain(secret);
  });

  it.each(["openai-compatible", "anthropic", "gemini"] as const)(
    "%s propagates stable session IDs and supports custom override or disabling",
    async (kind) => {
      const generated = await captureSessionHeader(kind);
      expect(generated.get("x-session-id")).toMatch(/^session_/u);

      const supplied = await captureSessionHeader(kind, { sessionId: "conversation-stable" });
      expect(supplied.get("x-session-id")).toBe("conversation-stable");

      const overridden = await captureSessionHeader(kind, {
        sessionId: "conversation-stable",
        customHeaders: { "X-Session-Id": "provider-override" },
      });
      expect(overridden.get("x-session-id")).toBe("provider-override");

      const disabled = await captureSessionHeader(kind, {
        sessionId: "conversation-stable",
        customHeaders: { "X-SESSION-ID": "" },
      });
      expect(disabled.has("x-session-id")).toBe(false);
    },
  );

  it("extracts structured provider error details without exposing the full JSON body", async () => {
    const fetch: ProviderFetch = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            error: { message: "model does not support tools", type: "invalid_request_error" },
          }),
          { status: 400, headers: { "content-type": "application/json" } },
        ),
    );

    const error = await collect(
      new OpenAiCompatibleProvider(profile("openai-compatible"), fetch),
    ).catch((cause: unknown) => cause);

    expect(error).toMatchObject({ code: "PROVIDER_ERROR" });
    expect((error as Error).message).toContain("model does not support tools");
    expect((error as Error).message).toContain("invalid_request_error");
  });

  it("omits tool_calls when an assistant message carries an empty toolCalls array", async () => {
    let capturedBody: { messages?: Record<string, unknown>[] } | undefined;
    const fetch: ProviderFetch = vi.fn(async (_input, init) => {
      capturedBody = JSON.parse(String(init?.body ?? "{}")) as {
        messages?: Record<string, unknown>[];
      };
      return new Response(
        'data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
        { status: 200, headers: { "content-type": "text/event-stream" } },
      );
    });
    const provider = new OpenAiCompatibleProvider(profile("openai-compatible"), fetch);
    const messages = [
      CanonicalMessageSchema.parse({
        id: createId("message"),
        conversationId: createId("conversation"),
        role: "assistant",
        content: "partial",
        toolCalls: [],
        createdAt: 1,
        updatedAt: 1,
      }),
    ];
    for await (const _event of provider.stream(
      { messages, tools: [] },
      new AbortController().signal,
    )) {
      // drain
    }
    expect(capturedBody?.messages?.[0]).not.toHaveProperty("tool_calls");
  });

  it("allocates separate slots for distinct OpenAI-compatible tool calls when index is omitted", async () => {
    const response = new Response(
      [
        'data: {"choices":[{"delta":{"tool_calls":[{"id":"call_1","function":{"name":"read_a","arguments":"{\\"x\\":1}"}}]}}]}',
        'data: {"choices":[{"delta":{"tool_calls":[{"id":"call_2","function":{"name":"read_b","arguments":"{\\"y\\":2}"}}]}}]}',
        'data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}',
        "data: [DONE]",
        "",
      ].join("\n\n"),
      { status: 200, headers: { "content-type": "text/event-stream" } },
    );
    const provider = new OpenAiCompatibleProvider(
      profile("openai-compatible"),
      vi.fn(async () => response),
    );
    const events = await collect(provider);
    const calls = events.filter((e) => e.type === "tool-call");
    expect(calls).toEqual([
      { type: "tool-call", id: "call_1", name: "read_a", arguments: { x: 1 } },
      { type: "tool-call", id: "call_2", name: "read_b", arguments: { y: 2 } },
    ]);
  });

  it("accounts for Anthropic cache_read_input_tokens and cache_creation_input_tokens in usage", async () => {
    const response = new Response(
      [
        'event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":50,"cache_read_input_tokens":1200,"cache_creation_input_tokens":300}}}',
        'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"hi"}}',
        'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":20}}',
        'event: message_stop\ndata: {"type":"message_stop"}',
        "",
      ].join("\n\n"),
      { status: 200, headers: { "content-type": "text/event-stream" } },
    );
    const provider = new AnthropicProvider(
      profile("anthropic"),
      vi.fn(async () => response),
    );
    const events = await collect(provider);
    expect(events).toContainEqual({
      type: "usage",
      inputTokens: 1550,
      outputTokens: 20,
      totalTokens: 1570,
      cacheReadTokens: 1200,
      cacheWriteTokens: 300,
    });
  });

  it("maps reasoningEffort to provider-specific request payloads", async () => {
    const captureBody = async (
      providerFactory: (fetchFn: ProviderFetch) => ModelProvider,
      reasoningEffort: NonNullable<ModelRequest["reasoningEffort"]>,
      ssePayload: string,
    ): Promise<Record<string, unknown>> => {
      let body: Record<string, unknown> = {};
      const fetchFn: ProviderFetch = vi.fn(async (_url, init) => {
        body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        return new Response(ssePayload, {
          status: 200,
          headers: { "content-type": "text/event-stream" },
        });
      });
      const provider = providerFactory(fetchFn);
      for await (const _event of provider.stream(
        { ...request(), reasoningEffort },
        new AbortController().signal,
      )) {
        // drain
      }
      return body;
    };

    const openAiSse = 'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n';
    const openAiHigh = await captureBody(
      (f) => new OpenAiCompatibleProvider(profile("openai-compatible"), f),
      "high",
      openAiSse,
    );
    expect(openAiHigh.reasoning_effort).toBe("high");
    const openAiOff = await captureBody(
      (f) => new OpenAiCompatibleProvider(profile("openai-compatible"), f),
      "off",
      openAiSse,
    );
    expect(openAiOff.thinking).toEqual({ type: "disabled" });

    const anthropicSse = [
      'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"}}',
      'event: message_stop\ndata: {"type":"message_stop"}',
      "",
    ].join("\n\n");
    const anthropicMedium = await captureBody(
      (f) => new AnthropicProvider(profile("anthropic"), f),
      "medium",
      anthropicSse,
    );
    expect(anthropicMedium.thinking).toEqual({ type: "enabled", budget_tokens: 8192 });
    const anthropicOff = await captureBody(
      (f) => new AnthropicProvider(profile("anthropic"), f),
      "off",
      anthropicSse,
    );
    expect(anthropicOff.thinking).toEqual({ type: "disabled" });

    const geminiSse = 'data: {"candidates":[{"finishReason":"STOP"}]}\n\n';
    const geminiLow = await captureBody(
      (f) => new GeminiProvider(profile("gemini"), f),
      "low",
      geminiSse,
    );
    expect(geminiLow.generationConfig).toMatchObject({ thinkingConfig: { thinkingBudget: 2048 } });
    const geminiOff = await captureBody(
      (f) => new GeminiProvider(profile("gemini"), f),
      "off",
      geminiSse,
    );
    expect(geminiOff.generationConfig).toMatchObject({ thinkingConfig: { thinkingBudget: 0 } });

    // `thinking: false` alone must disable thinking on Gemini and Anthropic too (e.g. translation requests).
    let geminiNoThinkingBody: Record<string, unknown> = {};
    const geminiNoThinking = new GeminiProvider(profile("gemini"), async (_input, init) => {
      geminiNoThinkingBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return fragmentedResponse(geminiSse);
    });
    for await (const _event of geminiNoThinking.stream(
      { ...request(), thinking: false },
      new AbortController().signal,
    )) {
      /* drain */
    }
    expect(geminiNoThinkingBody.generationConfig).toMatchObject({
      thinkingConfig: { thinkingBudget: 0 },
    });

    let anthropicNoThinkingBody: Record<string, unknown> = {};
    const anthropicNoThinking = new AnthropicProvider(
      profile("anthropic"),
      async (_input, init) => {
        anthropicNoThinkingBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
        return fragmentedResponse(anthropicSse);
      },
    );
    for await (const _event of anthropicNoThinking.stream(
      { ...request(), thinking: false },
      new AbortController().signal,
    )) {
      /* drain */
    }
    expect(anthropicNoThinkingBody.thinking).toEqual({ type: "disabled" });

    // Strict OpenAI-compatible gateways that reject `thinking` fall back cleanly on HTTP 400.
    const openAiRetryBodies: Array<Record<string, unknown>> = [];
    const strictOpenAi = new OpenAiCompatibleProvider(
      profile("openai-compatible"),
      async (_input, init) => {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        openAiRetryBodies.push(body);
        if (openAiRetryBodies.length === 1) {
          return new Response(
            JSON.stringify({ error: { message: "Unknown parameter: 'thinking'" } }),
            { status: 400, headers: { "content-type": "application/json" } },
          );
        }
        return fragmentedResponse(openAiSse);
      },
    );
    for await (const _event of strictOpenAi.stream(
      { ...request(), thinking: false },
      new AbortController().signal,
    )) {
      /* drain */
    }
    expect(openAiRetryBodies).toHaveLength(2);
    expect(openAiRetryBodies[0]?.thinking).toEqual({ type: "disabled" });
    expect(openAiRetryBodies[1]?.thinking).toBeUndefined();
  });

  it("strips internal protectedArguments sentinel from historical tool calls across providers", async () => {
    const toolCall = {
      id: "call_prot_1",
      name: "call_tool",
      arguments: {
        name: "manage_skills",
        arguments: { action: "list", scope: "all" },
        protectedArguments: true,
      },
    };
    const history: ModelRequest["messages"] = [
      { role: "user", content: "list skills" },
      { role: "assistant", content: "", toolCalls: [toolCall] },
      {
        role: "tool",
        content: '{"ok":true,"skills":[]}',
        toolResult: {
          toolCallId: "call_prot_1",
          name: "call_tool",
          result: '{"ok":true,"skills":[]}',
          outputTrust: "trusted-status",
          status: "completed",
        },
      },
    ];
    const okSse = (payload: string) =>
      new Response(payload, { status: 200, headers: { "content-type": "text/event-stream" } });
    let openAiBody = "";
    const openAi = new OpenAiCompatibleProvider(profile("openai-compatible"), async (_u, init) => {
      openAiBody = String(init?.body ?? "");
      return okSse('data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
    });
    for await (const _e of openAi.stream(
      { ...request(), messages: history },
      new AbortController().signal,
    )) {
      // drain
    }
    expect(openAiBody).not.toContain("protectedArguments");
    expect(openAiBody).toContain("manage_skills");

    let anthropicBody = "";
    const anthropic = new AnthropicProvider(profile("anthropic"), async (_u, init) => {
      anthropicBody = String(init?.body ?? "");
      return okSse(
        'event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":1}}}\n\nevent: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"}}\n\nevent: message_stop\ndata: {"type":"message_stop"}\n\n',
      );
    });
    for await (const _e of anthropic.stream(
      { ...request(), messages: history },
      new AbortController().signal,
    )) {
      // drain
    }
    expect(anthropicBody).not.toContain("protectedArguments");

    let geminiBody = "";
    const gemini = new GeminiProvider(profile("gemini"), async (_u, init) => {
      geminiBody = String(init?.body ?? "");
      return okSse('data: {"candidates":[{"finishReason":"STOP"}]}\n\n');
    });
    for await (const _e of gemini.stream(
      { ...request(), messages: history },
      new AbortController().signal,
    )) {
      // drain
    }
    expect(geminiBody).not.toContain("protectedArguments");
  });

  it("strips additionalProperties and other OpenAPI-unsupported JSON Schema keywords from Gemini function declarations", async () => {
    let parsedBody: Record<string, unknown> | undefined;
    const gemini = new GeminiProvider(profile("gemini"), async (_u, init) => {
      parsedBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      return fragmentedResponse('data: {"candidates":[{"finishReason":"STOP"}]}\n\n');
    });
    for await (const _e of gemini.stream(
      {
        messages: [{ role: "user", content: "open tab" }],
        tools: [
          {
            name: "browser_tab_open",
            description: "Open a tab",
            parameters: {
              type: "object",
              additionalProperties: false,
              properties: {
                url: { type: "string", format: "uri", default: "https://example.com" },
                nested: {
                  type: "object",
                  additionalProperties: false,
                  properties: { additionalProperties: { type: "boolean" } },
                },
              },
              required: ["url"],
            },
            capability: {
              scope: "browser",
              effect: "reversible-write",
              risk: "low",
              executor: "background",
              replay: "safe",
              permissions: [],
            },
            runtime: {
              outputTrust: "trusted-status",
              timeoutMs: 5_000,
              surfaces: ["agent"],
            },
          },
        ],
      },
      new AbortController().signal,
    )) {
      // drain
    }
    const tools = parsedBody?.tools as Array<{
      functionDeclarations: Array<{ parameters: Record<string, unknown> }>;
    }>;
    const params = tools[0]?.functionDeclarations[0]?.parameters as Record<string, unknown>;
    expect(params).not.toHaveProperty("additionalProperties");
    const props = params.properties as Record<string, Record<string, unknown>>;
    expect(props.url).not.toHaveProperty("format");
    expect(props.url).not.toHaveProperty("default");
    expect(props.nested).not.toHaveProperty("additionalProperties");
    // Property literally named "additionalProperties" inside `properties` is preserved!
    expect((props.nested?.properties as Record<string, unknown>)?.additionalProperties).toEqual({
      type: "boolean",
    });
  });

  it("maps Gemini functionResponse.name back to the wire functionCall.name for deferred call_tool calls and preserves finishMessage", async () => {
    let sentBody: Record<string, unknown> | undefined;
    const fakeFetch: typeof fetch = async (_input, init) => {
      sentBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      const sse =
        'data: {"candidates":[{"finishReason":"MALFORMED_FUNCTION_CALL","finishMessage":"Malformed function call: call_default_api:page_snapshot{}"}]}\n\n';
      return new Response(sse, {
        status: 200,
        headers: { "content-type": "text/event-stream" },
      });
    };
    const provider = new GeminiProvider(
      {
        id: "gem-test",
        name: "Gemini",
        kind: "gemini",
        baseUrl: "https://generativelanguage.googleapis.com/v1beta",
        model: "gemini-2.5-flash",
        apiKey: "test-key",
      },
      fakeFetch,
    );
    const events = [];
    for await (const ev of provider.stream(
      {
        messages: [
          { role: "user", content: "Inspect page" },
          {
            role: "assistant",
            content: "",
            toolCalls: [
              {
                id: "tool_11111111-1111-4111-8111-111111111111",
                name: "call_tool",
                arguments: { name: "page_source_overlay_apply", arguments: {} },
                status: "committed",
              },
            ],
          },
          {
            role: "tool",
            content: "failed",
            toolResult: {
              toolCallId: "tool_11111111-1111-4111-8111-111111111111",
              name: "page_source_overlay_apply",
              status: "failed",
              result: '{"error":"permission disabled"}',
              outputTrust: "trusted-status",
            },
          },
        ],
        tools: [],
      },
      new AbortController().signal,
    )) {
      events.push(ev);
    }
    const contents = (sentBody?.contents ?? []) as Array<{
      role: string;
      parts: Array<{ functionResponse?: { name: string } }>;
    }>;
    const fnResp = contents.find((c) => c.parts.some((p) => p.functionResponse))?.parts[0]
      ?.functionResponse;
    expect(fnResp?.name).toBe("call_tool");
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "finish",
        reason: "malformed_function_call",
        message: "Malformed function call: call_default_api:page_snapshot{}",
      }),
    );
  });

  it("sends x-opencode-session automatically for OpenCode endpoints using the conversation sessionId", async () => {
    let capturedHeaders: Record<string, string> | undefined;
    const provider = new OpenAiCompatibleProvider(
      {
        ...profile("openai-compatible"),
        baseUrl: "https://opencode.ai/zen/go/v1",
      },
      async (_u, init) => {
        capturedHeaders = init?.headers as Record<string, string>;
        return fragmentedResponse(
          'data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
        );
      },
    );
    for await (const _ev of provider.stream(
      { ...request(), sessionId: "conv_opencode_123" },
      new AbortController().signal,
    )) {
      // drain
    }
    expect(capturedHeaders?.["x-session-id"]).toBe("conv_opencode_123");
    expect(capturedHeaders?.["x-opencode-session"]).toBe("conv_opencode_123");
  });

  it("respects cacheControlMode on AnthropicProvider and OpenAiCompatibleProvider", async () => {
    let anthropicNoneBody: Record<string, unknown> | undefined;
    let anthropicReadOnlyBody: Record<string, unknown> | undefined;
    const anthropic = new AnthropicProvider(profile("anthropic"), async (_u, init) => {
      const parsed = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      if (!anthropicNoneBody) anthropicNoneBody = parsed;
      else anthropicReadOnlyBody = parsed;
      return fragmentedResponse(
        [
          'event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":10}}}\n\n',
          'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"ok"}}\n\n',
          'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":2}}\n\n',
          'event: message_stop\ndata: {"type":"message_stop"}\n\n',
        ].join(""),
      );
    });
    const baseReq = {
      ...request(),
      sessionId: "sess-cache-mode",
      tools: [
        {
          name: "page_snapshot",
          description: "snapshot",
          parameters: { type: "object", properties: {} },
          capability: {
            scope: "page" as const,
            effect: "read" as const,
            risk: "low" as const,
            executor: "content" as const,
            replay: "safe" as const,
            permissions: [],
          },
          runtime: {
            outputTrust: "page" as const,
            timeoutMs: 5_000,
            surfaces: ["agent" as const],
          },
        },
      ],
      messages: [
        { role: "system" as const, content: "sys" },
        { role: "user" as const, content: "u1" },
        { role: "assistant" as const, content: "a1" },
        { role: "user" as const, content: "compact" },
      ],
    };
    for await (const _ev of anthropic.stream(
      { ...baseReq, cacheControlMode: "none" },
      new AbortController().signal,
    )) {
      // drain
    }
    for await (const _ev of anthropic.stream(
      { ...baseReq, cacheControlMode: "read_only" },
      new AbortController().signal,
    )) {
      // drain
    }
    expect(JSON.stringify(anthropicNoneBody)).not.toContain("cache_control");
    expect(JSON.stringify(anthropicReadOnlyBody?.system)).toContain("cache_control");
    expect(JSON.stringify(anthropicReadOnlyBody?.tools)).toContain("cache_control");
    const roMessages = (anthropicReadOnlyBody?.messages ?? []) as Array<{ content: unknown }>;
    // Breakpoint sits on second-to-last message (assistant prefix), NOT on final compaction tail
    expect(JSON.stringify(roMessages.at(-2))).toContain("cache_control");
    expect(JSON.stringify(roMessages.at(-1))).not.toContain("cache_control");

    const openAiNone = buildOpenAiRequestBody(
      { model: "gpt-5" },
      { ...baseReq, cacheControlMode: "none" },
    );
    const openAiReadOnly = buildOpenAiRequestBody(
      { model: "gpt-5" },
      { ...baseReq, cacheControlMode: "read_only" },
    );
    expect(openAiNone.prompt_cache_key).toBeUndefined();
    expect(openAiReadOnly.prompt_cache_key).toBe("sess-cache-mode");
  });

  it("places Anthropic cache_control on the last stable tool_result block before an ephemeral tail and replays signed thinking", async () => {
    let sentBody: Record<string, unknown> | undefined;
    const anthropic = new AnthropicProvider(profile("anthropic"), async (_u, init) => {
      sentBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      return fragmentedResponse(
        [
          'event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":10,"cache_read_input_tokens":40}}}\n\n',
          'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"step 1"}}\n\n',
          'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"signature_delta","signature":"sig_abc"}}\n\n',
          'event: content_block_delta\ndata: {"type":"content_block_delta","index":1,"delta":{"type":"text_delta","text":"done"}}\n\n',
          'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":5}}\n\n',
          'event: message_stop\ndata: {"type":"message_stop"}\n\n',
        ].join(""),
      );
    });
    const events = await collect(anthropic, new AbortController().signal, {
      tools: [],
      messages: [
        { role: "system", content: "sys" },
        { role: "user", content: "u1" },
        {
          role: "assistant",
          content: "Checking",
          reasoning: "prior thought",
          reasoningSignature: "sig_prev",
          toolCalls: [{ id: "call-1", name: "page_snapshot", arguments: {} }],
        },
        {
          role: "tool",
          content: '{"ok":true}',
          toolResult: {
            toolCallId: "call-1",
            name: "page_snapshot",
            result: '{"ok":true}',
            outputTrust: "page",
          },
        },
        { role: "user", content: "<agent_status>volatile</agent_status>", ephemeral: true },
      ],
    });
    expect(events).toContainEqual({ type: "reasoning-signature", delta: "sig_abc" });
    const wireMessages = (sentBody?.messages ?? []) as Array<{
      role: string;
      content: Array<Record<string, unknown>>;
    }>;
    // Signed thinking block is replayed verbatim ahead of text and tool_use
    expect(wireMessages[1]?.content[0]).toEqual({
      type: "thinking",
      thinking: "prior thought",
      signature: "sig_prev",
    });
    // Ephemeral status merges into the trailing user turn, while cache_control stays on tool_result
    const lastUserBlocks = wireMessages[2]?.content ?? [];
    expect(lastUserBlocks[0]).toMatchObject({
      type: "tool_result",
      tool_use_id: "call-1",
      cache_control: { type: "ephemeral" },
    });
    expect(lastUserBlocks[1]).toEqual({
      type: "text",
      text: "<agent_status>volatile</agent_status>",
    });
  });

  it("extracts fallback cacheReadTokens for DeepSeek/OpenAI-compatible gateways and Gemini cachedContentTokenCount", async () => {
    const deepseek = new OpenAiCompatibleProvider(profile("openai-compatible"), async () =>
      fragmentedResponse(
        'data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}],"usage":{"prompt_tokens":120,"completion_tokens":10,"total_tokens":130,"prompt_cache_hit_tokens":96}}\n\ndata: [DONE]\n\n',
      ),
    );
    const dsEvents = await collect(deepseek);
    expect(dsEvents).toContainEqual(
      expect.objectContaining({
        type: "usage",
        inputTokens: 120,
        cacheReadTokens: 96,
      }),
    );

    const gemini = new GeminiProvider(profile("gemini"), async () =>
      fragmentedResponse(
        'data: {"candidates":[{"content":{"parts":[{"text":"ok"}]},"finishReason":"STOP"}],"usageMetadata":{"promptTokenCount":200,"candidatesTokenCount":15,"totalTokenCount":215,"cachedContentTokenCount":160}}\n\n',
      ),
    );
    const gemEvents = await collect(gemini);
    expect(gemEvents).toContainEqual(
      expect.objectContaining({
        type: "usage",
        inputTokens: 200,
        outputTokens: 15,
        cacheReadTokens: 160,
      }),
    );
  });
});
