export function isPlaceholderTranslation(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return true;
  if (/^[（(]?原文(?:为|是)?中文[，,\s]*(?:略|省略)[）)]?[。.]?$/u.test(trimmed)) return true;
  if (
    /^(?:\(|\[)?(?:n\/a|none|omitted|same language|already in [a-z -]+)(?:\)|\])?\.?$/iu.test(
      trimmed,
    )
  ) {
    return true;
  }
  return false;
}

export function sameNormalizedReadingText(a: string | undefined, b: string | undefined): boolean {
  if (!a || !b) return false;
  const norm = (value: string) => value.replace(/\s+/gu, " ").trim().toLowerCase();
  return norm(a) === norm(b);
}

export function translationPreview(text: string):
  | {
      kind: "translation";
      translation?: string;
      explanation?: string;
      explicitTranslation?: boolean;
      sources: [];
    }
  | undefined {
  const raw = text.trim();
  if (!raw || raw.startsWith("{") || raw.startsWith("[") || raw.startsWith("```")) return undefined;
  const translated = raw
    .match(
      /(?:^|\n)\s*(?:译文|translation)\s*[:：]\s*([\s\S]*?)(?=\n\s*(?:释义|解释|explanation|meaning|definition|来源|sources?)\s*[:：]|$)/iu,
    )?.[1]
    ?.trim();
  const explanation = raw
    .match(
      /(?:^|\n)\s*(?:释义|解释|explanation|meaning|definition)\s*[:：]\s*([\s\S]*?)(?=\n\s*(?:来源|sources?)\s*[:：]|$)/iu,
    )?.[1]
    ?.trim();
  const translation = translated ?? (explanation ? undefined : raw);
  return {
    kind: "translation",
    ...(translation && !isPlaceholderTranslation(translation) ? { translation } : {}),
    ...(explanation ? { explanation } : {}),
    ...(translated !== undefined ? { explicitTranslation: true } : {}),
    sources: [],
  };
}
