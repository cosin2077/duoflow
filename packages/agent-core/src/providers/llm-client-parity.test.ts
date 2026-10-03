import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";
import { CanonicalMessageSchema, createId, ProviderProfileSchema } from "@web-assist/contracts";
import { describe, expect, it } from "vitest";

import { runAgent } from "../agent/run-agent";
import { OpenAiCompatibleProvider } from "./openai-compatible";
import type { ModelEvent, ModelMessage, ModelProvider } from "./types";

const upstreamPath = resolve(
  import.meta.dirname,
  "../../../../../web-assist-server/userscript/tampermonkey.web-assist.js",
);
const upstreamSource = await readFile(upstreamPath, "utf8");

function extractFunction(source: string, name: string): string {
  const match = new RegExp(`^  function ${name}\\b`, "mu").exec(source);
  if (match?.index === undefined) throw new Error(`上游函数 ${name} 不存在`);
  const start = match.index;
  const bodyStart = source.indexOf("{", start);
  if (bodyStart < 0) throw new Error(`上游函数 ${name} 缺少函数体`);
  let depth = 0;
  let quote = "";
  let escaped = false;
  for (let index = bodyStart; index < source.length; index += 1) {
    const character = source[index];
    if (quote) {
      if (escaped) escaped = false;
      else if (character === "\\") escaped = true;
      else if (character === quote) quote = "";
      continue;
    }
    if (character === "'" || character === '"' || character === "`") {
      quote = character;
      continue;
    }
    if (character === "{") depth += 1;
    else if (character === "}" && --depth === 0) return source.slice(start, index + 1);
  }
  throw new Error(`上游函数 ${name} 括号未闭合`);
}

function loadUpstreamFunction(name: string): (...args: unknown[]) => unknown {
  return runInNewContext(`(${extractFunction(upstreamSource, name)})`) as (
    ...args: unknown[]
  ) => unknown;
}

const upstreamNormalizeUsage = loadUpstreamFunction("normalizeCompletionUsage") as (
  usage: unknown,
) => {
  inputTotal: number | null;
  inputUncached: number | null;
  cacheRead: number | null;
  cacheWrite: null;
  outputTotal: number | null;
  reasoning: number | null;
  source: "provider";
} | null;
const upstreamCompletionStopReason = loadUpstreamFunction("completionStopReason") as (
  reason: unknown,
  hasToolCalls: boolean,
) => string;
const upstreamMapMessagesForApi = loadUpstreamFunction("mapMessagesForApi") as (
  messages: Array<Record<string, unknown>>,
) => Array<Record<string, unknown>>;
const upstreamExtractThinkingDelta = loadUpstreamFunction("extractThinkingDelta") as (
  delta: Record<string, unknown>,
) => string;

const profile = ProviderProfileSchema.parse({
  id: "provider-parity",
  name: "Parity fixture",
  kind: "openai-compatible",
  baseUrl: "https://provider.example/v1",
  model: "test-model",
  apiKey: "test-key",
});

function sseResponse(chunks: unknown[]): Response {
  const body = `${chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join("")}data: [DONE]\n\n`;
  return new Response(body, { headers: { "content-type": "text/event-stream" } });
}

async function collectProviderEvents(chunks: unknown[]): Promise<ModelEvent[]> {
  const provider = new OpenAiCompatibleProvider(profile, async () => sseResponse(chunks));
  const events: ModelEvent[] = [];
  for await (const event of provider.stream(
    { messages: [], tools: [] },
    new AbortController().signal,
  )) {
    events.push(event);
  }
  return events;
}

async function captureProviderRequestMessages(messages: ModelMessage[]) {
  let requestMessages: unknown;
  const provider = new OpenAiCompatibleProvider(profile, async (_input, init) => {
    const body = JSON.parse(String(init?.body)) as { messages: unknown };
    requestMessages = body.messages;
    return sseResponse([{ choices: [{ delta: { content: "ok" }, finish_reason: "stop" }] }]);
  });
  for await (const _event of provider.stream(
    { messages, tools: [] },
    new AbortController().signal,
  )) {
    // Drain the stream after observing the serialized request.
  }
  return requestMessages;
}

function userMessage() {
  const now = Date.now();
  return CanonicalMessageSchema.parse({
    id: createId("message"),
    conversationId: createId("conversation"),
    role: "user",
    content: "Continue",
    createdAt: now,
    updatedAt: now,
  });
}

async function runProvider(provider: ModelProvider) {
  const result = await runAgent({
    runId: createId("run"),
    messages: [userMessage()],
    tools: [],
    provider,
    dispatcher: {
      async dispatch() {
        return { ok: true };
      },
    },
    async checkpoint() {},
  });
  return result.messages.findLast((message) => message.role === "assistant")?.usage;
}

describe("OpenAI-compatible LLM client behavior against current userscript", () => {
  it.each([
    ["assistant reasoning", [{ role: "assistant", content: "answer", reasoning: "thought" }]],
    ["empty assistant reasoning", [{ role: "assistant", content: "answer", reasoning: "" }]],
    [
      "mixed transcript roles",
      [
        { role: "system", content: "policy" },
        { role: "user", content: "question" },
        { role: "assistant", content: "answer", reasoning: "thinking" },
      ],
    ],
  ] as Array<[string, ModelMessage[]]>)(
    "serializes %s reasoning like the current userscript without mutating the input",
    async (_name, messages) => {
      const original = structuredClone(messages);
      const expected = upstreamMapMessagesForApi(messages as Array<Record<string, unknown>>);
      const actual = await captureProviderRequestMessages(messages);

      expect(actual).toEqual(JSON.parse(JSON.stringify(expected)));
      expect(messages).toEqual(original);
    },
  );

  it.each([
    ["reasoning_content", { reasoning_content: "standard" }],
    ["reasoning", { reasoning: "legacy" }],
    ["thinking", { thinking: "alternate" }],
    [
      "reasoning_details",
      { reasoning_details: [{ type: "reasoning.text", text: "part one" }, { text: "part two" }] },
    ],
    [
      "direct field over duplicate details",
      { reasoning: "direct", reasoning_details: [{ text: "duplicate" }] },
    ],
    [
      "encrypted details without readable text",
      { reasoning_details: [{ type: "reasoning.encrypted", data: "private" }] },
    ],
    [
      "malformed fields with readable detail text",
      {
        reasoning_content: { hidden: "ignored" },
        reasoning: 42,
        thinking: ["ignored"],
        reasoning_details: [null, 42, { text: 7 }, { text: "readable" }],
      },
    ],
    ["non-array reasoning details", { reasoning_details: "ignored" }],
  ] as Array<[string, Record<string, unknown>]>)(
    "extracts %s from provider deltas like the current userscript",
    async (_name, delta) => {
      const expected = upstreamExtractThinkingDelta(delta);
      const events = await collectProviderEvents([{ choices: [{ delta, finish_reason: "stop" }] }]);
      const actual = events
        .filter(
          (event): event is Extract<ModelEvent, { type: "reasoning" }> =>
            event.type === "reasoning",
        )
        .map(({ delta: text }) => text)
        .join("");

      expect(actual).toBe(expected);
    },
  );

  it.each([
    [
      "complete numeric usage",
      {
        prompt_tokens: 120,
        completion_tokens: 25,
        total_tokens: 145,
        prompt_tokens_details: { cached_tokens: 80 },
        completion_tokens_details: { reasoning_tokens: 7 },
      },
    ],
    [
      "numeric strings and fractional counts",
      {
        prompt_tokens: "8.9",
        completion_tokens: "4.2",
        total_tokens: "13.1",
        prompt_tokens_details: { cached_tokens: "2.9" },
        completion_tokens_details: { reasoning_tokens: "6.8" },
      },
    ],
    ["partial usage", { prompt_tokens: "7", completion_tokens: null }],
    ["non-object usage", "ignored"],
    [
      "negative and inconsistent usage",
      {
        prompt_tokens: -2,
        completion_tokens: -5,
        total_tokens: -7,
        prompt_tokens_details: { cached_tokens: 1 },
        completion_tokens_details: { reasoning_tokens: -1 },
      },
    ],
    ["empty object", {}],
    ["array object", []],
  ])("normalizes %s usage like the current userscript", async (_name, rawUsage) => {
    const expected = upstreamNormalizeUsage(rawUsage);
    const events = await collectProviderEvents([
      { choices: [], usage: rawUsage },
      { choices: [{ delta: { content: "answer" }, finish_reason: "stop" }] },
    ]);
    const modelUsage = await runProvider(
      new OpenAiCompatibleProvider(profile, async () =>
        sseResponse([
          { choices: [], usage: rawUsage },
          { choices: [{ delta: { content: "answer" }, finish_reason: "stop" }] },
        ]),
      ),
    );

    const usageEvent = events.find((event) => event.type === "usage");
    expect(usageEvent !== undefined).toBe(expected !== null);
    if (expected === null) expect(modelUsage).toBeUndefined();
    else expect(modelUsage).toEqual(expected);
  });

  it.each([
    ["stop", false],
    ["length", false],
    ["content_filter", false],
    ["tool_calls", false],
    ["function_call", false],
    ["vendor_stop", false],
    ["", false],
    [null, false],
    [null, true],
    ["length", true],
  ])(
    "normalizes finish reason %s (tools=%s) like the current userscript",
    async (reason, hasTools) => {
      const toolDelta = {
        tool_calls: [{ index: 0, id: "call-1", function: { name: "inspect", arguments: "{}" } }],
      };
      const events = await collectProviderEvents([
        {
          choices: [
            {
              delta: { ...(hasTools ? toolDelta : {}), content: "answer" },
              finish_reason: reason,
            },
          ],
        },
      ]);
      const finish = events.find((event) => event.type === "finish");

      expect(finish?.type).toBe("finish");
      if (finish?.type === "finish") {
        expect(finish.reason).toBe(
          upstreamCompletionStopReason(reason === "" ? null : reason, hasTools),
        );
      }
      if (reason === "length" && hasTools) {
        expect(events.some((event) => event.type === "tool-call")).toBe(false);
      }
    },
  );

  it("consumes only choices[0] like the userscript instead of merging completions", async () => {
    const events = await collectProviderEvents([
      {
        choices: [
          { delta: { content: "first" }, finish_reason: "stop" },
          { delta: { content: "second" }, finish_reason: "length" },
        ],
      },
    ]);

    expect(events.filter((event) => event.type === "text")).toEqual([
      { type: "text", delta: "first" },
    ]);
    expect(events.find((event) => event.type === "finish")).toEqual({
      type: "finish",
      reason: upstreamCompletionStopReason("stop", false),
    });
  });
});
