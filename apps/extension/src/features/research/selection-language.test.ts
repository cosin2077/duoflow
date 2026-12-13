import { describe, expect, it } from "vitest";

import {
  explanationHeading,
  isChineseSelection,
  translationActionLabel,
} from "./selection-language";

describe("selection language labelling", () => {
  it.each([
    "这是一段中文选区。",
    "中文里夹着 Kubernetes 这样的术语",
    "DuoFlow 是一个开源 Chrome 扩展，支持 OpenAI、Anthropic 与 MCP 工具调用",
    "「引号」与标点也算中文 123",
  ])("treats %s as Chinese", (text) => {
    expect(isChineseSelection(text)).toBe(true);
    expect(translationActionLabel(text)).toBe("解释");
    expect(explanationHeading(text)).toBe("释义（已是中文）");
  });

  it.each([
    "This is an English paragraph.",
    "Bonjour, ceci est un texte français.",
    "これは日本語の文章です。",
    "한국어 문장입니다.",
    "   ",
    "",
  ])("does not treat %s as Chinese", (text) => {
    expect(isChineseSelection(text)).toBe(false);
    expect(translationActionLabel(text)).toBe("翻译");
    expect(explanationHeading(text)).toBe("释义");
  });

  it("keeps a caller-supplied heading for non-Chinese selections", () => {
    expect(explanationHeading("plain english", "释义")).toBe("释义");
  });
});
