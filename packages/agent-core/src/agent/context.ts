import type { CanonicalMessage } from "@web-assist/contracts";

export interface ContextProjectionOptions {
  maxMessages?: number;
}

export function projectModelContext(
  messages: readonly CanonicalMessage[],
  options: ContextProjectionOptions = {},
): CanonicalMessage[] {
  const complete = messages.filter((message) => message.status === "complete");
  const maxMessages = options.maxMessages ?? 80;
  if (complete.length <= maxMessages) return [...complete];

  const system = complete.filter((message) => message.role === "system");
  const recent = complete.slice(-(maxMessages - system.length));
  return [...system, ...recent.filter((message) => message.role !== "system")];
}
