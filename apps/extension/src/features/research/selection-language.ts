/**
 * 选区阅读辅助的语言判断。
 *
 * 翻译提示词规定「外语输出译文，中文只输出释义」，所以中文选区得到的本来就是释义。
 * 界面必须按同一规则标注功能，否则按钮写着「翻译」却给出释义，用户会以为是摘要。
 */
const HAN = /[㐀-䶿一-鿿豈-﫿]/gu;
const LATIN_WORD = /[A-Za-z]{2,}/gu;
const LATIN = /[A-Za-z]/gu;
/** 日语和韩语也用汉字，但对中文用户仍是外语，不能按「已是中文」处理。 */
const NON_CHINESE_SCRIPT = /[぀-ヿ가-힯]/u;

export function isChineseSelection(text: string): boolean {
  const visible = text.replace(/\s+/gu, "");
  if (!visible || NON_CHINESE_SCRIPT.test(visible)) return false;
  const han = visible.match(HAN)?.length ?? 0;
  if (han === 0) return false;
  const latin = visible.match(LATIN)?.length ?? 0;
  if (han >= latin) return true;
  // 中英混排中文技术句（如“上下文工程（Context Engineering）强调…”）：
  // 英文单词按词而非字母数计权，汉字 ≥ 4 且汉字数不少于英文词数 × 2 即按中文释义处理。
  const latinWords = text.match(LATIN_WORD)?.length ?? 0;
  return han >= 4 && han >= latinWords * 2;
}

const NON_ENGLISH_LATIN_DIACRITIC = /[À-ÖØ-öø-ÿĀ-ž]/u;
const NON_LATIN_LETTER =
  /[\p{Script=Cyrillic}\p{Script=Arabic}\p{Script=Hebrew}\p{Script=Greek}\p{Script=Thai}\p{Script=Devanagari}]/u;

export function isEnglishSelection(text: string): boolean {
  const visible = text.replace(/\s+/gu, "");
  if (!visible) return false;
  if (HAN.test(visible)) {
    HAN.lastIndex = 0;
    return false;
  }
  HAN.lastIndex = 0;
  if (NON_CHINESE_SCRIPT.test(visible) || NON_LATIN_LETTER.test(visible)) return false;
  const latin = visible.match(LATIN)?.length ?? 0;
  if (latin === 0) return false;
  const diacritics =
    visible.match(new RegExp(NON_ENGLISH_LATIN_DIACRITIC.source, "gu"))?.length ?? 0;
  return diacritics === 0;
}

export function isLikelySameLanguageSelection(text: string, locale: string): boolean {
  const normalized = locale.toLowerCase();
  if (normalized.startsWith("zh")) return isChineseSelection(text);
  if (normalized.startsWith("en")) return isEnglishSelection(text);
  return false;
}

export function translationActionLabel(text: string): "翻译" | "解释" {
  return isChineseSelection(text) ? "解释" : "翻译";
}

/** 中文选区不产生译文，标题改为「释义（已是中文）」；与 TRANSLATION_SYSTEM_PROMPT 一致。 */
export function explanationHeading(text: string, fallback = "释义"): string {
  return isChineseSelection(text) ? "释义（已是中文）" : fallback;
}
