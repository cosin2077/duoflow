// @vitest-environment node
import { describe, expect, it } from "vitest";
import { encodeRequestBody, expandRequestBody, type InputDefinition } from "./input-codec";

describe("recording v3 input references", () => {
  it("deduplicates immutable definitions but preserves request order, repetitions and all fields", async () => {
    const definitions = new Map<string, InputDefinition>();
    const message = { role: "user", content: "task" },
      tools = [{ type: "function", function: { name: "read" } }];
    const first = {
      model: "one",
      messages: [message, message],
      tools,
      stream: true,
      future: { unknown: [1, null] },
    };
    const encoded = await encodeRequestBody(first, definitions);
    const next = await encodeRequestBody(
      { ...first, messages: [message, { role: "assistant", content: "answer" }, message] },
      definitions,
    );
    expect(definitions.size).toBe(3);
    expect(encoded.messageIds?.[0]).toBe(encoded.messageIds?.[1]);
    expect(await expandRequestBody(encoded, (id) => definitions.get(id))).toEqual(first);
    expect(await expandRequestBody(next, (id) => definitions.get(id))).toEqual({
      ...first,
      messages: [message, { role: "assistant", content: "answer" }, message],
    });
  });
  it.each([
    {},
    { messages: [], tools: [] },
    { messages: null, tools: null },
    { contents: [{ role: "user", parts: [{ text: "你好" }] }], tools: [] },
  ])("preserves absent, empty, null and Gemini fields: %j", async (body) => {
    const definitions = new Map<string, InputDefinition>(),
      encoded = await encodeRequestBody(body, definitions);
    expect(await expandRequestBody(encoded, (id) => definitions.get(id))).toEqual(body);
  });
  it("rejects missing, corrupt and malformed references rather than producing an empty request", async () => {
    const definitions = new Map<string, InputDefinition>(),
      encoded = await encodeRequestBody(
        { messages: [{ role: "user", content: "task" }] },
        definitions,
      );
    await expect(expandRequestBody(encoded, () => undefined)).rejects.toThrow(
      "recording_input_missing",
    );
    await expect(
      expandRequestBody(encoded, (id) => ({
        ...(definitions.get(id) as InputDefinition),
        data: { changed: true },
      })),
    ).rejects.toThrow("recording_input_corrupt");
    await expect(
      expandRequestBody({ ...encoded, bodyKeys: ["wrong"] }, (id) => definitions.get(id)),
    ).rejects.toThrow("recording_input_invalid");
  });
});
