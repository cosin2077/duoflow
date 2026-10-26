import { OpenAiCompatibleProvider } from "@web-assist/agent-core";
import { ProviderProfileSchema } from "@web-assist/contracts";
import { describe, expect, it, vi } from "vitest";

import { testProviderConnection } from "./provider-connection";

const profile = ProviderProfileSchema.parse({
  id: "primary",
  name: "主模型",
  kind: "openai-compatible",
  baseUrl: "https://provider.example/v1",
  model: "agent-model",
  apiKey: "secret-value",
});

describe("testProviderConnection", () => {
  it("consumes a real model stream through its finish event", async () => {
    const stream = vi.fn(async function* () {
      yield { type: "text" as const, delta: "OK" };
      yield { type: "finish" as const, reason: "stop" };
    });
    const createProvider = vi.fn(() => ({ profile, stream }));
    const now = vi.fn().mockReturnValueOnce(100).mockReturnValueOnce(142);

    await expect(
      testProviderConnection(profile, { createProvider, now, timeoutMs: 1_000 }),
    ).resolves.toEqual({ latencyMs: 42 });
    expect(createProvider).toHaveBeenCalledWith(profile);
    expect(stream).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: expect.any(String), maxOutputTokens: 1024, tools: [] }),
      expect.any(AbortSignal),
    );
  });

  it("sends a compatible probe without empty tools or forced sampling parameters", async () => {
    const bodies: Record<string, unknown>[] = [];
    const fetch = vi.fn(async (_input: unknown, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)));
      return new Response(
        'data: {"choices":[{"delta":{"content":"OK"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
      );
    });
    await testProviderConnection(profile, {
      createProvider: (input) => new OpenAiCompatibleProvider(input, fetch),
      now: Date.now,
      timeoutMs: 1000,
    });
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toMatchObject({ max_completion_tokens: 1024 });
    expect(bodies[0]).not.toHaveProperty("thinking");
    expect(bodies[0]).not.toHaveProperty("tools");
    expect(bodies[0]).not.toHaveProperty("temperature");
  });

  it("accepts a length-truncated probe reply as a working connection", async () => {
    const createProvider = () => ({
      profile,
      async *stream() {
        yield { type: "finish" as const, reason: "truncated" };
      },
    });
    await expect(
      testProviderConnection(profile, { createProvider, now: Date.now, timeoutMs: 1_000 }),
    ).resolves.toMatchObject({ latencyMs: expect.any(Number) });
  });

  it("maps provider failures with a redacted detail and never the secret", async () => {
    const createProvider = () => ({
      profile,
      async *stream() {
        yield await Promise.reject<never>(new Error("upstream rejected secret-value"));
      },
    });

    await expect(
      testProviderConnection(profile, { createProvider, now: Date.now, timeoutMs: 1_000 }),
    ).rejects.toMatchObject({
      code: "PROVIDER_ERROR",
      message: expect.stringContaining(
        "连接测试失败，请检查 API 地址、密钥和模型（upstream rejected",
      ),
    });
    await expect(
      testProviderConnection(profile, { createProvider, now: Date.now, timeoutMs: 1_000 }),
    ).rejects.not.toMatchObject({ message: expect.stringContaining("secret-value") });
  });

  it("aborts a provider test that exceeds the timeout", async () => {
    const createProvider = () => ({
      profile,
      async *stream(_request: unknown, signal: AbortSignal) {
        yield await new Promise<never>((_, reject) => {
          signal.addEventListener("abort", () => reject(signal.reason), { once: true });
        });
      },
    });

    await expect(
      testProviderConnection(profile, { createProvider, now: Date.now, timeoutMs: 1 }),
    ).rejects.toMatchObject({ code: "PROVIDER_TIMEOUT", message: "连接测试超时，请稍后重试" });
  });
});
