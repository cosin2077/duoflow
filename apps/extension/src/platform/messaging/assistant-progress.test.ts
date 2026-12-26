import { CanonicalMessageSchema, createId } from "@duoflow/contracts";
import { expect, it } from "vitest";
import { decodeProgress, encodeProgress } from "./assistant-progress";

it("streams only appended content and rejects stale bases, including other conversations", () => {
  const a = CanonicalMessageSchema.parse({
    id: createId("message"),
    conversationId: createId("conversation"),
    role: "assistant",
    status: "streaming",
    content: "hello",
    createdAt: 1,
    updatedAt: 2,
  });
  const b = { ...a, content: "hello world" };
  const delta = encodeProgress(b, a);
  expect(delta.message.content).toBe(" world");
  expect(decodeProgress(delta, a)).toEqual(b);
  expect(decodeProgress(delta)).toBeUndefined();
  expect(decodeProgress(delta, { ...a, conversationId: createId("conversation") })).toBeUndefined();
  expect(decodeProgress(encodeProgress(a, b), b)).toEqual(a);
  expect(decodeProgress(encodeProgress({ ...a, status: "complete" }))).toBeUndefined();
});
