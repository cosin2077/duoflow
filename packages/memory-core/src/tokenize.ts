const EN_STOPWORDS = new Set([
  "a",
  "an",
  "and",
  "are",
  "as",
  "at",
  "be",
  "by",
  "for",
  "from",
  "has",
  "have",
  "he",
  "in",
  "is",
  "it",
  "its",
  "of",
  "on",
  "or",
  "that",
  "the",
  "to",
  "was",
  "were",
  "will",
  "with",
  "this",
  "these",
  "those",
  "i",
  "you",
  "we",
  "they",
  "me",
  "my",
  "your",
  "our",
  "what",
  "which",
  "who",
  "when",
  "where",
  "how",
  "do",
  "does",
  "did",
  "can",
  "could",
  "would",
  "should",
]);

const ZH_STOPWORDS = new Set([
  "的",
  "了",
  "吗",
  "呢",
  "吧",
  "啊",
  "呀",
  "哦",
  "嗯",
  "我",
  "你",
  "他",
  "她",
  "它",
  "我们",
  "你们",
  "他们",
  "是",
  "在",
  "有",
  "和",
  "与",
  "就",
  "都",
  "也",
  "还",
  "这",
  "那",
  "个",
  "一",
  "一下",
  "帮我",
  "请问",
  "什么",
  "怎么",
  "为什么",
]);

const CJK_RUN_REGEX = /[\u3400-\u9fff\u3040-\u30ff\uac00-\ud7af]+/gu;
const LATIN_TOKEN_REGEX = /[a-z0-9]+(?:[._:/-][a-z0-9]+)*/gu;

function stemLatinToken(token: string): string {
  if (token.length <= 3 || /\d/u.test(token)) return token;
  if (token.endsWith("ies") && token.length > 4) return `${token.slice(0, -3)}y`;
  if (token.endsWith("ing") && token.length > 5) return token.slice(0, -3);
  if (token.endsWith("ed") && token.length > 4) return token.slice(0, -2);
  if (token.endsWith("es") && token.length > 4) return token.slice(0, -2);
  if (token.endsWith("s") && !token.endsWith("ss") && token.length > 3) return token.slice(0, -1);
  return token;
}

/**
 * Mixed CJK + Latin tokenizer for lexical BM25 and similarity scoring.
 * Emits normalized Latin stems (preserving numbers/versions) and CJK bigrams
 * (with unigram fallback for 1-char runs).
 */
export function tokenizeText(text: string): string[] {
  const lower = text.toLowerCase();
  const tokens: string[] = [];

  for (const match of lower.matchAll(LATIN_TOKEN_REGEX)) {
    const raw = match[0];
    if (!raw) continue;
    if (EN_STOPWORDS.has(raw)) continue;
    const stemmed = stemLatinToken(raw);
    if (stemmed.length >= 2 || /\d/u.test(stemmed)) {
      tokens.push(stemmed);
    }
  }

  for (const match of lower.matchAll(CJK_RUN_REGEX)) {
    const run = match[0];
    if (!run) continue;
    const chars = Array.from(run);
    if (chars.length === 1) {
      const ch = chars[0];
      if (ch && !ZH_STOPWORDS.has(ch)) tokens.push(ch);
      continue;
    }
    let emitted = 0;
    for (let index = 0; index < chars.length - 1; index += 1) {
      const bigram = `${chars[index]}${chars[index + 1]}`;
      if (ZH_STOPWORDS.has(bigram)) continue;
      tokens.push(bigram);
      emitted += 1;
    }
    if (emitted === 0) {
      for (const ch of chars) {
        if (!ZH_STOPWORDS.has(ch)) tokens.push(ch);
      }
    }
  }

  return tokens;
}

export function normalizeForDedup(text: string): string {
  return text
    .replace(/^\[Session date:[^\]]+\]\s*/i, "")
    .replace(/^\[(?:自动失败经验|自动成功经验|旧记忆总结|画像)\]\s*/u, "")
    .replace(/^(user|assistant|system|tool):\s*/i, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function tokenSetForSimilarity(text: string): Set<string> {
  const tokens = tokenizeText(normalizeForDedup(text));
  return new Set(tokens);
}

export function jaccardSimilarity(left: ReadonlySet<string>, right: ReadonlySet<string>): number {
  if (left.size === 0 || right.size === 0) return 0;
  let intersection = 0;
  for (const token of left) {
    if (right.has(token)) intersection += 1;
  }
  const union = left.size + right.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

/**
 * Lightweight, deterministic token count estimator (works identically in browser & Node).
 */
export function estimateTokens(text: string): number {
  if (!text) return 0;
  let cjkCount = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code >= 0x3000 && code <= 0x9fff) cjkCount += 1;
  }
  const nonCjk = text.length - cjkCount;
  return Math.max(1, Math.ceil(cjkCount * 0.75 + nonCjk / 3.8));
}
