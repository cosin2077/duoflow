import { readFile } from "node:fs/promises";
import { CanonicalMessageSchema, createId, ProviderProfileSchema } from "@web-assist/contracts";
import { describe, expect, it, vi } from "vitest";

import { AnthropicProvider } from "./anthropic";
import { ProviderStreamError } from "./errors";
import { GeminiProvider } from "./gemini";
import { OpenAiCompatibleProvider } from "./openai-compatible";
import type { ModelEvent, ModelProvider, ProviderFetch } from "./types";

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

async function collect(provider: ModelProvider, signal = new AbortController().signal) {
  const events: ModelEvent[] = [];
  for await (const event of provider.stream(request(), signal)) events.push(event);
  return events;
}

describe("model provider adapters", () => {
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
    expect(events.at(-1)).toEqual({ type: "finish", reason: "tool_calls" });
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
});
