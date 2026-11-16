import { describe, expect, it } from "vitest";
import { nextRequestContext } from "./next-request-context";

describe("nextRequestContext", () => {
  it("keeps system, tools, prior input, answer and reasoning in the next request prefix", () => {
    const body = {
      model: "fixture",
      messages: [
        { role: "system", content: "rules" },
        { role: "user", content: "question" },
      ],
      tools: [{ type: "function", function: { name: "search" } }],
    };
    const answer = { role: "assistant", content: "answer", reasoning_content: "thinking" };
    expect(
      nextRequestContext(body, {
        response: { choices: [{ message: answer }], capture: { complete: true } },
      }),
    ).toEqual({ ...body, messages: [...body.messages, answer] });
    expect(body.messages).toHaveLength(2);
  });

  it("rejects a truncated completion", () => {
    expect(
      nextRequestContext(
        { messages: [] },
        {
          response: { choices: [{ message: { role: "assistant" } }], capture: { complete: false } },
        },
      ),
    ).toBeUndefined();
  });
});
