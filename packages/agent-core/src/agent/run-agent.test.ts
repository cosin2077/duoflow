import { CanonicalMessageSchema, createId, ToolDefinitionSchema } from "@web-assist/contracts";
import { describe, expect, it, vi } from "vitest";
import type { ModelEvent, ModelProvider, ModelRequest } from "../providers/types";
import { type AgentCheckpoint, type AgentToolDispatcher, runAgent } from "./run-agent";
import { SteeringQueue } from "./steering";

function userMessage(content = "Inspect this page") {
  return CanonicalMessageSchema.parse({
    id: createId("message"),
    conversationId: createId("conversation"),
    role: "user",
    content,
    createdAt: 1,
    updatedAt: 1,
  });
}

const snapshotTool = ToolDefinitionSchema.parse({
  name: "page_snapshot",
  description: "Read the current page",
  parameters: { type: "object", properties: {} },
  capability: {
    scope: "page",
    effect: "read",
    risk: "low",
    executor: "content",
    replay: "safe",
    permissions: [],
  },
});

class FixtureProvider implements ModelProvider {
  readonly profile = {
    id: "fixture",
    name: "Fixture",
    kind: "openai-compatible" as const,
    baseUrl: "https://fixture.example/v1",
    model: "fixture-model",
    translationModel: "",
    visionModel: "",
    contextWindow: 1_000_000,
    maxTurns: 20,
  };
  readonly requests: ModelRequest[] = [];

  constructor(private readonly rounds: Array<ModelEvent[] | Error>) {}

  async *stream(request: ModelRequest): AsyncIterable<ModelEvent> {
    this.requests.push(request);
    const round = this.rounds.shift();
    if (round instanceof Error) throw round;
    for (const event of round ?? []) yield event;
  }
}

describe("runAgent", () => {
  it("checkpoints a planned tool call before dispatching it", async () => {
    const provider = new FixtureProvider([
      [
        {
          type: "tool-call",
          id: "provider-call-1",
          name: "page_snapshot",
          arguments: {},
        },
        { type: "finish", reason: "tool_calls" },
      ],
      [
        { type: "text", delta: "The page is ready." },
        { type: "finish", reason: "stop" },
      ],
    ]);
    const order: string[] = [];
    const checkpoints: AgentCheckpoint[] = [];
    const dispatcher: AgentToolDispatcher = {
      async dispatch() {
        order.push("dispatch");
        return { ok: true, observation: "Title: Fixture" };
      },
    };

    const result = await runAgent({
      runId: createId("run"),
      messages: [userMessage()],
      tools: [snapshotTool],
      provider,
      dispatcher,
      async checkpoint(checkpoint) {
        checkpoints.push(checkpoint);
        if (checkpoint.type === "tool-planned") order.push("checkpoint");
      },
    });

    expect(order).toEqual(["checkpoint", "dispatch"]);
    expect(checkpoints.map(({ type }) => type)).toEqual([
      "assistant",
      "tool-planned",
      "tool-result",
      "assistant",
    ]);
    expect(result.status).toBe("completed");
  });

  it("preserves provider tool protocol data in the second model request", async () => {
    const provider = new FixtureProvider([
      [
        {
          type: "tool-call",
          id: "provider-call-1",
          name: "page_snapshot",
          arguments: { depth: 2 },
        },
        { type: "finish", reason: "tool_calls" },
      ],
      [
        { type: "text", delta: "Done" },
        { type: "finish", reason: "stop" },
      ],
    ]);

    await runAgent({
      runId: createId("run"),
      messages: [userMessage()],
      tools: [snapshotTool],
      provider,
      dispatcher: {
        async dispatch() {
          return { ok: true, observation: '{"title":"Fixture"}' };
        },
      },
      async checkpoint() {},
    });

    expect(provider.requests[1]?.messages.slice(-2)).toMatchObject([
      {
        role: "assistant",
        toolCalls: [
          {
            id: "provider-call-1",
            name: "page_snapshot",
            arguments: { depth: 2 },
          },
        ],
      },
      {
        role: "tool",
        content: '{"title":"Fixture"}',
        toolResult: {
          toolCallId: "provider-call-1",
          name: "page_snapshot",
          result: '{"title":"Fixture"}',
        },
      },
    ]);
  });

  it("prepares persisted messages into transient model input before each round", async () => {
    const provider = new FixtureProvider([
      [
        { type: "tool-call", id: "provider-call-1", name: "page_snapshot", arguments: {} },
        { type: "finish", reason: "tool_calls" },
      ],
      [
        { type: "text", delta: "The screenshot is visible." },
        { type: "finish", reason: "stop" },
      ],
    ]);
    const prepareMessages = vi.fn(async (messages) => [
      ...messages,
      {
        role: "user" as const,
        content: [
          { type: "text" as const, text: "Screenshot from the previous tool" },
          { type: "image" as const, mediaType: "image/png", data: "aW1hZ2U=" },
        ],
      },
    ]);
    const options = {
      runId: createId("run"),
      messages: [userMessage()],
      tools: [snapshotTool],
      provider,
      dispatcher: {
        async dispatch() {
          return { ok: true, observation: "Screenshot captured" };
        },
      },
      prepareMessages,
      async checkpoint() {},
    } as Parameters<typeof runAgent>[0] & { prepareMessages: typeof prepareMessages };

    await runAgent(options);

    expect(prepareMessages).toHaveBeenCalledTimes(2);
    expect(provider.requests[1]?.messages.at(-1)).toEqual({
      role: "user",
      content: [
        { type: "text", text: "Screenshot from the previous tool" },
        { type: "image", mediaType: "image/png", data: "aW1hZ2U=" },
      ],
    });
  });

  it("does not commit incomplete assistant output", async () => {
    const provider: ModelProvider = {
      profile: new FixtureProvider([]).profile,
      async *stream() {
        yield { type: "text", delta: "partial secret" };
        throw new Error("stream disconnected");
      },
    };
    const checkpoints: AgentCheckpoint[] = [];

    await expect(
      runAgent({
        runId: createId("run"),
        messages: [userMessage()],
        tools: [],
        provider,
        dispatcher: {
          async dispatch() {
            return { ok: true, observation: "" };
          },
        },
        async checkpoint(checkpoint) {
          checkpoints.push(checkpoint);
        },
      }),
    ).rejects.toThrow("stream disconnected");
    expect(checkpoints).toEqual([]);
  });

  it("injects each steering message once at the next model boundary", async () => {
    const steering = new SteeringQueue();
    steering.push("补充一");
    const provider = new FixtureProvider([
      [
        { type: "tool-call", id: "call-1", name: "page_snapshot", arguments: {} },
        { type: "finish", reason: "tool_calls" },
      ],
      [
        { type: "text", delta: "Done" },
        { type: "finish", reason: "stop" },
      ],
    ]);
    const dispatcher: AgentToolDispatcher = {
      async dispatch() {
        steering.push("补充二");
        return { ok: true, observation: "Page" };
      },
    };

    await runAgent({
      runId: createId("run"),
      messages: [userMessage()],
      tools: [snapshotTool],
      provider,
      dispatcher,
      steering,
      async checkpoint() {},
    });

    const projected = provider.requests.flatMap(({ messages }) =>
      messages.map(({ content }) => content),
    );
    expect(projected.filter((content) => content === "补充一")).toHaveLength(2);
    expect(projected.filter((content) => content === "补充二")).toHaveLength(1);
    expect(provider.requests[0]?.messages.at(-1)?.content).toBe("补充一");
    expect(provider.requests[1]?.messages.at(-1)?.content).toBe("补充二");
  });

  it("continues when steering arrives during a terminal model round", async () => {
    const steering = new SteeringQueue();
    const requests: ModelRequest[] = [];
    let round = 0;
    const provider: ModelProvider = {
      profile: new FixtureProvider([]).profile,
      async *stream(request) {
        requests.push(request);
        round += 1;
        if (round === 1) {
          yield { type: "text", delta: "Initial answer" };
          steering.push("继续检查遗漏");
        } else {
          yield { type: "text", delta: "Follow-up answer" };
        }
        yield { type: "finish", reason: "stop" };
      },
    };

    const result = await runAgent({
      runId: createId("run"),
      messages: [userMessage()],
      tools: [],
      provider,
      dispatcher: {
        async dispatch() {
          return { ok: true, observation: "" };
        },
      },
      steering,
      async checkpoint() {},
    });

    expect(result.status).toBe("completed");
    expect(requests).toHaveLength(2);
    expect(requests[1]?.messages.at(-1)?.content).toBe("继续检查遗漏");
    expect(
      requests[1]?.messages.find(({ content }) => content === "Initial answer")?.toolCalls,
    ).toBe(undefined);
  });

  it("stops before exceeding the configured tool limit", async () => {
    const toolRound: ModelEvent[] = [
      { type: "tool-call", id: "call", name: "page_snapshot", arguments: {} },
      { type: "finish", reason: "tool_calls" },
    ];
    const provider = new FixtureProvider([toolRound, toolRound]);

    const result = await runAgent({
      runId: createId("run"),
      messages: [userMessage()],
      tools: [snapshotTool],
      provider,
      dispatcher: {
        async dispatch() {
          return { ok: true, observation: "Page" };
        },
      },
      maxToolCalls: 1,
      async checkpoint() {},
    });

    expect(result.status).toBe("tool-limit");
    expect(provider.requests).toHaveLength(2);
  });
});
