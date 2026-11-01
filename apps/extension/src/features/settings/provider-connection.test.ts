import { OpenAiCompatibleProvider } from "@web-assist/agent-core";
import { ProviderProfileSchema } from "@web-assist/contracts";
import { describe, expect, it, vi } from "vitest";

import { presentProviderConnectionError, testProviderConnection } from "./provider-connection";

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

  it("keeps gateway availability diagnostics redacted and maps common status failures", async () => {
    const createProvider = () => ({
      profile,
      async *stream() {
        yield await Promise.reject<never>(
          new Error(
            "HTTP 503: no available provider · no_available_provider · 0 · 0 · 9999 · 10000 · secret-value",
          ),
        );
      },
    });
    let connectionError: unknown;
    try {
      await testProviderConnection(profile, {
        createProvider,
        now: Date.now,
        timeoutMs: 1_000,
      });
    } catch (error) {
      connectionError = error;
    }

    const presented = presentProviderConnectionError(connectionError, profile);
    expect(presented.summary).toBe("网关没有该模型的可用服务，请检查模型名称或网关配置");
    expect(presented.detail).toContain("9999");
    expect(presented.detail).toContain("[redacted]");
    expect(presented.detail).not.toContain("secret-value");

    expect(presentProviderConnectionError("HTTP 401 unauthorized", profile).summary).toContain(
      "API 密钥",
    );
    expect(presentProviderConnectionError("HTTP 403 forbidden", profile).summary).toContain(
      "拒绝访问",
    );
    expect(presentProviderConnectionError("HTTP 429 rate limited", profile).summary).toContain(
      "额度不足",
    );
    expect(presentProviderConnectionError("连接测试超时", profile).summary).toContain("超时");
    expect(presentProviderConnectionError("HTTP 503 unavailable", profile).summary).toContain(
      "服务暂时不可用",
    );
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
