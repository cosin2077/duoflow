import type { ModelRequest } from "@duoflow/agent-core";
import { ProviderProfileSchema } from "@duoflow/contracts";
import { describe, expect, it, vi } from "vitest";
import { completeResearchRequest, createReadingAidCache } from "./completion";
import { translationPreview } from "./translation-output";

const profile = ProviderProfileSchema.parse({
  id: "fixture",
  name: "Fixture",
  kind: "openai-compatible",
  baseUrl: "https://example.test/v1",
  model: "model",
  apiKey: "fixture",
});
const input = {
  kind: "translate" as const,
  text: "fragment",
  targetLanguage: "zh-CN",
  pageUrl: "https://example.test/article",
};
describe("ordinary translation contract", () => {
  it("streams only answer text with no tools, disabled reasoning, compact prompt/budget, and stable cache key", async () => {
    let request: ModelRequest | undefined;
    const content = vi.fn();
    const longParagraph = `${"A".repeat(400)} Unhobbling Agent Harnesses ${"B".repeat(400)}`;
    const result = await completeResearchRequest(
      {
        ...input,
        text: "Unhobbling Agent Harnesses",
        context: {
          title: "Harness Design",
          paragraph: longParagraph,
          before: "ignored duplicate",
          after: "ignored duplicate",
        },
      },
      {
        loadProfile: async () => profile,
        createProvider: () => ({
          profile,
          async *stream(value) {
            request = value;
            yield { type: "reasoning", delta: "hidden" };
            yield { type: "text", delta: "译文：第一行\n" };
            yield { type: "text", delta: "第二行\n释义：简短说明" };
            yield { type: "finish", reason: "stop" };
          },
        }),
      },
      undefined,
      content,
    );
    expect(request).toMatchObject({
      sessionId: "duoflow:reading-aid:translate",
      tools: [],
      maxOutputTokens: 512,
      thinking: false,
      reasoningEffort: "off",
    });
    const userPrompt = String(request?.messages[1]?.content ?? "");
    expect(userPrompt).toContain("<text>Unhobbling Agent Harnesses</text>");
    expect(userPrompt).toContain("标题：Harness Design");
    expect(userPrompt).not.toContain("https://example.test/article");
    expect(userPrompt.length).toBeLessThan(460);
    expect(content.mock.calls.map(([text]) => text)).toEqual([
      "译文：第一行\n",
      "译文：第一行\n第二行\n释义：简短说明",
    ]);
    expect(result.translation).toBe("第一行\n第二行");
    expect(result.explanation).toBe("简短说明");
  });
  it("uses ReadingAidCache on repeat translation and bypasses it when bypassCache is true", async () => {
    const cache = createReadingAidCache();
    let calls = 0;
    const createProvider = () => ({
      profile,
      async *stream() {
        calls += 1;
        yield { type: "text" as const, delta: `译文：结果${calls}` };
        yield { type: "finish" as const, reason: "stop" };
      },
    });
    const first = await completeResearchRequest(input, {
      loadProfile: async () => profile,
      createProvider,
      cache,
    });
    const contentOnCacheHit = vi.fn();
    const second = await completeResearchRequest(
      input,
      { loadProfile: async () => profile, createProvider, cache },
      undefined,
      contentOnCacheHit,
    );
    const retried = await completeResearchRequest(
      { ...input, bypassCache: true },
      { loadProfile: async () => profile, createProvider, cache },
    );
    expect(first.translation).toBe("结果1");
    expect(second.translation).toBe("结果1");
    expect(contentOnCacheHit).toHaveBeenCalledWith("译文：结果1");
    expect(retried.translation).toBe("结果2");
    expect(calls).toBe(2);
  });
  it("never executes an unexpected translation tool call", async () => {
    const search = {
      search: vi.fn(),
      extract: vi.fn(),
      batchSearch: vi.fn(),
      getSubDomains: vi.fn(),
    };
    await expect(
      completeResearchRequest(input, {
        loadProfile: async () => profile,
        search,
        createProvider: () => ({
          profile,
          async *stream() {
            yield {
              type: "tool-call",
              id: "call",
              name: "web_search",
              arguments: { query: "fragment" },
            };
            yield { type: "finish", reason: "tool_calls", toolCallsPresent: true };
          },
        }),
      }),
    ).rejects.toThrow("意外返回工具调用");
    expect(search.search).not.toHaveBeenCalled();
  });
  it("keeps Chinese explanations without placeholder translations", () => {
    expect(translationPreview("译文：原文为中文，略\n释义：必要解释")).toEqual({
      kind: "translation",
      explanation: "必要解释",
      explicitTranslation: true,
      sources: [],
    });
    expect(translationPreview('{"translation":')).toBeUndefined();
  });
});
