/**
 * 选区阅读辅助的语言判断。
 *
 * 翻译提示词规定「外语输出译文，中文只输出释义」，所以中文选区得到的本来就是释义。
 * 界面必须按同一规则标注功能，否则按钮写着「翻译」却给出释义，用户会以为是摘要。
 */
const HAN = /[㐀-䶿一-鿿豈-﫿]/gu;
const LATIN = /[A-Za-z]/gu;
/** 日语和韩语也用汉字，但对中文用户仍是外语，不能按「已是中文」处理。 */
const NON_CHINESE_SCRIPT = /[぀-ヿ가-힯]/u;

export function isChineseSelection(text: string): boolean {
  const visible = text.replace(/\s+/gu, "");
  if (!visible || NON_CHINESE_SCRIPT.test(visible)) return false;
  const han = visible.match(HAN)?.length ?? 0;
  if (han === 0) return false;
  // 中英混排以汉字为主才算中文选区：汉字数不少于拉丁字母数。
  const latin = visible.match(LATIN)?.length ?? 0;
  return han >= latin;
}

export function translationActionLabel(text: string): "翻译" | "解释" {
  return isChineseSelection(text) ? "解释" : "翻译";
}

/** 中文选区不产生译文，标题改为「释义（已是中文）」；与 TRANSLATION_SYSTEM_PROMPT 一致。 */
export function explanationHeading(text: string, fallback = "释义"): string {
  return isChineseSelection(text) ? "释义（已是中文）" : fallback;
}
