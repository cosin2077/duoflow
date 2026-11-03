/** Display-only cleanup; stored conversation titles remain unchanged. */
export function displayConversationTitle(title: string): string {
  return (
    title
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/^[\s#*>_`~+-]+/, "")
      .replace(/[*_`~]+/g, "")
      .replace(/\s*\|\s*/g, " ")
      .replace(/\s+/g, " ")
      .trim() || "新会话"
  );
}
