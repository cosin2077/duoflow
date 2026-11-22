import type { TranslateFn } from "@web-assist/i18n";

/** Display-only cleanup; stored conversation titles remain unchanged. */
export function displayConversationTitle(title: string, t?: TranslateFn): string {
  return (
    title
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/^[\s#*>_`~+-]+/, "")
      .replace(/[*_`~]+/g, "")
      .replace(/\s*\|\s*/g, " ")
      .replace(/\s+/g, " ")
      .trim() || (t ? t("chat.newSession") : "新会话")
  );
}
