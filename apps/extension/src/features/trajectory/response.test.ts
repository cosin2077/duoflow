import vm from "node:vm";
import { describe, expect, it } from "vitest";
import { tryReadUpstreamFile } from "../../../../../scripts/upstream-snapshot.mjs";
import { createResponseAccumulator } from "./response";

const source = (
  await tryReadUpstreamFile(
    "userscript/tampermonkey.web-assist.js",
    process.cwd(),
    "8dcf9eecec288abcf55e9ce8f3055e094d0535aa",
  )
)?.toString("utf8");
let original = "";
if (source) {
  const start = source.indexOf("  function createTrajectoryResponseAccumulator(");
  const end = source.indexOf("\n  }", start) + 4;
  if (start < 0 || end < 4) throw Error("Pinned accumulator missing");
  original = source.slice(start, end);
}
const oracle = (
  source ? vm.runInNewContext(`${original};createTrajectoryResponseAccumulator`) : undefined
) as () => {
  add(value: unknown): void;
  snapshot(): unknown;
};
describe.skipIf(!source)("fixed upstream response aggregation", () => {
  it.each(
    [
      [
        {
          id: "id",
          model: "model",
          created: 1,
          system_fingerprint: "fp",
          choices: [
            {
              index: 0,
              delta: {
                role: "assistant",
                content: "Hello ",
                reasoning_content: "Think",
                tool_calls: [
                  { index: 2, id: "tool", function: { name: "do_", arguments: '{"x":' } },
                ],
              },
            },
          ],
        },
        {
          choices: [
            {
              index: 0,
              delta: {
                content: "😀",
                tool_calls: [{ index: 2, function: { name: "thing", arguments: "1}" } }],
              },
              finish_reason: "tool_calls",
            },
          ],
          usage: { prompt_tokens: 3, completion_tokens: 4 },
        },
      ],
      [
        {
          choices: [
            {
              delta: {
                refusal: "not ",
                reasoning_details: [{ text: "r" }],
                function_call: { name: "a", arguments: "{" },
              },
            },
          ],
        },
        {
          choices: [
            {
              delta: {
                refusal: "allowed",
                thinking: "t",
                function_call: { name: "b", arguments: "}" },
              },
              finish_reason: "content_filter",
            },
          ],
        },
      ],
      [{ choices: Array.from({ length: 35 }, (_, index) => ({ index, delta: { content: "x" } })) }],
      [
        {
          choices: [
            {
              delta: {
                tool_calls: [
                  { index: -1, function: { name: "bad" } },
                  { index: 256, function: { name: "bad" } },
                ],
              },
            },
          ],
        },
      ],
    ].map((chunks) => ({ chunks })),
  )("matches actual fixed accumulator for input %#", ({ chunks }) => {
    const expected = oracle(),
      actual = createResponseAccumulator("openai-compatible");
    for (const chunk of chunks) {
      expected.add(chunk);
      actual.add(chunk);
    }
    expect(actual.snapshot()).toEqual(JSON.parse(JSON.stringify(expected.snapshot())));
  });
  it("keeps Anthropic/Gemini aggregate content and partial tools without persisting frames", () => {
    const anthropic = createResponseAccumulator("anthropic");
    for (const chunk of [
      { type: "message_start", message: { id: "a", usage: { input_tokens: 3 } } },
      { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
      { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "hello" } },
      { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 2 } },
    ])
      anthropic.add(chunk);
    expect(anthropic.snapshot()).toMatchObject({
      content: [{ type: "text", text: "hello" }],
      usage: { input_tokens: 3, output_tokens: 2 },
      stop_reason: "end_turn",
    });
    const gemini = createResponseAccumulator("gemini");
    gemini.add({ candidates: [{ content: { parts: [{ text: "a" }] } }] });
    gemini.add({
      candidates: [{ content: { parts: [{ text: "b" }] }, finishReason: "STOP" }],
      usageMetadata: { totalTokenCount: 4 },
    });
    expect(gemini.snapshot()).toMatchObject({
      candidates: [{ content: { parts: [{ text: "ab" }] }, finishReason: "STOP" }],
      usageMetadata: { totalTokenCount: 4 },
    });
  });
});
