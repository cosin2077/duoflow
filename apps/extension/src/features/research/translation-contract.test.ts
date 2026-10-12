import type { ModelRequest } from "@web-assist/agent-core";
import { ProviderProfileSchema } from "@web-assist/contracts";
import { describe, expect, it, vi } from "vitest";
import { completeResearchRequest } from "./completion";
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
  it("streams only answer text with no tools and an 8192 token budget", async () => {
    let request: ModelRequest | undefined;
    const content = vi.fn();
    const result = await completeResearchRequest(
      input,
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
    expect(request).toMatchObject({ tools: [], maxOutputTokens: 8192, thinking: false });
    expect(content.mock.calls.map(([text]) => text)).toEqual([
      "译文：第一行\n",
      "译文：第一行\n第二行\n释义：简短说明",
    ]);
    expect(result.translation).toBe("第一行\n第二行");
    expect(result.explanation).toBe("简短说明");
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
      sources: [],
    });
    expect(translationPreview('{"translation":')).toBeUndefined();
  });
});
