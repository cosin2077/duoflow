import type { ModelProvider, ModelRequest } from "@web-assist/agent-core";
import { ProviderProfileSchema } from "@web-assist/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createMemorySummarizer } from "./memory-summarizer";

const profile = ProviderProfileSchema.parse({
  id: "primary",
  name: "Primary",
  kind: "openai-compatible",
  baseUrl: "https://provider.example/v1",
  model: "agent-model",
  apiKey: "secret",
});

afterEach(() => {
  vi.useRealTimers();
});

describe("memory summarizer", () => {
  it("uses the site provider, input limit, output token budget and character cap", async () => {
    let request: ModelRequest | undefined;
    const createProvider = vi.fn(
      (selectedProfile): ModelProvider => ({
        profile: selectedProfile,
        async *stream(modelRequest) {
          request = modelRequest;
          yield { type: "text", delta: "- 摘要".repeat(200) };
          yield { type: "finish", reason: "stop" };
        },
      }),
    );
    const loadProfile = vi.fn(async () => profile);
    const summarize = createMemorySummarizer({ loadProfile, createProvider });

    await expect(
      summarize(
        {
          scope: "site",
          site: "docs.example.test",
          pageUrl: "https://docs.example.test/article",
          sessionId: "summary-session-stable",
          content: "记忆".repeat(5_000),
        },
        new AbortController().signal,
      ),
    ).resolves.toHaveLength(500);
    expect(loadProfile).toHaveBeenCalledWith("https://docs.example.test/article");
    expect(createProvider).toHaveBeenCalledWith(profile);
    expect(request?.messages[0]?.content).toContain("最多 6 条、共 500 字");
    expect(request?.messages[1]?.content).toHaveLength(4_000);
    expect(request?.maxOutputTokens).toBe(2_000);
    expect(request?.tools).toEqual([]);
    expect(request?.sessionId).toBe("summary-session-stable");
  });

  it("enforces an initial response timeout", async () => {
    vi.useFakeTimers();
    const summarize = createMemorySummarizer({
      loadProfile: async () => profile,
      createProvider: (selectedProfile) => ({
        profile: selectedProfile,
        async *stream() {
          await new Promise<void>(() => undefined);
          yield { type: "finish", reason: "stop" };
        },
      }),
    });
    const pending = summarize(
      { scope: "global", content: "older memory" },
      new AbortController().signal,
    );
    const rejection = expect(pending).rejects.toThrow("response timed out");
    await vi.advanceTimersByTimeAsync(30_000);
    await rejection;
  });

  it("returns null when no provider credential is configured", async () => {
    const { apiKey: _apiKey, ...unconfiguredProfile } = profile;
    const summarize = createMemorySummarizer({
      loadProfile: async () => ProviderProfileSchema.parse(unconfiguredProfile),
      createProvider: vi.fn(() => {
        throw new Error("provider should not be created");
      }),
    });
    await expect(
      summarize({ scope: "global", content: "older memory" }, new AbortController().signal),
    ).resolves.toBeNull();
  });
});
