import { ProviderProfileSchema } from "@duoflow/contracts";
import { describe, expect, it, vi } from "vitest";
import { OpenAiCompatibleProvider } from "./openai-compatible";
import type { ModelRequest } from "./types";

const profile = ProviderProfileSchema.parse({
  id: "budget",
  name: "Budget",
  kind: "openai-compatible",
  baseUrl: "https://fixture.invalid/v1",
  model: "fixture",
  apiKey: "fixture-only",
});
const response = () =>
  new Response(
    'data: {"choices":[{"delta":{"content":"answer"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
  );
const request: ModelRequest = {
  sessionId: "same-session",
  messages: [{ role: "user", content: "same user request" }],
  tools: [],
  maxOutputTokens: 12345,
};
async function drain(
  provider: OpenAiCompatibleProvider,
  signal = new AbortController().signal,
  input = request,
) {
  for await (const _event of provider.stream(input, signal)) {
  }
}

describe("explicit output limit parameter compatibility", () => {
  it("supports a legacy provider after explicit field rejection and remembers the accepted field", async () => {
    const bodies: Record<string, unknown>[] = [];
    const sessions: string[] = [];
    const fetch = vi.fn(async (_input, init) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      bodies.push(body);
      sessions.push(new Headers(init?.headers).get("x-session-id") ?? "");
      return "max_completion_tokens" in body
        ? new Response(
            JSON.stringify({
              error: { message: "Unrecognized request argument supplied: max_completion_tokens" },
            }),
            { status: 400 },
          )
        : response();
    });
    const provider = new OpenAiCompatibleProvider(profile, fetch);
    await drain(provider);
    await drain(provider);
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(sessions).toEqual(["same-session", "same-session", "same-session"]);
    expect(bodies.map((body) => body.max_completion_tokens ?? body.max_tokens)).toEqual([
      12345, 12345, 12345,
    ]);
    expect(bodies[0]).toHaveProperty("max_completion_tokens");
    expect(bodies[1]).not.toHaveProperty("max_completion_tokens");
    expect(bodies[2]).toHaveProperty("max_tokens");
    expect(bodies.map((body) => body.messages)).toEqual([
      request.messages,
      request.messages,
      request.messages,
    ]);
  });
  it.each([
    [400, "maximum context length exceeded by max_completion_tokens"],
    [400, "Unknown model; max_completion_tokens configured"],
    [400, "Unsupported model; max_completion_tokens configured"],
    [401, "Unsupported max_completion_tokens"],
    [429, "Unsupported max_completion_tokens"],
  ])("does not switch for unrelated or non-schema errors %s %s", async (status, message) => {
    const fetch = vi.fn(
      async () => new Response(JSON.stringify({ error: { message } }), { status }),
    );
    await expect(drain(new OpenAiCompatibleProvider(profile, fetch))).rejects.toMatchObject({
      status,
    });
    expect(fetch).toHaveBeenCalledOnce();
  });
  it("does not loop when both parameter spellings are rejected", async () => {
    const fetch = vi.fn(async (_input, init) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return new Response(
        JSON.stringify({
          error: {
            message: `Unsupported parameter: ${"max_tokens" in body ? "max_tokens" : "max_completion_tokens"}`,
          },
        }),
        { status: 400 },
      );
    });
    await expect(drain(new OpenAiCompatibleProvider(profile, fetch))).rejects.toMatchObject({
      status: 400,
    });
    expect(fetch).toHaveBeenCalledTimes(2);
  });
  it("does not switch on a provider error embedded in an already generating stream", async () => {
    const fetch = vi.fn(
      async () =>
        new Response(
          'data: {"choices":[{"delta":{"content":"partial"}}]}\n\ndata: {"error":{"message":"Unsupported parameter: max_completion_tokens"},"status":400}\n\n',
        ),
    );
    await expect(drain(new OpenAiCompatibleProvider(profile, fetch))).rejects.toMatchObject({
      code: "PROVIDER_ERROR",
    });
    expect(fetch).toHaveBeenCalledOnce();
  });
  it("honors cancellation before any compatibility retry", async () => {
    const controller = new AbortController();
    const fetch = vi.fn(async () => {
      controller.abort();
      return new Response(
        JSON.stringify({ error: { message: "Unsupported parameter: max_completion_tokens" } }),
        { status: 400 },
      );
    });
    await expect(
      drain(new OpenAiCompatibleProvider(profile, fetch), controller.signal),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(fetch).toHaveBeenCalledOnce();
  });
  it("sends prompt_cache_key from sessionId and falls back cleanly when a gateway rejects it", async () => {
    const bodies: Record<string, unknown>[] = [];
    const fetch = vi.fn(async (_input, init) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      bodies.push(body);
      return "prompt_cache_key" in body
        ? new Response(
            JSON.stringify({
              error: { message: "Unsupported parameter: prompt_cache_key" },
            }),
            { status: 400 },
          )
        : response();
    });
    const provider = new OpenAiCompatibleProvider(profile, fetch);
    await drain(provider);
    await drain(provider);
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(bodies[0]).toHaveProperty("prompt_cache_key", "same-session");
    expect(bodies[1]).not.toHaveProperty("prompt_cache_key");
    expect(bodies[2]).not.toHaveProperty("prompt_cache_key");
  });
});
