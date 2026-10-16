import { describe, expect, it } from "vitest";
import { OpenAiCompatibleProvider } from "./openai-compatible";

const profile = {
  id: "p",
  name: "p",
  kind: "openai-compatible",
  baseUrl: "https://gateway.test/v1",
  model: "m",
  apiKey: "secret-key-value",
};

function sse(...chunks: unknown[]): string {
  return `${chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join("")}data: [DONE]\n\n`;
}

async function collect(body: string) {
  const provider = new OpenAiCompatibleProvider(profile, async () => new Response(body));
  const events = [];
  for await (const event of provider.stream(
    { sessionId: "s", messages: [], tools: [] } as never,
    new AbortController().signal,
  ))
    events.push(event);
  return events;
}

describe("OpenAI-compatible gateway tolerance", () => {
  it("accepts reasoning chunks, missing delta, null choices and index-less tool deltas", async () => {
    const events = await collect(
      sse(
        { choices: [{ delta: { role: "assistant", reasoning_content: "think" }, index: 0 }] },
        { choices: null, usage: { prompt_tokens: 1, completion_tokens: 1 } },
        {
          choices: [
            {
              delta: {
                tool_calls: [
                  {
                    id: "call_1",
                    function: { name: "web_extract", arguments: '{"url":"https://a.b"}' },
                  },
                ],
              },
            },
          ],
        },
        { choices: [{ finish_reason: "tool_calls", index: 0 }] },
      ),
    );
    expect(events.find((event) => event.type === "tool-call")).toMatchObject({
      name: "web_extract",
    });
    expect(events.at(-1)).toMatchObject({ type: "finish", reason: "tool_calls" });
  });

  it("reports which field made a chunk invalid without leaking the key", async () => {
    await expect(
      collect(sse({ choices: [{ delta: { tool_calls: "secret-key-value" } }] })),
    ).rejects.toThrow(/stream is invalid \(choices\.0\.delta\.tool_calls/u);
    await expect(
      collect(sse({ choices: [{ delta: { tool_calls: "secret-key-value" } }] })),
    ).rejects.not.toThrow(/secret-key-value/u);
  });
});
