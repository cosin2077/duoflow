export function isPlaceholderTranslation(value: string): boolean {
  return /^[（(]?原文(?:为|是)?中文[，,\s]*(?:略|省略)[）)]?[。.]?$/u.test(value.trim());
}
export function translationPreview(
  text: string,
): { kind: "translation"; translation?: string; explanation?: string; sources: [] } | undefined {
  const raw = text.trim();
  if (!raw || raw.startsWith("{") || raw.startsWith("[") || raw.startsWith("```")) return undefined;
  const translated = raw
    .match(
      /(?:^|\n)\s*(?:译文|translation)\s*[:：]\s*([\s\S]*?)(?=\n\s*(?:释义|解释|explanation|meaning|来源|sources?)\s*[:：]|$)/iu,
    )?.[1]
    ?.trim();
  const explanation = raw
    .match(
      /(?:^|\n)\s*(?:释义|解释|explanation|meaning)\s*[:：]\s*([\s\S]*?)(?=\n\s*(?:来源|sources?)\s*[:：]|$)/iu,
    )?.[1]
    ?.trim();
  const translation = translated ?? (explanation ? undefined : raw);
  return {
    kind: "translation",
    ...(translation && !isPlaceholderTranslation(translation) ? { translation } : {}),
    ...(explanation ? { explanation } : {}),
    sources: [],
  };
}
