import { createId } from "@web-assist/contracts";
import { describe, expect, it } from "vitest";
import { conversationFileCount } from "./conversation-file-count";

const conversationId = createId("conversation");
const message = (input: Record<string, unknown>) => ({
  id: createId("message"),
  conversationId,
  role: "tool" as const,
  content: "",
  status: "complete" as const,
  toolCallIds: [],
  artifactIds: [],
  modelArtifactIds: [],
  artifactDescriptions: {},
  createdAt: 1,
  updatedAt: 1,
  ...input,
});

describe("conversationFileCount", () => {
  it("deduplicates FileSystem refs and paths across tool calls and results", () => {
    expect(
      conversationFileCount([
        message({
          role: "assistant",
          toolCalls: [
            { id: "call-1", name: "file_system", arguments: { action: "read", fileRef: "file:a" } },
            {
              id: "call-2",
              name: "file_system",
              arguments: { action: "read", path: "notes/a.md" },
            },
            { id: "call-3", name: "file_system", arguments: { action: "read", fileRef: "file:b" } },
          ],
        }),
        message({
          toolResult: {
            toolCallId: "call-1",
            name: "file_system",
            result: JSON.stringify({ file: { fileRef: "file:a", path: "notes/a.md" } }),
            outputTrust: "runtime",
          },
        }),
      ]),
    ).toBe(2);
  });
});
