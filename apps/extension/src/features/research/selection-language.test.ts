import { describe, expect, it } from "vitest";

import { parseReadingAidResult } from "./completion";
import {
  explanationHeading,
  isChineseSelection,
  isEnglishSelection,
  isLikelySameLanguageSelection,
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

  it("identifies English selections as same-language under en locale", () => {
    expect(isEnglishSelection("Distributed consensus in edge databases")).toBe(true);
    expect(isLikelySameLanguageSelection("Distributed consensus in edge databases", "en-US")).toBe(
      true,
    );
    expect(isLikelySameLanguageSelection("这是一段中文选区", "en-US")).toBe(false);
    expect(isLikelySameLanguageSelection("Bonjour le monde", "en-US")).toBe(true);
    expect(isLikelySameLanguageSelection("これは日本語です", "en-US")).toBe(false);
  });

  it("never duplicates plain-text Chinese explanation into both translation and explanation", () => {
    const plain = "这段话的核心意思是：衡量便携不能只看重量，还要看离电续航。";
    const parsed = parseReadingAidResult(plain, "explanation", "每天需要通勤的上班族");
    expect(parsed.translation).toBeUndefined();
    expect(parsed.explanation).toBe(plain);
  });

  it("drops verbatim source echoes from translation when an explanation is present", () => {
    const source = "Lease-based reads";
    const parsed = parseReadingAidResult(
      JSON.stringify({
        kind: "translation",
        translation: source,
        explanation: "Reads served by the leader while its time-bounded lease remains valid.",
      }),
      "translation",
      source,
    );
    expect(parsed.translation).toBeUndefined();
    expect(parsed.explanation).toContain("time-bounded lease");
  });
});
