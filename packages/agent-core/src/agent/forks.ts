import type { CanonicalMessage, MessageId } from "@web-assist/contracts";

export function forkTranscript(
  messages: readonly CanonicalMessage[],
  throughMessageId: MessageId,
): CanonicalMessage[] {
  const index = messages.findIndex((message) => message.id === throughMessageId);
  if (index < 0) throw new Error("Fork point is not in the transcript");
  return messages.slice(0, index + 1);
}
