import type { ToolCall } from "@duoflow/contracts";

export type ApprovalScope = "once" | "conversation";
export interface ApprovalSelection {
  callId: ToolCall["id"];
  conversationViewId?: string;
  feedback?: string;
}
export interface ApprovalViewReport {
  viewId: string;
  revision: number;
  conversationId?: string;
}
const MANAGERS = new Set([
  "manage_tools",
  "manage_skills",
  "manage_system_prompt",
  "manage_scripts",
  "manage_memory",
]);
export function isConversationManager(name: string): boolean {
  return MANAGERS.has(name);
}
