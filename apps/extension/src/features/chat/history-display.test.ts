import { CanonicalMessageSchema, createId } from "@web-assist/contracts";
import { describe, expect, it } from "vitest";

import { projectHistoryForDisplay } from "./history-display";

const conversationId = createId("conversation");

function message(content: string, options: { summaryThrough?: string } = {}) {
  const id = createId("message");
  return CanonicalMessageSchema.parse({
    id,
    conversationId,
    role: options.summaryThrough ? "system" : "user",
    content,
    ...(options.summaryThrough
      ? {
          contextSummary: {
            throughMessageId: options.summaryThrough,
            originalMessageCount: 2,
            estimatedTokens: 20,
          },
        }
      : {}),
    createdAt: 1,
    updatedAt: 1,
  });
}

describe("projectHistoryForDisplay", () => {
  it("shows the latest summary boundary and subsequent messages in context mode", () => {
    const first = message("first");
    const second = message("second");
    const summary = message("summary", { summaryThrough: second.id });
    const latest = message("latest");

    expect(projectHistoryForDisplay([first, second, summary, latest], "context")).toEqual([
      summary,
      latest,
    ]);
    expect(projectHistoryForDisplay([first, second, summary, latest], "full")).toEqual([
      first,
      second,
      summary,
      latest,
    ]);
  });

  it("keeps the complete transcript before the first compaction", () => {
    const messages = [message("first"), message("second")];
    expect(projectHistoryForDisplay(messages, "context")).toEqual(messages);
  });
});
