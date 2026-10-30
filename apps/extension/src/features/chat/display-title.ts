/** Display-only cleanup; stored conversation titles remain unchanged. */
export function displayConversationTitle(title: string): string {
  return title.replace(/^[\s#*>_`~+-]+/, "").trim() || "新会话";
}
