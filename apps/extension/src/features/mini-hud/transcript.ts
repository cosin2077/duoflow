import type { CanonicalMessage, MessageId } from "@web-assist/contracts";

export interface MiniEntry {
  id: MessageId;
  role: "user" | "assistant";
  content: string;
}

/** Mini HUD 只投影对话正文；推理、工具调用与 notice 不显示，后台任务回填保留。 */
export function miniEntries(messages: readonly CanonicalMessage[]): MiniEntry[] {
  const entries: MiniEntry[] = [];
  for (const message of messages) {
    if (message.role !== "user" && message.role !== "assistant") continue;
    if (message.kind === "notice") continue;
    const content = message.content.trim();
    if (!content) continue;
    entries.push({ id: message.id, role: message.role, content });
  }
  return entries;
}
