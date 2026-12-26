import { type CanonicalMessage, CanonicalMessageSchema } from "@duoflow/contracts";

export const ASSISTANT_PROGRESS_PORT = "duoflow.assistant-progress";

// Each port owns an ordered stream. A non-append edit (including sanitization) resets
// the base, as does a new message or a panel reconnecting after a worker restart.
export function encodeProgress(message: CanonicalMessage, previous?: CanonicalMessage) {
  const offset =
    previous?.id === message.id &&
    previous.conversationId === message.conversationId &&
    message.content.startsWith(previous.content)
      ? previous.content.length
      : 0;
  return {
    offset,
    message: offset ? { ...message, content: message.content.slice(offset) } : message,
  };
}

export function decodeProgress(
  frame: { message: unknown; offset: number },
  previous?: CanonicalMessage,
) {
  const parsed = CanonicalMessageSchema.safeParse(frame.message);
  if (!parsed.success || parsed.data.role !== "assistant" || parsed.data.status !== "streaming")
    return;
  if (frame.offset === 0) return parsed.data;
  if (
    !previous ||
    previous.id !== parsed.data.id ||
    previous.conversationId !== parsed.data.conversationId ||
    previous.content.length !== frame.offset
  )
    return;
  return { ...parsed.data, content: previous.content + parsed.data.content };
}
