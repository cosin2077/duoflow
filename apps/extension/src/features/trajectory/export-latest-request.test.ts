import { describe, expect, it } from "vitest";
import { buildExportedLlmRequestPayload } from "./export-latest-request";

describe("buildExportedLlmRequestPayload", () => {
  it("deduplicates recorded request body and omits nextRequestContext while preserving response diagnostics", () => {
    const payload = buildExportedLlmRequestPayload({
      conversationId: "conv-1",
      runId: "run-1",
      requestId: "rebuilt_123",
      timestamp: "2026-11-23T00:00:00.000Z",
      model: "gpt-5",
      providerKind: "openai-compatible",
      body: {
        model: "gpt-5",
        messages: [{ role: "user", content: "hello" }],
        tools: [{ type: "function", function: { name: "web_search" } }],
        max_completion_tokens: 131_072,
      },
      recorded: {
        timestamp: "2026-11-22T23:59:59.000Z",
        traceId: "trace-1",
        requestId: "req-1",
        attempt: 1,
        model: "gpt-5",
        providerKind: "openai-compatible",
        body: {
          model: "gpt-5",
          messages: [
            { role: "system", content: "sys" },
            { role: "user", content: "hello" },
          ],
          tools: [
            { type: "function", function: { name: "web_search" } },
            { type: "function", function: { name: "fetch_url" } },
          ],
        },
        response: {
          text: "world",
          finishReason: "stop",
          usage: { inputTokens: 100, outputTokens: 20 },
        },
      },
    });

    expect(payload.schemaVersion).toBe(3);
    expect(payload.body).toEqual({
      model: "gpt-5",
      messages: [{ role: "user", content: "hello" }],
      tools: [{ type: "function", function: { name: "web_search" } }],
      max_completion_tokens: 131_072,
    });
    expect(payload.lastRecordedExchange).toEqual({
      timestamp: "2026-11-22T23:59:59.000Z",
      traceId: "trace-1",
      requestId: "req-1",
      attempt: 1,
      model: "gpt-5",
      providerKind: "openai-compatible",
      bodySummary: {
        messageCount: 2,
        toolCount: 2,
        omittedReason: "deduplicated-with-top-level-body",
      },
      response: {
        text: "world",
        finishReason: "stop",
        usage: { inputTokens: 100, outputTokens: 20 },
      },
    });
    expect("body" in (payload.lastRecordedExchange ?? {})).toBe(false);
    expect("nextRequestContext" in (payload.lastRecordedExchange ?? {})).toBe(false);
  });

  it("counts instructions and input items for openai-responses recorded bodies", () => {
    const payload = buildExportedLlmRequestPayload({
      conversationId: "conv-2",
      requestId: "rebuilt_456",
      timestamp: "2026-12-03T00:00:00.000Z",
      model: "gpt-5",
      providerKind: "openai-responses",
      body: {
        model: "gpt-5",
        instructions: "system prompt",
        input: [{ type: "message", role: "user", content: [{ type: "input_text", text: "hi" }] }],
        tools: [{ type: "function", name: "web_search", strict: false }],
      },
      recorded: {
        providerKind: "openai-responses",
        body: {
          model: "gpt-5",
          instructions: "system prompt",
          input: [
            { type: "message", role: "user", content: [{ type: "input_text", text: "hi" }] },
            { type: "function_call", call_id: "call_1", name: "web_search", arguments: "{}" },
          ],
          tools: [{ type: "function", name: "web_search", strict: false }],
        },
      },
    });

    expect(payload.lastRecordedExchange?.bodySummary).toEqual({
      messageCount: 3,
      toolCount: 1,
      omittedReason: "deduplicated-with-top-level-body",
    });
  });

  it("clearly marks rebuilt-on-demand preview without recorded exchange when trajectory recording was not captured", () => {
    const payload = buildExportedLlmRequestPayload({
      conversationId: "conv-3",
      requestId: "rebuilt_789",
      timestamp: "2026-12-27T00:00:00.000Z",
      model: "gpt-5",
      providerKind: "openai-compatible",
      body: {
        model: "gpt-5",
        messages: [{ role: "user", content: "preview only" }],
      },
    });

    expect(payload.schemaVersion).toBe(3);
    expect(payload.source).toBe("rebuilt-on-demand");
    expect(payload.lastRecordedExchange).toBeUndefined();
    expect("lastRecordedExchange" in payload).toBe(false);
  });
});
