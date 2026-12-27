import {
  type CanonicalMessage,
  CanonicalMessageSchema,
  createId,
  domainError,
  ToolDefinitionSchema,
} from "@duoflow/contracts";
import { describe, expect, it, vi } from "vitest";
import { normalizeProviderError, ProviderStreamError } from "../providers/errors";
import { GeminiProvider } from "../providers/gemini";
import { OpenAiCompatibleProvider } from "../providers/openai-compatible";
import type { ModelEvent, ModelMessage, ModelProvider, ModelRequest } from "../providers/types";
import { parsePromptEnvelopeXml } from "./prompt-envelope";
import {
  type AgentCheckpoint,
  type AgentToolDispatcher,
  projectToolMessages,
  runAgent,
} from "./run-agent";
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
  runtime: { outputTrust: "page", timeoutMs: 30_000, surfaces: ["agent"] },
});

/** Assistant tool calls that have no matching tool result anywhere in the transcript. */
function danglingToolCalls(messages: readonly CanonicalMessage[]) {
  const settled = new Set(
    messages.flatMap((message) =>
      message.role === "tool" && message.toolResult !== undefined
        ? [message.toolResult.toolCallId]
        : [],
    ),
  );
  return messages.flatMap((message) =>
    message.role === "assistant"
      ? (message.toolCalls ?? []).filter((call) => !settled.has(call.id)).map((call) => call.id)
      : [],
  );
}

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
  it("plans a discovered target with its own capability and digest before dispatch", async () => {
    const facade = ToolDefinitionSchema.parse({ ...snapshotTool, name: "call_tool" });
    const target = ToolDefinitionSchema.parse({
      ...snapshotTool,
      name: "write_report",
      capability: {
        ...snapshotTool.capability,
        effect: "external-write",
        risk: "critical",
        replay: "never",
      },
    });
    const provider = new FixtureProvider([
      [
        {
          type: "tool-call",
          id: "proxy",
          name: "call_tool",
          arguments: { name: target.name, arguments: { value: "fixture" } },
        },
        { type: "finish", reason: "tool_calls", toolCallsPresent: true },
      ],
      [
        { type: "text", delta: "done" },
        { type: "finish", reason: "stop" },
      ],
    ]);
    const dispatch = vi.fn(async (_call: import("@duoflow/contracts").ToolCall) => ({
      ok: true,
    }));
    const planned: import("@duoflow/contracts").ToolCall[] = [];
    await runAgent({
      runId: createId("run"),
      messages: [userMessage()],
      tools: [facade, target],
      provider,
      resolveToolCall: async () => ({ name: target.name, arguments: { value: "fixture" } }),
      dispatcher: { dispatch },
      checkpoint: async (checkpoint) => {
        if (checkpoint.type === "tool-planned") planned.push(checkpoint.call);
      },
    });
    expect(planned[0]).toMatchObject({
      name: "write_report",
      arguments: { value: "fixture" },
      capability: target.capability,
      definitionDigest: await import("@duoflow/contracts").then((module) =>
        module.toolDefinitionDigest(target),
      ),
    });
    expect(dispatch.mock.calls[0]?.[0]).toEqual(planned[0]);
  });

  it("keeps proxy call_tool name in replayed assistant transcript when target is deferred", async () => {
    const facade = ToolDefinitionSchema.parse({
      name: "call_tool",
      description: "Call a discovered tool",
      parameters: { type: "object", properties: {} },
      capability: {
        scope: "local",
        effect: "read",
        risk: "low",
        executor: "background",
        replay: "safe",
        permissions: [],
      },
      runtime: { outputTrust: "generated-data", timeoutMs: 30_000, surfaces: ["agent"] },
    });
    const target = ToolDefinitionSchema.parse({
      ...facade,
      name: "manage_scripts",
      description: "Manage scripts",
    });
    const provider = new FixtureProvider([
      [
        {
          type: "tool-call",
          id: "call_proxy_1",
          name: "call_tool",
          arguments: { name: "manage_scripts", arguments: { action: "list" } },
        },
        { type: "finish", reason: "tool_calls" },
      ],
      [
        { type: "text", delta: "done" },
        { type: "finish", reason: "stop" },
      ],
    ]);
    const dispatch = vi.fn(async (_call: unknown) => ({ ok: true }));
    await runAgent({
      runId: createId("run"),
      messages: [userMessage()],
      tools: [facade],
      allTools: [facade, target],
      provider,
      resolveToolCall: async () => ({ name: "manage_scripts", arguments: { action: "list" } }),
      dispatcher: { dispatch },
      checkpoint: async () => {},
    });
    expect(dispatch.mock.calls[0]?.[0]).toMatchObject({
      name: "manage_scripts",
      arguments: { action: "list" },
    });
    const replayedAssistant = provider.requests[1]?.messages.find((m) => m.role === "assistant");
    expect(replayedAssistant?.toolCalls?.[0]?.name).toBe("call_tool");
  });

  it("uses the configured output limit in the primary request", async () => {
    const base = new FixtureProvider([
      [
        { type: "text", delta: "done" },
        { type: "finish", reason: "stop" },
      ],
    ]);
    const provider = {
      profile: { ...base.profile, maxOutputTokens: 12_345 },
      stream: base.stream.bind(base),
    };
    await runAgent({
      runId: createId("run"),
      messages: [userMessage()],
      tools: [],
      provider,
      dispatcher: { dispatch: async () => ({ ok: true }) },
      checkpoint: async () => {},
    });
    expect(base.requests[0]?.maxOutputTokens).toBe(12_345);
  });

  it.each(["MAX_TOKENS", "SAFETY"])(
    "does not dispatch a Gemini tool batch terminated by %s",
    async (finishReason) => {
      const source = `data: ${JSON.stringify({
        candidates: [
          {
            content: {
              parts: [{ functionCall: { name: "page_snapshot", args: { partial: true } } }],
            },
            finishReason,
          },
        ],
      })}\n\n`;
      const provider = new GeminiProvider(
        { ...new FixtureProvider([]).profile, kind: "gemini", apiKey: "fixture-only" },
        async () => new Response(source, { headers: { "content-type": "text/event-stream" } }),
      );
      const dispatch = vi.fn(async () => ({ ok: true, observation: "fixture" }));
      const result = await runAgent({
        runId: createId("run"),
        messages: [userMessage()],
        tools: [snapshotTool],
        provider,
        dispatcher: { dispatch },
        checkpoint: async () => {},
        maxOutputLimitRecoveries: 0,
      });
      expect(dispatch).not.toHaveBeenCalled();
      expect(result).toMatchObject({
        status: "incomplete-response",
        incompleteReason: finishReason === "MAX_TOKENS" ? "truncated" : "filtered",
      });
    },
  );

  it("recovers a completed length limit with fresh parameters without dispatching partial calls", async () => {
    const provider = new FixtureProvider([
      [
        { type: "text", delta: "partial" },
        {
          type: "tool-call",
          id: "partial-call",
          name: "page_snapshot",
          arguments: { broken: true },
        },
        { type: "finish", reason: "length", toolCallsPresent: true },
      ],
      [
        { type: "tool-call", id: "fresh-call", name: "page_snapshot", arguments: {} },
        { type: "finish", reason: "tool_calls", toolCallsPresent: true },
      ],
      [
        { type: "text", delta: "done" },
        { type: "finish", reason: "stop" },
      ],
    ]);
    const dispatch = vi.fn(async (_call: import("@duoflow/contracts").ToolCall) => ({
      ok: true,
      observation: "fresh",
    }));
    const result = await runAgent({
      runId: createId("run"),
      messages: [userMessage()],
      tools: [snapshotTool],
      provider,
      dispatcher: { dispatch },
      checkpoint: async () => {},
    });
    expect(result.status).toBe("completed");
    expect(result.turns).toBe(3);
    expect(dispatch).toHaveBeenCalledOnce();
    expect(dispatch.mock.calls[0]?.[0]).toMatchObject({
      idempotencyKey: "fresh-call",
      arguments: {},
    });
    expect(JSON.stringify(provider.requests[1]?.messages)).toContain("output-limit-recovery");
    expect(JSON.stringify(provider.requests[2]?.messages)).not.toContain("output-limit-recovery");
    expect(JSON.stringify(provider.requests[1]?.messages)).not.toContain('"broken":true');
  });
  it("hands independent monitor waits off only for a successful current create/resume receipt", async () => {
    const monitorTool = ToolDefinitionSchema.parse({ ...snapshotTool, name: "monitor" });
    const original = userMessage();
    const provider = new FixtureProvider([
      [
        { type: "tool-call", id: "monitor-call", name: "monitor", arguments: { action: "create" } },
        { type: "finish", reason: "tool_calls" },
      ],
      [
        { type: "text", delta: "监控已登记" },
        { type: "finish", reason: "stop" },
      ],
    ]);
    const result = await runAgent({
      runId: createId("run"),
      messages: [original],
      tools: [monitorTool],
      provider,
      dispatcher: {
        dispatch: async () => ({
          ok: true,
          observation: JSON.stringify({ ok: true, monitor: { enabled: true } }),
        }),
      },
      checkpoint: async () => {},
    });
    expect(result).toMatchObject({ status: "completed", independentWait: true });
  });
  it("recovers length when the provider suppresses unparseable partial tool JSON and emits no text", async () => {
    const provider = new FixtureProvider([
      [{ type: "finish", reason: "length", toolCallsPresent: true }],
      [
        { type: "text", delta: "complete" },
        { type: "finish", reason: "stop" },
      ],
    ]);
    const result = await runAgent({
      runId: createId("run"),
      messages: [userMessage()],
      tools: [],
      provider,
      dispatcher: { dispatch: async () => ({ ok: true }) },
      checkpoint: async () => {},
    });
    expect(result).toMatchObject({ status: "completed", turns: 2 });
    expect(JSON.stringify(provider.requests[1]?.messages)).toContain("output-limit-recovery");
  });
  it("recovers output limits after reasoning-only partial output", async () => {
    const provider = new FixtureProvider([
      [
        { type: "reasoning", delta: "unfinished thinking" },
        { type: "finish", reason: "length" },
      ],
      [
        { type: "text", delta: "complete" },
        { type: "finish", reason: "stop" },
      ],
    ]);
    const result = await runAgent({
      runId: createId("run"),
      messages: [userMessage()],
      tools: [],
      provider,
      dispatcher: { dispatch: async () => ({ ok: true }) },
      checkpoint: async () => {},
    });
    expect(result).toMatchObject({ status: "completed", turns: 2 });
  });
  it("limits output recovery to two attempts and honors remaining turn budget", async () => {
    const provider = new FixtureProvider(
      Array.from({ length: 4 }, () => [
        { type: "text", delta: "partial" },
        { type: "finish", reason: "length" },
      ]),
    );
    const result = await runAgent({
      runId: createId("run"),
      messages: [userMessage()],
      tools: [],
      provider,
      dispatcher: { dispatch: async () => ({ ok: true }) },
      checkpoint: async () => {},
    });
    expect(result).toMatchObject({
      status: "incomplete-response",
      turns: 3,
      incompleteReason: "truncated",
    });
    expect(provider.requests).toHaveLength(3);
  });

  it("warns after three identical failures and stops before a fifth dispatch", async () => {
    const original = userMessage();
    const checkpoints: AgentCheckpoint[] = [];
    const provider = new FixtureProvider(
      Array.from({ length: 5 }, (_, index): ModelEvent[] => [
        { type: "tool-call", id: `call-${index}`, name: "page_snapshot", arguments: { depth: 1 } },
        { type: "finish", reason: "tool_calls" },
      ]),
    );
    const dispatch = vi.fn(async () => ({
      ok: false as const,
      error: domainError("INTERNAL", "same page error"),
    }));
    const result = await runAgent({
      runId: createId("run"),
      messages: [original],
      tools: [snapshotTool],
      provider,
      dispatcher: { dispatch },
      async checkpoint(checkpoint) {
        checkpoints.push(checkpoint);
      },
    });
    expect(result).toMatchObject({
      status: "incomplete-response",
      incompleteReason: "no_progress",
      turns: 4,
      toolCalls: 4,
    });
    expect(dispatch).toHaveBeenCalledTimes(4);
    expect(provider.requests).toHaveLength(4);
    expect(checkpoints.filter(({ type }) => type === "notice")).toHaveLength(2);
  });

  it("resets repeated failure tracking after a successful observation", async () => {
    const provider = new FixtureProvider([
      ...Array.from({ length: 5 }, (_, index): ModelEvent[] => [
        { type: "tool-call", id: `call-${index}`, name: "page_snapshot", arguments: {} },
        { type: "finish", reason: "tool_calls" },
      ]),
      [
        { type: "text", delta: "done" },
        { type: "finish", reason: "stop" },
      ],
    ]);
    let calls = 0;
    const result = await runAgent({
      runId: createId("run"),
      messages: [userMessage()],
      tools: [snapshotTool],
      provider,
      dispatcher: {
        async dispatch() {
          calls += 1;
          return calls === 3
            ? { ok: true, observation: "page changed" }
            : { ok: false, error: domainError("INTERNAL", "same page error") };
        },
      },
      async checkpoint() {},
    });
    expect(result.status).toBe("completed");
    expect(result.toolCalls).toBe(5);
  });

  it("commits every result in an already dispatched batch before stopping", async () => {
    const rounds: ModelEvent[][] = [
      ...Array.from({ length: 3 }, (_, index): ModelEvent[] => [
        { type: "tool-call", id: `single-${index}`, name: "page_snapshot", arguments: {} },
        { type: "finish", reason: "tool_calls" },
      ]),
      [
        { type: "tool-call", id: "batch-1", name: "page_snapshot", arguments: {} },
        { type: "tool-call", id: "batch-2", name: "page_snapshot", arguments: {} },
        { type: "tool-call", id: "batch-3", name: "page_snapshot", arguments: {} },
        { type: "finish", reason: "tool_calls" },
      ],
    ];
    const checkpoints: AgentCheckpoint[] = [];
    const failure = { ok: false as const, error: domainError("INTERNAL", "same page error") };
    const result = await runAgent({
      runId: createId("run"),
      messages: [userMessage()],
      tools: [snapshotTool],
      provider: new FixtureProvider(rounds),
      parallelToolNames: new Set(["page_snapshot"]),
      dispatcher: {
        async dispatch() {
          return failure;
        },
        async dispatchBatch(calls) {
          return calls.map((_, index) =>
            index === 0 ? failure : { ok: true, observation: `settled-${index}` },
          );
        },
      },
      async checkpoint(checkpoint) {
        checkpoints.push(checkpoint);
      },
    });
    expect(result).toMatchObject({ incompleteReason: "no_progress", toolCalls: 6 });
    const results = checkpoints.filter(
      (checkpoint): checkpoint is Extract<AgentCheckpoint, { type: "tool-result" }> =>
        checkpoint.type === "tool-result",
    );
    expect(results).toHaveLength(6);
    expect(results.slice(-2).map(({ result }) => result.observation)).toEqual([
      "settled-1",
      "settled-2",
    ]);
  });

  it("nudges at 3 and stops at 5 consecutive meta-only turns without mutating history", async () => {
    const metaTool = {
      ...snapshotTool,
      name: "update_agent_status",
      description: "Update status",
    };
    const rounds: ModelEvent[][] = Array.from({ length: 5 }, (_, index): ModelEvent[] => [
      { type: "tool-call", id: `meta-${index}`, name: "update_agent_status", arguments: {} },
      { type: "finish", reason: "tool_calls" },
    ]);
    const provider = new FixtureProvider(rounds);
    const result = await runAgent({
      runId: createId("run"),
      messages: [userMessage()],
      tools: [metaTool],
      provider,
      dispatcher: {
        async dispatch() {
          return { ok: true, observation: '{"ok":true}' };
        },
      },
      async checkpoint() {},
    });
    expect(result).toMatchObject({
      status: "incomplete-response",
      incompleteReason: "no_progress",
      turns: 5,
      toolCalls: 5,
    });
    expect(
      result.messages.some(
        (m) =>
          m.role === "user" && m.content.includes('<duoflow_control source="stagnation-guard">'),
      ),
    ).toBe(true);
  });

  it("does not let interleaved browser_tab_update(activate) calls reset the repeated tool error streak", async () => {
    const skillTool = {
      ...snapshotTool,
      name: "run_skill_guide",
      description: "Run skill guide",
    };
    const activateTool = {
      ...snapshotTool,
      name: "browser_tab_update",
      description: "Update tab",
    };
    const rounds: ModelEvent[][] = [
      [
        { type: "tool-call", id: "s1", name: "run_skill_guide", arguments: { name: "xhs-1" } },
        { type: "finish", reason: "tool_calls" },
      ],
      [
        { type: "tool-call", id: "s2", name: "run_skill_guide", arguments: { name: "xhs-2" } },
        { type: "finish", reason: "tool_calls" },
      ],
      [
        {
          type: "tool-call",
          id: "a1",
          name: "browser_tab_update",
          arguments: { action: "activate", tab_id: 99 },
        },
        { type: "finish", reason: "tool_calls" },
      ],
      [
        { type: "tool-call", id: "s3", name: "run_skill_guide", arguments: { name: "xhs-3" } },
        { type: "finish", reason: "tool_calls" },
      ],
      [
        {
          type: "tool-call",
          id: "a2",
          name: "browser_tab_update",
          arguments: { action: "activate", tab_id: 99 },
        },
        { type: "finish", reason: "tool_calls" },
      ],
      [
        { type: "tool-call", id: "s4", name: "run_skill_guide", arguments: { name: "xhs-4" } },
        { type: "finish", reason: "tool_calls" },
      ],
      [
        { type: "tool-call", id: "s5", name: "run_skill_guide", arguments: { name: "xhs-5" } },
        { type: "finish", reason: "tool_calls" },
      ],
      [
        { type: "tool-call", id: "s6", name: "run_skill_guide", arguments: { name: "xhs-6" } },
        { type: "finish", reason: "tool_calls" },
      ],
    ];
    const provider = new FixtureProvider(rounds);
    const result = await runAgent({
      runId: createId("run"),
      messages: [userMessage()],
      tools: [skillTool, activateTool],
      provider,
      dispatcher: {
        async dispatch(call) {
          if (call.name === "browser_tab_update") {
            return { ok: true, observation: '{"tab":{"id":99,"active":true}}' };
          }
          return {
            ok: false,
            error: domainError("NOT_FOUND", `Skill guide ${String(call.arguments.name)} not found`),
          };
        },
      },
      async checkpoint() {},
    });
    expect(result).toMatchObject({
      status: "incomplete-response",
      incompleteReason: "no_progress",
      toolCalls: 7,
    });
    expect(provider.requests).toHaveLength(7);
  });

  it("nudges at 3 and stops at 5 same-tool same-error-code failures even with varying args and interleaved meta calls", async () => {
    const metaTool = {
      ...snapshotTool,
      name: "update_agent_status",
      description: "Update status",
    };
    const rounds: ModelEvent[][] = Array.from({ length: 5 }, (_, index): ModelEvent[] => [
      {
        type: "tool-call",
        id: `fail-${index}`,
        name: "page_snapshot",
        arguments: { attempt: index },
      },
      {
        type: "tool-call",
        id: `status-${index}`,
        name: "update_agent_status",
        arguments: {},
      },
      { type: "finish", reason: "tool_calls" },
    ]);
    const provider = new FixtureProvider(rounds);
    const result = await runAgent({
      runId: createId("run"),
      messages: [userMessage()],
      tools: [snapshotTool, metaTool],
      provider,
      dispatcher: {
        async dispatch(call) {
          if (call.name === "update_agent_status") {
            return { ok: true, observation: '{"ok":true}' };
          }
          return {
            ok: false,
            error: domainError("INVALID_MESSAGE", `bad arg ${String(call.arguments.attempt)}`),
          };
        },
      },
      async checkpoint() {},
    });
    expect(result).toMatchObject({
      status: "incomplete-response",
      incompleteReason: "no_progress",
      turns: 5,
    });
    expect(
      result.messages.some(
        (m) =>
          m.role === "user" && m.content.includes('<duoflow_control source="stagnation-guard">'),
      ),
    ).toBe(true);
  });

  it("nudges at 4 and stops at 6 repeated navigations to the same remote URL while allowing distinct search queries and localhost polling", async () => {
    const navigateTool = {
      ...snapshotTool,
      name: "navigate",
      description: "Navigate to URL",
      parameters: { type: "object", properties: { url: { type: "string" } }, required: ["url"] },
    };
    // Remote reload loop: 6 navigations to the exact same canonical URL (query param order invariant)
    const remoteRounds: ModelEvent[][] = Array.from({ length: 6 }, (_, index): ModelEvent[] => [
      {
        type: "tool-call",
        id: `nav-${index}`,
        name: "navigate",
        arguments: {
          url:
            index % 2 === 0
              ? "https://example.test/register/free?a=1&b=2#top"
              : "https://example.test/register/free?b=2&a=1",
        },
      },
      { type: "finish", reason: "tool_calls" },
    ]);
    const remoteNotices: string[] = [];
    const remoteResult = await runAgent({
      runId: createId("run"),
      messages: [userMessage()],
      tools: [navigateTool],
      provider: new FixtureProvider(remoteRounds),
      dispatcher: {
        async dispatch(call) {
          return { ok: true, observation: `已导航到 ${String(call.arguments.url)}` };
        },
      },
      async checkpoint(cp) {
        if (cp.type === "notice") remoteNotices.push(cp.message.content);
      },
    });
    expect(remoteResult).toMatchObject({
      status: "incomplete-response",
      incompleteReason: "no_progress",
      turns: 6,
    });
    expect(
      remoteResult.messages.some(
        (m) =>
          m.role === "user" && m.content.includes('<duoflow_control source="stagnation-guard">'),
      ),
    ).toBe(true);
    expect(remoteNotices.some((text) => text.includes("重复加载同一页面"))).toBe(true);

    // Distinct search queries on the same /search path must NOT trigger reload-loop stop
    const searchRounds: ModelEvent[][] = [
      ...Array.from({ length: 6 }, (_, index): ModelEvent[] => [
        {
          type: "tool-call",
          id: `search-${index}`,
          name: "navigate",
          arguments: { url: `https://example.test/search?q=query-${index}` },
        },
        { type: "finish", reason: "tool_calls" },
      ]),
      [
        { type: "text", delta: "Found the right course." },
        { type: "finish", reason: "stop" },
      ],
    ];
    const searchResult = await runAgent({
      runId: createId("run"),
      messages: [userMessage()],
      tools: [navigateTool],
      provider: new FixtureProvider(searchRounds),
      dispatcher: {
        async dispatch(call) {
          return { ok: true, observation: `已导航到 ${String(call.arguments.url)}` };
        },
      },
      async checkpoint() {},
    });
    expect(searchResult).toMatchObject({ status: "completed", turns: 7, toolCalls: 6 });

    // Loopback polling (e.g. local inbox) must NOT trigger the remote reload guard
    const localRounds: ModelEvent[][] = [
      ...Array.from({ length: 6 }, (_, index): ModelEvent[] => [
        {
          type: "tool-call",
          id: `local-${index}`,
          name: "navigate",
          arguments: { url: "http://127.0.0.1:18765/inbox" },
        },
        { type: "finish", reason: "tool_calls" },
      ]),
      [
        { type: "text", delta: "Found the email." },
        { type: "finish", reason: "stop" },
      ],
    ];
    const localResult = await runAgent({
      runId: createId("run"),
      messages: [userMessage()],
      tools: [navigateTool],
      provider: new FixtureProvider(localRounds),
      dispatcher: {
        async dispatch() {
          return { ok: true, observation: "已导航到 http://127.0.0.1:18765/inbox" };
        },
      },
      async checkpoint() {},
    });
    expect(localResult.status).toBe("completed");
  });

  it("nudges at 8 and 12 consecutive same-page observation-only turns without falsely aborting read-only tasks", async () => {
    const screenshotTool = { ...snapshotTool, name: "take_screenshot", description: "Screenshot" };
    const waitTool = { ...snapshotTool, name: "wait", description: "Wait" };
    const rounds: ModelEvent[][] = [
      ...Array.from({ length: 12 }, (_, index): ModelEvent[] => [
        {
          type: "tool-call",
          id: `obs-${index}`,
          name: index % 2 === 0 ? "take_screenshot" : "wait",
          arguments: { attempt: index },
        },
        { type: "finish", reason: "tool_calls" },
      ]),
      [
        { type: "text", delta: "Blocked by CAPTCHA, requesting user takeover." },
        { type: "finish", reason: "stop" },
      ],
    ];
    const result = await runAgent({
      runId: createId("run"),
      messages: [userMessage()],
      tools: [screenshotTool, waitTool],
      provider: new FixtureProvider(rounds),
      dispatcher: {
        async dispatch() {
          return { ok: true, observation: "ok" };
        },
      },
      async checkpoint() {},
    });
    expect(result.status).toBe("completed");
    const warnings = result.messages.filter(
      (m) => m.role === "user" && m.content.includes('<duoflow_control source="stagnation-guard">'),
    );
    expect(warnings).toHaveLength(2);
  });

  it("skips remaining planned tool calls at tool boundary when user steering arrives mid-turn", async () => {
    const steering = new SteeringQueue();
    const dispatched: string[] = [];
    const provider = new FixtureProvider([
      [
        { type: "tool-call", id: "c1", name: "page_snapshot", arguments: { step: 1 } },
        { type: "tool-call", id: "c2", name: "page_snapshot", arguments: { step: 2 } },
        { type: "tool-call", id: "c3", name: "page_snapshot", arguments: { step: 3 } },
        { type: "finish", reason: "tool_calls" },
      ],
      [
        { type: "text", delta: "已按新插话改用 anysearch" },
        { type: "finish", reason: "stop" },
      ],
    ]);
    const result = await runAgent({
      runId: createId("run"),
      messages: [userMessage()],
      tools: [snapshotTool],
      provider,
      steering,
      dispatcher: {
        async dispatch(call) {
          dispatched.push(String(call.arguments.step));
          if (call.arguments.step === 1) {
            steering.push("改用 anysearch 先广搜");
          }
          return { ok: true, observation: '{"ok":true}' };
        },
      },
      async checkpoint() {},
    });
    expect(result.status).toBe("completed");
    expect(dispatched).toEqual(["1"]);
    const toolMessages = result.messages.filter((m) => m.role === "tool");
    expect(toolMessages).toHaveLength(3);
    expect(toolMessages[1]?.content).toContain("用户已发送新的插话指令");
    expect(toolMessages[2]?.content).toContain("用户已发送新的插话指令");
    const secondRequest = provider.requests[1];
    expect(
      secondRequest?.messages.some(
        (m) =>
          m.role === "user" &&
          typeof m.content === "string" &&
          m.content.includes("改用 anysearch 先广搜"),
      ),
    ).toBe(true);
  });

  it("interrupts an in-flight model stream when steering.requestInterrupt() is triggered", async () => {
    const steering = new SteeringQueue();
    let callCount = 0;
    const provider: ModelProvider = {
      profile: new FixtureProvider([]).profile,
      async *stream(request, signal) {
        callCount += 1;
        if (callCount === 1) {
          yield { type: "reasoning", delta: "正在长时间思考…" };
          steering.push("立刻换方向，先用 anysearch");
          steering.requestInterrupt();
          await new Promise<void>((_, reject) => {
            if (signal.aborted) reject(signal.reason);
            else signal.addEventListener("abort", () => reject(signal.reason), { once: true });
          });
          return;
        }
        expect(
          request.messages.some(
            (m) =>
              m.role === "user" &&
              typeof m.content === "string" &&
              m.content.includes("立刻换方向，先用 anysearch"),
          ),
        ).toBe(true);
        yield { type: "text", delta: "收到，已立刻切换方案" };
        yield { type: "finish", reason: "stop" };
      },
    };
    const result = await runAgent({
      runId: createId("run"),
      messages: [userMessage()],
      tools: [snapshotTool],
      provider,
      steering,
      dispatcher: {
        async dispatch() {
          return { ok: true, observation: '{"ok":true}' };
        },
      },
      async checkpoint() {},
    });
    expect(result.status).toBe("completed");
    expect(callCount).toBe(2);
    expect(result.messages.at(-1)?.content).toBe("收到，已立刻切换方案");
  });

  it("counts identical failing calls at most once per turn so the model can recover", async () => {
    const provider = new FixtureProvider([
      [
        { type: "tool-call", id: "same-1", name: "page_snapshot", arguments: {} },
        { type: "tool-call", id: "same-2", name: "page_snapshot", arguments: {} },
        { type: "tool-call", id: "same-3", name: "page_snapshot", arguments: {} },
        { type: "tool-call", id: "same-4", name: "page_snapshot", arguments: {} },
        { type: "tool-call", id: "same-5", name: "page_snapshot", arguments: {} },
        { type: "finish", reason: "tool_calls" },
      ],
      [
        { type: "text", delta: "已切换到其他方案" },
        { type: "finish", reason: "stop" },
      ],
    ]);
    const result = await runAgent({
      runId: createId("run"),
      messages: [userMessage()],
      tools: [snapshotTool],
      provider,
      dispatcher: {
        async dispatch() {
          return { ok: false, error: domainError("INTERNAL", "same page error") };
        },
      },
      async checkpoint() {},
    });
    expect(result.status).toBe("completed");
    expect(result.incompleteReason).toBeUndefined();
    expect(result.toolCalls).toBe(5);
    expect(result.messages.at(-1)?.content).toBe("已切换到其他方案");
  });

  it("checkpoints one stable streaming assistant message before the model finishes", async () => {
    const original = userMessage();
    const checkpoints: AgentCheckpoint[] = [];

    const result = await runAgent({
      runId: createId("run"),
      messages: [original],
      tools: [],
      provider: new FixtureProvider([
        [
          { type: "text", delta: "第一段" },
          { type: "text", delta: "第二段" },
          { type: "finish", reason: "stop" },
        ],
      ]),
      dispatcher: {
        async dispatch() {
          return { ok: true };
        },
      },
      async checkpoint(checkpoint) {
        checkpoints.push(checkpoint);
      },
    });

    const assistantCheckpoints = checkpoints.filter(
      (checkpoint): checkpoint is Extract<AgentCheckpoint, { message: unknown }> =>
        checkpoint.type === "assistant-stream" || checkpoint.type === "assistant",
    );
    // Both deltas arrive inside one coalesce window: one streaming checkpoint, the final
    // "assistant" checkpoint carries the complete content with the same message id.
    expect(
      assistantCheckpoints.map(({ type, message }) => [
        type,
        message.content,
        message.status,
        message.collapsed,
      ]),
    ).toEqual([
      ["assistant-stream", "第一段", "streaming", false],
      ["assistant", "第一段第二段", "complete", false],
    ]);
    expect(new Set(assistantCheckpoints.map(({ message }) => message.id)).size).toBe(1);
    expect(result.messages).toEqual([original, assistantCheckpoints.at(-1)?.message]);
  });

  it("coalesces rapid streaming checkpoints to a bounded cadence", async () => {
    const checkpoints: AgentCheckpoint[] = [];
    const deltas = Array.from({ length: 60 }, (_, i) => ({
      type: "text" as const,
      delta: `字${i}`,
    }));

    const result = await runAgent({
      runId: createId("run"),
      messages: [userMessage()],
      tools: [],
      provider: new FixtureProvider([[...deltas, { type: "finish", reason: "stop" }]]),
      dispatcher: {
        async dispatch() {
          return { ok: true };
        },
      },
      async checkpoint(checkpoint) {
        checkpoints.push(checkpoint);
      },
    });

    const stream = checkpoints.filter(
      (checkpoint): checkpoint is Extract<AgentCheckpoint, { type: "assistant-stream" }> =>
        checkpoint.type === "assistant-stream",
    );
    // All 60 deltas arrive inside one coalesce window (120ms): one leading write; the round's
    // final "assistant" checkpoint reuses the same message id with the complete content.
    expect(stream).toHaveLength(1);
    expect(stream[0]?.message.content).toBe("字0");
    expect(stream[0]?.message.collapsed).toBe(false);
    const assistants = checkpoints.filter(
      (checkpoint): checkpoint is Extract<AgentCheckpoint, { type: "assistant" }> =>
        checkpoint.type === "assistant",
    );
    expect(assistants).toHaveLength(1);
    expect(assistants[0]?.message.content).toBe(deltas.map((d) => d.delta).join(""));
    expect(assistants[0]?.message.collapsed).toBe(false);
    expect(new Set([...stream, ...assistants].map(({ message }) => message.id)).size).toBe(1);
    expect(result.messages.at(-1)?.content).toBe(deltas.map((d) => d.delta).join(""));
  });

  it.each(["context", "image"])(
    "never invokes %s recovery after real tool argument generation has begun",
    async (kind) => {
      const fetch = vi.fn(
        async () =>
          new Response(
            [
              `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: "partial-tool", function: { name: "page_snapshot", arguments: "{" } }] } }] })}`,
              `data: ${JSON.stringify({ error: { message: kind === "context" ? "maximum context length exceeded" : "image input is not supported" } })}`,
              "",
            ].join("\n\n"),
          ),
      );
      const provider = new OpenAiCompatibleProvider(
        { ...new FixtureProvider([]).profile, apiKey: "fixture-only" },
        fetch,
      );
      const onContextOverflow = vi.fn(async () => 2);
      const recoverModelInput = vi.fn(async () => [userMessage()]);
      const dispatch = vi.fn(async (_call: unknown) => ({ ok: true }));
      await expect(
        runAgent({
          runId: createId("run"),
          messages: [userMessage()],
          tools: [snapshotTool],
          provider,
          dispatcher: { dispatch },
          onContextOverflow,
          getContextCalibrationFactor: () => 1,
          recoverModelInput,
          retry: { maxRetries: 0 },
          async checkpoint() {},
        }),
      ).rejects.toMatchObject({ code: "PROVIDER_ERROR" });
      expect(fetch).toHaveBeenCalledOnce();
      expect(onContextOverflow).not.toHaveBeenCalled();
      expect(recoverModelInput).not.toHaveBeenCalled();
      expect(dispatch).not.toHaveBeenCalled();
    },
  );

  it("does not send a recovered request whose fixed input still exceeds the calibrated budget", async () => {
    const user = userMessage("latest user request".repeat(100));
    const failure = new ProviderStreamError("PROVIDER_ERROR", "maximum context length exceeded");
    const stream = vi.fn<ModelProvider["stream"]>(() => {
      throw failure;
    });
    const provider: ModelProvider = {
      profile: { ...new FixtureProvider([]).profile, contextWindow: 1000 },
      stream,
    };
    await expect(
      runAgent({
        runId: createId("run"),
        messages: [user],
        tools: [],
        provider,
        dispatcher: {
          async dispatch() {
            return { ok: true };
          },
        },
        onContextOverflow: async () => ({ calibrationFactor: 2, messages: [user] }),
        async checkpoint() {},
      }),
    ).rejects.toMatchObject({ providerCode: "context_window_fixed_overflow" });
    expect(stream).toHaveBeenCalledOnce();
  });

  it("allows a current request above the soft threshold but within the hard limit without discarding it", async () => {
    const user = userMessage("文".repeat(10000));
    const requests: ModelRequest[] = [];
    const provider: ModelProvider = {
      profile: { ...new FixtureProvider([]).profile, contextWindow: 16384 },
      async *stream(request) {
        requests.push(request);
        yield { type: "text", delta: "accepted" };
        yield { type: "finish", reason: "stop" };
      },
    };
    const compact = vi.fn(async () => ({ calibrationFactor: 1, messages: [user] }));
    const result = await runAgent({
      runId: createId("run"),
      messages: [user],
      tools: [],
      provider,
      dispatcher: {
        async dispatch() {
          return { ok: true };
        },
      },
      onContextOverflow: compact,
      async checkpoint() {},
    });
    expect(result.status).toBe("completed");
    expect(compact).toHaveBeenCalledOnce();
    expect(requests).toHaveLength(1);
    expect(requests[0]?.messages[0]?.content).toBe(user.content);
  });

  it("triggers summary on complete old history before a model request instead of dropping it in projection", async () => {
    const old = userMessage("old goal");
    const answer = CanonicalMessageSchema.parse({
      ...old,
      id: createId("message"),
      role: "assistant",
      content: "文".repeat(12000),
    });
    const latest = CanonicalMessageSchema.parse({
      ...old,
      id: createId("message"),
      content: "latest literal request",
    });
    const summary = CanonicalMessageSchema.parse({
      ...old,
      id: createId("message"),
      role: "system",
      content: "Earlier work was verified.",
      contextSummary: {
        throughMessageId: answer.id,
        sourceLastMessageId: latest.id,
        anchorUserId: latest.id,
        mode: "super",
        historyProjectionBudget: 0,
        originalMessageCount: 2,
        estimatedTokens: 10,
      },
    });
    const requests: ModelRequest[] = [];
    const provider: ModelProvider = {
      profile: { ...new FixtureProvider([]).profile, contextWindow: 16384 },
      async *stream(request) {
        requests.push(request);
        yield { type: "text", delta: "done" };
        yield { type: "finish", reason: "stop" };
      },
    };
    const compact = vi.fn(async () => {
      expect(requests).toHaveLength(0);
      return { calibrationFactor: 1, messages: [old, answer, latest, summary] };
    });
    const prepared: ModelMessage[][] = [];
    await runAgent({
      runId: createId("run"),
      messages: [old, answer, latest],
      tools: [],
      provider,
      dispatcher: {
        async dispatch() {
          return { ok: true };
        },
      },
      prepareMessages: async (messages) => {
        prepared.push(messages);
        return messages;
      },
      onContextOverflow: compact,
      async checkpoint() {},
    });
    expect(compact).toHaveBeenCalledOnce();
    expect(prepared[0]?.some((message) => message.content === answer.content)).toBe(true);
    expect(JSON.stringify(requests[0]?.messages)).toContain("conversation-summary");
    expect(JSON.stringify(requests[0]?.messages)).toContain(latest.content);
    expect(JSON.stringify(requests[0]?.messages)).not.toContain(answer.content);
  });

  it("allows one provider overflow repair after the initial soft-boundary compaction", async () => {
    const user = userMessage("文".repeat(10000));
    let attempt = 0;
    let repairs = 0;
    const provider: ModelProvider = {
      profile: { ...new FixtureProvider([]).profile, contextWindow: 16384 },
      async *stream() {
        if (attempt++ === 0)
          throw new ProviderStreamError("PROVIDER_ERROR", "maximum context length exceeded");
        yield { type: "text", delta: "done" };
        yield { type: "finish", reason: "stop" };
      },
    };
    const result = await runAgent({
      runId: createId("run"),
      messages: [user],
      tools: [],
      provider,
      dispatcher: {
        async dispatch() {
          return { ok: true };
        },
      },
      onContextOverflow: async () => {
        repairs++;
        return {
          calibrationFactor: 1,
          messages: [
            repairs === 1
              ? user
              : CanonicalMessageSchema.parse({ ...user, content: "shorter request" }),
          ],
        };
      },
      async checkpoint() {},
    });
    expect(result.status).toBe("completed");
    expect(repairs).toBe(2);
    expect(attempt).toBe(2);
  });

  it("reserves prepared current attachments and tools while excluding historical message fragments", async () => {
    const old = userMessage("old goal");
    const answer = CanonicalMessageSchema.parse({
      ...old,
      id: createId("message"),
      role: "assistant",
      content: "文".repeat(8000),
    });
    const latest = CanonicalMessageSchema.parse({
      ...old,
      id: createId("message"),
      content: "latest",
    });
    const summary = CanonicalMessageSchema.parse({
      ...old,
      id: createId("message"),
      role: "system",
      content: "Past results were verified.",
      contextSummary: {
        throughMessageId: answer.id,
        anchorUserId: latest.id,
        sourceLastMessageId: latest.id,
        mode: "super",
        historyProjectionBudget: 0,
        originalMessageCount: 2,
        estimatedTokens: 10,
      },
    });
    const compact = vi.fn(
      async (_estimate: number, _error: unknown, context: { fixedInputTokens: number }) => {
        expect(context.fixedInputTokens).toBe(2401);
        return { calibrationFactor: 1, messages: [old, answer, latest, summary] };
      },
    );
    const provider: ModelProvider = {
      profile: { ...new FixtureProvider([]).profile, contextWindow: 16384 },
      async *stream() {
        yield { type: "text", delta: "done" };
        yield { type: "finish", reason: "stop" };
      },
    };
    await runAgent({
      runId: createId("run"),
      messages: [old, answer, latest],
      tools: [],
      provider,
      dispatcher: {
        async dispatch() {
          return { ok: true };
        },
      },
      prepareMessages: async (messages) =>
        messages.map((message) => ({
          role: message.role,
          sourceMessageId: message.id,
          content:
            message.id === latest.id
              ? [
                  { type: "text" as const, text: "文".repeat(2000) },
                  { type: "image" as const, mediaType: "image/png", data: "fixture" },
                ]
              : message.content,
        })),
      onContextOverflow: compact,
      async checkpoint() {},
    });
    expect(compact).toHaveBeenCalledOnce();
  });

  it("records an empty response as an incomplete model result", async () => {
    const original = userMessage();
    const checkpoints: AgentCheckpoint[] = [];

    const result = await runAgent({
      runId: createId("run"),
      messages: [original],
      tools: [],
      provider: new FixtureProvider([[{ type: "finish", reason: "stop" }]]),
      dispatcher: {
        async dispatch() {
          return { ok: true };
        },
      },
      async checkpoint(checkpoint) {
        checkpoints.push(checkpoint);
      },
    });

    expect(result).toMatchObject({
      status: "incomplete-response",
      incompleteReason: "empty_response",
      turns: 1,
      toolCalls: 0,
    });
    expect(result.messages).toEqual([original]);
    expect(checkpoints.map(({ type }) => type)).toEqual(["model-request", "empty-response"]);
  });

  it.each([
    ["length", "truncated"],
    ["truncated", "truncated"],
    ["content_filter", "filtered"],
    ["filtered", "filtered"],
    ["vendor_stop", "unknown_finish"],
    ["stop", "invalid_tool_batch"],
  ])("preserves partial output and never dispatches tools for %s", async (reason, code) => {
    const original = userMessage();
    const checkpoints: AgentCheckpoint[] = [];
    const dispatch = vi.fn(async (_call: unknown) => ({ ok: true }));
    const result = await runAgent({
      maxOutputLimitRecoveries: 0,
      runId: createId("run"),
      messages: [original],
      tools: [snapshotTool],
      provider: new FixtureProvider([
        [
          { type: "text", delta: "部分答复" },
          {
            type: "tool-call",
            id: "call-1",
            name: "page_snapshot",
            arguments: { depth: 1 },
          },
          {
            type: "usage",
            inputTokens: 100,
            outputTokens: 10,
            totalTokens: 110,
            cacheReadTokens: 80,
            reasoningTokens: 3,
          },
          { type: "finish", reason },
        ],
      ]),
      dispatcher: { dispatch },
      async checkpoint(checkpoint) {
        checkpoints.push(checkpoint);
      },
    });

    expect(result).toMatchObject({ status: "incomplete-response", incompleteReason: code });
    expect(dispatch).not.toHaveBeenCalled();
    const assistant = result.messages.at(-1);
    expect(assistant).toMatchObject({
      role: "assistant",
      content: "部分答复",
      runOutcome: "error",
      incompleteReason: code,
      unexecutedToolCalls: [
        { id: "call-1", name: "page_snapshot", arguments: { depth: 1 }, executed: false },
      ],
      usage: {
        inputTotal: 100,
        inputUncached: 20,
        cacheRead: 80,
        outputTotal: 10,
        reasoning: 3,
        source: "provider",
      },
    });
    expect(assistant?.toolCalls).toBeUndefined();
    expect(checkpoints.at(-1)).toMatchObject({
      type: "notice",
      message: { kind: "notice", noticeLevel: "warn" },
    });
  });

  it("retains provider reasoning usage even when it exceeds the output token count", async () => {
    const result = await runAgent({
      runId: createId("run"),
      messages: [userMessage()],
      tools: [],
      provider: new FixtureProvider([
        [
          { type: "text", delta: "answer" },
          {
            type: "usage",
            inputTokens: 12,
            outputTokens: 2,
            totalTokens: 14,
            reasoningTokens: 8,
          },
          { type: "finish", reason: "stop" },
        ],
      ]),
      dispatcher: {
        async dispatch() {
          return { ok: true };
        },
      },
      async checkpoint() {},
    });

    expect(result.messages.at(-1)?.usage).toMatchObject({
      inputTotal: 12,
      outputTotal: 2,
      reasoning: 8,
      source: "provider",
    });
  });

  it("treats reasoning-only and unknown text completions as incomplete", async () => {
    for (const [events, code] of [
      [
        [
          { type: "reasoning", delta: "hidden reasoning" },
          { type: "finish", reason: "stop" },
        ],
        "reasoning_only",
      ],
      [
        [
          { type: "text", delta: "Maybe complete" },
          { type: "finish", reason: "unknown" },
        ],
        "unknown_finish",
      ],
    ] as const) {
      const result = await runAgent({
        runId: createId("run"),
        messages: [userMessage()],
        tools: [],
        provider: new FixtureProvider([events as unknown as ModelEvent[]]),
        dispatcher: {
          async dispatch() {
            return { ok: true };
          },
        },
        async checkpoint() {},
      });
      expect(result).toMatchObject({ status: "incomplete-response", incompleteReason: code });
    }
  });

  it("auto-recovers once from a mid-run reasoning-only turn after tool calls", async () => {
    const provider = new FixtureProvider([
      [
        { type: "tool-call", id: "snap-1", name: "page_snapshot", arguments: {} },
        { type: "finish", reason: "tool_calls" },
      ],
      [
        { type: "reasoning", delta: "thinking about the next step but forgot output" },
        { type: "finish", reason: "stop" },
      ],
      [
        { type: "text", delta: "Recovered and finished." },
        { type: "finish", reason: "stop" },
      ],
    ]);
    const result = await runAgent({
      runId: createId("run"),
      messages: [userMessage()],
      tools: [snapshotTool],
      provider,
      dispatcher: {
        async dispatch() {
          return { ok: true, observation: '{"url":"https://example.test/app"}' };
        },
      },
      async checkpoint() {},
    });
    expect(result).toMatchObject({ status: "completed", turns: 3, toolCalls: 1 });
    expect(provider.requests).toHaveLength(3);
    expect(
      provider.requests[2]?.messages.some(
        (m) =>
          m.role === "user" &&
          typeof m.content === "string" &&
          m.content.includes('source="reasoning-only-recovery"'),
      ),
    ).toBe(true);
  });

  it("rebuilds an output-free request after a provider context-window rejection", async () => {
    const first = userMessage("x".repeat(500));
    const latest = CanonicalMessageSchema.parse({
      ...first,
      id: createId("message"),
      content: "latest request",
      createdAt: 2,
      updatedAt: 2,
    });
    const requests: ModelRequest[] = [];
    let attempt = 0;
    let calibrationFactor = 1;
    const baseProfile = new FixtureProvider([]).profile;
    const provider: ModelProvider = {
      profile: { ...baseProfile, contextWindow: 1_000 },
      async *stream(request) {
        requests.push(request);
        if (attempt++ === 0) {
          throw new ProviderStreamError(
            "PROVIDER_ERROR",
            "Model provider returned HTTP 400: maximum context length exceeded",
          );
        }
        yield { type: "text", delta: "Recovered with a smaller request" };
        yield { type: "finish", reason: "stop" };
      },
    };
    const onContextOverflow = vi.fn((_estimatedTokens: number) => {
      calibrationFactor = 5;
      return calibrationFactor;
    });

    const result = await runAgent({
      runId: createId("run"),
      sessionId: "conversation-context-retry",
      messages: [first, latest],
      tools: [],
      provider,
      dispatcher: {
        async dispatch() {
          return { ok: true };
        },
      },
      getContextCalibrationFactor: () => calibrationFactor,
      onContextOverflow,
      async checkpoint() {},
    });

    expect(result.status).toBe("completed");
    expect(requests).toHaveLength(2);
    expect(requests.map(({ sessionId }) => sessionId)).toEqual([
      "conversation-context-retry",
      "conversation-context-retry",
    ]);
    expect(JSON.stringify(requests[0]?.messages)).toContain("x".repeat(500));
    expect(JSON.stringify(requests[1]?.messages)).not.toContain("x".repeat(500));
    expect(JSON.stringify(requests[1]?.messages)).toContain("latest request");
    expect(onContextOverflow).toHaveBeenCalledTimes(1);
  });

  it("treats whitespace-only content with reasoning as incomplete", async () => {
    const original = userMessage();
    const checkpoints: AgentCheckpoint[] = [];

    const result = await runAgent({
      runId: createId("run"),
      messages: [original],
      tools: [],
      provider: new FixtureProvider([
        [
          { type: "text", delta: " \n " },
          { type: "reasoning", delta: "\t" },
          { type: "finish", reason: "stop" },
        ],
      ]),
      dispatcher: {
        async dispatch() {
          return { ok: true };
        },
      },
      async checkpoint(checkpoint) {
        checkpoints.push(checkpoint);
      },
    });

    expect(result).toMatchObject({
      status: "incomplete-response",
      incompleteReason: "empty_response",
      turns: 1,
      toolCalls: 0,
    });
    expect(result.messages).toEqual([original]);
    expect(checkpoints.map(({ type }) => type)).toEqual(["model-request", "empty-response"]);
  });

  it("recovers rejected multimodal input within the same turn", async () => {
    const requests: ModelRequest[] = [];
    let attempt = 0;
    const provider: ModelProvider = {
      profile: new FixtureProvider([]).profile,
      async *stream(request) {
        requests.push(request);
        attempt += 1;
        if (attempt === 1) throw new Error("image input is not supported");
        yield { type: "text", delta: "Recovered" };
        yield { type: "finish", reason: "stop" };
      },
    };
    const recoveredMessage = CanonicalMessageSchema.parse({
      ...userMessage(),
      content: "[Attachment described: dashboard]",
      modelArtifactIds: [],
    });
    const recoverModelInput = vi.fn(async () => [recoveredMessage]);

    const result = await runAgent({
      runId: createId("run"),
      sessionId: "stable-image-recovery-session",
      messages: [userMessage()],
      tools: [],
      provider,
      dispatcher: {
        async dispatch() {
          return { ok: true };
        },
      },
      recoverModelInput,
      async checkpoint() {},
    });

    expect(result).toMatchObject({ status: "completed", turns: 1 });
    expect(requests).toHaveLength(2);
    expect(requests.map(({ sessionId }) => sessionId)).toEqual([
      "stable-image-recovery-session",
      "stable-image-recovery-session",
    ]);
    expect(requests[1]?.messages).toEqual([
      { ...recoveredMessage, sourceMessageId: recoveredMessage.id },
    ]);
    expect(recoverModelInput).toHaveBeenCalledWith(
      expect.any(Error),
      expect.any(Array),
      expect.objectContaining({ sessionId: "stable-image-recovery-session" }),
    );
  });

  it.each([1, 2])(
    "rejects recovered multimodal input above the calibrated hard budget (factor %s)",
    async (calibrationFactor) => {
      const original = userMessage("small image request");
      const recovered = CanonicalMessageSchema.parse({
        ...original,
        content: "中".repeat(1200 / calibrationFactor),
      });
      const fixture = new FixtureProvider([
        new Error("image input is not supported"),
        [
          { type: "text", delta: "must not be requested" },
          { type: "finish", reason: "stop" },
        ],
      ]);
      const provider: ModelProvider = {
        profile: { ...fixture.profile, contextWindow: 1000, maxOutputTokens: 100 },
        stream: fixture.stream.bind(fixture),
      };
      const checkpoints: AgentCheckpoint[] = [];
      const recoverModelInput = vi.fn(async () => [recovered]);
      await expect(
        runAgent({
          runId: createId("run"),
          messages: [original],
          tools: [],
          provider,
          dispatcher: {
            async dispatch() {
              return { ok: true };
            },
          },
          getContextCalibrationFactor: () => calibrationFactor,
          recoverModelInput,
          async checkpoint(checkpoint) {
            checkpoints.push(checkpoint);
          },
        }),
      ).rejects.toMatchObject({ providerCode: "context_window_fixed_overflow" });
      expect(recoverModelInput).toHaveBeenCalledOnce();
      expect(fixture.requests).toHaveLength(1);
      expect(checkpoints.filter(({ type }) => type === "model-request")).toHaveLength(1);
      expect(original.content).toBe("small image request");
    },
  );

  it("does not send an image recovery request after execution authority expires", async () => {
    const original = userMessage();
    const fixture = new FixtureProvider([
      new Error("image input is not supported"),
      [
        { type: "text", delta: "must not be requested" },
        { type: "finish", reason: "stop" },
      ],
    ]);
    let authorized = true;
    const recoverModelInput = vi.fn(async () => {
      await Promise.resolve();
      authorized = false;
      return [CanonicalMessageSchema.parse({ ...original, content: "[image removed]" })];
    });
    const checkpoints: AgentCheckpoint[] = [];
    await expect(
      runAgent({
        runId: createId("run"),
        messages: [original],
        tools: [],
        provider: fixture,
        dispatcher: {
          async dispatch() {
            return { ok: true };
          },
        },
        verifyAuthority: async () => authorized,
        recoverModelInput,
        async checkpoint(checkpoint) {
          checkpoints.push(checkpoint);
        },
      }),
    ).rejects.toThrow(/authority is no longer valid/u);
    expect(recoverModelInput).toHaveBeenCalledOnce();
    expect(fixture.requests).toHaveLength(1);
    expect(checkpoints.filter(({ type }) => type === "model-request")).toHaveLength(1);
  });

  it("does not loop when multimodal recovery retry also fails", async () => {
    const provider: ModelProvider = {
      profile: new FixtureProvider([]).profile,
      // biome-ignore lint/correctness/useYield: this provider exercises failure before the first stream event.
      async *stream() {
        throw new Error("image input is not supported");
      },
    };
    const recoverModelInput = vi.fn(async () => [
      CanonicalMessageSchema.parse({ ...userMessage(), content: "[image removed]" }),
    ]);

    await expect(
      runAgent({
        runId: createId("run"),
        messages: [userMessage()],
        tools: [],
        provider,
        dispatcher: {
          async dispatch() {
            return { ok: true };
          },
        },
        recoverModelInput,
        async checkpoint() {},
      }),
    ).rejects.toThrow("image input is not supported");
    expect(recoverModelInput).toHaveBeenCalledOnce();
  });

  it("identifies the latest user turn even when only historical messages contain images", async () => {
    const historical = CanonicalMessageSchema.parse({
      ...userMessage(),
      modelArtifactIds: [createId("artifact")],
    });
    const current = userMessage();
    const provider: ModelProvider = {
      profile: new FixtureProvider([]).profile,
      // biome-ignore lint/correctness/useYield: this provider exercises failure before the first stream event.
      async *stream() {
        throw new Error("image input failed");
      },
    };
    const recoverModelInput = vi.fn(async () => undefined);

    await expect(
      runAgent({
        runId: createId("run"),
        messages: [historical, current],
        tools: [],
        provider,
        dispatcher: {
          async dispatch() {
            return { ok: true };
          },
        },
        recoverModelInput,
        async checkpoint() {},
      }),
    ).rejects.toThrow("image input failed");

    expect(recoverModelInput).toHaveBeenCalledWith(
      expect.any(Error),
      expect.any(Array),
      expect.objectContaining({ currentMessageId: current.id }),
    );
  });

  it("does not let transient environment messages replace the persistent current user turn", async () => {
    const current = CanonicalMessageSchema.parse({
      ...userMessage(),
      modelArtifactIds: [createId("artifact")],
    });
    const environment = userMessage();
    const provider: ModelProvider = {
      profile: new FixtureProvider([]).profile,
      // biome-ignore lint/correctness/useYield: this provider exercises failure before the first stream event.
      async *stream() {
        throw new Error("image input failed");
      },
    };
    const recoverModelInput = vi.fn(async () => undefined);

    await expect(
      runAgent({
        runId: createId("run"),
        messages: [current],
        transientMessages: [environment],
        tools: [],
        provider,
        dispatcher: {
          async dispatch() {
            return { ok: true };
          },
        },
        recoverModelInput,
        async checkpoint() {},
      }),
    ).rejects.toThrow("image input failed");

    expect(recoverModelInput).toHaveBeenCalledWith(
      expect.any(Error),
      expect.any(Array),
      expect.objectContaining({ currentMessageId: current.id }),
    );
  });

  it("does not checkpoint a tool result after the run is aborted during dispatch", async () => {
    const controller = new AbortController();
    const provider = new FixtureProvider([
      [
        { type: "tool-call", id: "provider-call", name: "page_snapshot", arguments: {} },
        { type: "finish", reason: "tool_calls" },
      ],
    ]);
    const checkpoints: AgentCheckpoint[] = [];

    await expect(
      runAgent({
        runId: createId("run"),
        messages: [userMessage()],
        tools: [snapshotTool],
        provider,
        signal: controller.signal,
        dispatcher: {
          async dispatch() {
            controller.abort();
            return { ok: true, observation: "too late" };
          },
        },
        async checkpoint(checkpoint) {
          checkpoints.push(checkpoint);
        },
      }),
    ).rejects.toMatchObject({ name: "AbortError" });

    expect(checkpoints.map(({ type }) => type)).toEqual([
      "model-request",
      "assistant-stream",
      "assistant",
      "tool-planned",
    ]);
  });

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
      "model-request",
      "assistant-stream",
      "assistant",
      "tool-planned",
      "tool-result",
      "model-request",
      "assistant-stream",
      "assistant",
    ]);
    expect(result.status).toBe("completed");
  });

  it("runs explicitly parallel tool calls in bounded groups and commits results in call order", async () => {
    const provider = new FixtureProvider([
      [
        { type: "tool-call", id: "search-1", name: "web_search", arguments: { query: "one" } },
        { type: "tool-call", id: "search-2", name: "web_search", arguments: { query: "two" } },
        { type: "tool-call", id: "page-1", name: "page_snapshot", arguments: {} },
        { type: "tool-call", id: "search-3", name: "web_search", arguments: { query: "three" } },
        { type: "finish", reason: "tool_calls" },
      ],
      [
        { type: "text", delta: "Done" },
        { type: "finish", reason: "stop" },
      ],
    ]);
    const searchTool = ToolDefinitionSchema.parse({ ...snapshotTool, name: "web_search" });
    const batches: string[][] = [];
    const serialCalls: string[] = [];
    const checkpoints: AgentCheckpoint[] = [];

    const result = await runAgent({
      runId: createId("run"),
      messages: [userMessage()],
      tools: [searchTool, snapshotTool],
      provider,
      dispatcher: {
        async canDispatchBatch() {
          return true;
        },
        async dispatchBatch(calls) {
          batches.push(calls.map(({ name }) => name));
          return calls.map((call) => ({ ok: true, observation: call.idempotencyKey }));
        },
        async dispatch(call) {
          serialCalls.push(call.name);
          return { ok: true, observation: call.name };
        },
      },
      parallelToolNames: new Set(["web_search"]),
      maxParallelTools: 3,
      async checkpoint(checkpoint) {
        checkpoints.push(checkpoint);
      },
    });

    expect(result.status).toBe("completed");
    expect(batches).toEqual([["web_search", "web_search"]]);
    expect(serialCalls).toEqual(["page_snapshot", "web_search"]);
    expect(
      checkpoints
        .filter((checkpoint) => checkpoint.type === "tool-result")
        .map((checkpoint) => checkpoint.call.idempotencyKey),
    ).toEqual(["search-1", "search-2", "page-1", "search-3"]);
  });

  it("falls back to serial dispatch when batch preflight rejects concurrency", async () => {
    const provider = new FixtureProvider([
      [
        { type: "tool-call", id: "search-1", name: "web_search", arguments: { query: "one" } },
        { type: "tool-call", id: "search-2", name: "web_search", arguments: { query: "two" } },
        { type: "finish", reason: "tool_calls" },
      ],
      [
        { type: "text", delta: "Done" },
        { type: "finish", reason: "stop" },
      ],
    ]);
    const searchTool = ToolDefinitionSchema.parse({ ...snapshotTool, name: "web_search" });
    const order: string[] = [];

    await runAgent({
      runId: createId("run"),
      messages: [userMessage()],
      tools: [searchTool],
      provider,
      dispatcher: {
        async canDispatchBatch() {
          return false;
        },
        async dispatch() {
          order.push("dispatch");
          return { ok: true, observation: "result" };
        },
      },
      parallelToolNames: new Set(["web_search"]),
      async checkpoint(checkpoint) {
        if (checkpoint.type === "tool-planned") order.push("planned");
      },
    });

    expect(order).toEqual(["planned", "dispatch", "planned", "dispatch"]);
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

    const checkpoints: AgentCheckpoint[] = [];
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
      async checkpoint(checkpoint) {
        checkpoints.push(checkpoint);
      },
    });

    const projectedMessages = provider.requests[1]?.messages.slice(-2);
    expect(projectedMessages).toMatchObject([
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
        toolResult: {
          toolCallId: "provider-call-1",
          name: "page_snapshot",
          outputTrust: "page",
        },
      },
    ]);
    const toolMessage = projectedMessages?.[1];
    expect(toolMessage?.content).toBe('{"title":"Fixture"}');
    expect(toolMessage?.toolResult?.result).toBe('{"title":"Fixture"}');
    expect(checkpoints.find(({ type }) => type === "tool-result")).toMatchObject({
      message: { content: '{"title":"Fixture"}' },
    });
  });

  it("sends file results as bounded references while keeping the raw checkpoint", async () => {
    const provider = new FixtureProvider([
      [
        { type: "tool-call", id: "provider-call-1", name: "page_snapshot", arguments: {} },
        { type: "finish", reason: "tool_calls" },
      ],
      [
        { type: "text", delta: "File saved." },
        { type: "finish", reason: "stop" },
      ],
    ]);
    const preview = "A".repeat(2_000);
    const observation = JSON.stringify({
      ok: true,
      resultType: "file",
      filename: "report.txt",
      fileRef: "file_ref_1",
      revision: "revision_1",
      size: 4_096,
      preview,
      content: "full file body",
      previewDataUrl: "data:image/png;base64,full-image",
      file: { path: "outputs/report.txt", privateBody: "private metadata" },
    });
    const checkpoints: AgentCheckpoint[] = [];

    await runAgent({
      runId: createId("run"),
      messages: [userMessage()],
      tools: [snapshotTool],
      provider,
      dispatcher: {
        async dispatch() {
          return { ok: true, observation };
        },
      },
      async checkpoint(checkpoint) {
        checkpoints.push(checkpoint);
      },
    });

    const toolMessage = provider.requests[1]?.messages.at(-1);
    const rawProjected = String(toolMessage?.content ?? "");
    const projected = JSON.parse(rawProjected) as Record<string, unknown>;
    // 模型投影预览预算 6 KiB / 1500 tokens：2 KiB 落盘预览现在完整保留。
    expect(projected).toMatchObject({
      ok: true,
      resultType: "file",
      filename: "report.txt",
      fileRef: "file_ref_1",
      path: "outputs/report.txt",
      revision: "revision_1",
      bytes: 4_096,
      preview,
      previewTruncated: false,
    });
    expect(rawProjected).not.toContain("full file body");
    expect(rawProjected).not.toContain("data:image/png");
    expect(rawProjected).not.toContain("privateBody");
    expect(checkpoints.find(({ type }) => type === "tool-result")).toMatchObject({
      message: { content: observation },
    });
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

  it("refreshes one ephemeral status message before every provider request", async () => {
    const original = userMessage();
    const provider = new FixtureProvider([
      [
        { type: "tool-call", id: "provider-call-1", name: "page_snapshot", arguments: {} },
        { type: "finish", reason: "tool_calls" },
      ],
      [
        { type: "text", delta: "done" },
        { type: "finish", reason: "stop" },
      ],
    ]);
    const getAgentStatus = vi.fn(async ({ iteration }: { iteration: number }) => ({
      phase: "requesting",
      detail: `round ${iteration}`,
      pageContext: {
        title: `Page ${iteration}`,
        url: `https://example.test/round-${iteration}`,
      },
    }));

    await runAgent({
      runId: createId("run"),
      messages: [original],
      tools: [snapshotTool],
      provider,
      dispatcher: {
        async dispatch() {
          return { ok: true, observation: "snapshot" };
        },
      },
      getAgentStatus,
      async checkpoint() {},
    } as Parameters<typeof runAgent>[0] & { getAgentStatus: typeof getAgentStatus });

    expect(getAgentStatus).toHaveBeenCalledTimes(2);
    expect(provider.requests).toHaveLength(2);
    for (const request of provider.requests) {
      expect(
        request.messages.filter(({ content }) => {
          const text = String(content);
          return (
            text.includes("<system-reminder>") &&
            text.includes('<agent_status source="runtime" ephemeral="true">')
          );
        }),
      ).toHaveLength(1);
    }
    expect(provider.requests[0]?.messages.at(-1)?.content).toContain("round-1");
    expect(provider.requests[1]?.messages.at(-1)?.content).toContain("round-2");
    expect(provider.requests[1]?.messages.at(-1)?.content).not.toContain("当前阶段");
  });

  it("diffs page_context across turns and omits agent_status completely when unchanged", async () => {
    const provider = new FixtureProvider([
      [
        { type: "tool-call", id: "call_1", name: "page_snapshot", arguments: {} },
        { type: "finish", reason: "tool_calls" },
      ],
      [
        { type: "tool-call", id: "call_2", name: "page_snapshot", arguments: {} },
        { type: "finish", reason: "tool_calls" },
      ],
      [
        { type: "text", delta: "done" },
        { type: "finish", reason: "stop" },
      ],
    ]);
    const getAgentStatus = vi.fn(async ({ iteration }: { iteration: number }) => ({
      phase: "requesting",
      detail: `round ${iteration}`,
      pageContext: {
        title: iteration <= 2 ? "Same Page" : "New Page",
        url: iteration <= 2 ? "https://example.test/same" : "https://example.test/new",
      },
    }));

    await runAgent({
      runId: createId("run"),
      messages: [userMessage("inspect")],
      tools: [snapshotTool],
      provider,
      dispatcher: {
        async dispatch() {
          return { ok: true, observation: "ok" };
        },
      },
      getAgentStatus,
      async checkpoint() {},
    });

    expect(provider.requests).toHaveLength(3);
    // Turn 1: emits initial <page_context>
    expect(String(provider.requests[0]?.messages.at(-1)?.content)).toContain(
      "https://example.test/same",
    );
    // Turn 2: page_context unchanged -> <agent_status> omitted completely
    expect(
      provider.requests[1]?.messages.some((m) => String(m.content).includes("<agent_status")),
    ).toBe(false);
    // Turn 3: page_context changed -> re-emits new <page_context>
    expect(String(provider.requests[2]?.messages.at(-1)?.content)).toContain(
      "https://example.test/new",
    );
  });

  it("gates unchanged todo reminders to every 10 assistant turns", async () => {
    const rounds: ModelEvent[][] = [
      ...Array.from({ length: 11 }, (_, idx): ModelEvent[] => [
        { type: "tool-call", id: `call_${idx}`, name: "page_snapshot", arguments: {} },
        { type: "finish", reason: "tool_calls" },
      ]),
      [
        { type: "text", delta: "done" },
        { type: "finish", reason: "stop" },
      ],
      [
        { type: "text", delta: "done confirmed" },
        { type: "finish", reason: "stop" },
      ],
    ];
    const provider = new FixtureProvider(rounds);
    const stableNotebook = {
      revision: 1,
      taskCycleId: "cycle-cadence",
      todo: [{ id: "t1", text: "核对全部字段", status: "in_progress" as const }],
      updatedAt: 100,
    };

    await runAgent({
      runId: createId("run"),
      messages: [userMessage("检查")],
      tools: [snapshotTool],
      provider,
      dispatcher: {
        async dispatch() {
          return { ok: true, observation: "ok" };
        },
      },
      getAgentStatus: async () => ({
        notebook: stableNotebook,
        currentTaskCycleId: "cycle-cadence",
      }),
      async checkpoint() {},
    });

    const todoRounds = provider.requests
      .map((req, idx) =>
        req.messages.some(
          (m) =>
            String(m.content).includes("<agent_status") &&
            String(m.content).includes("核对全部字段"),
        )
          ? idx
          : -1,
      )
      .filter((idx) => idx >= 0);
    // Emitted on turn 0 (initial), suppressed for 10 silent turns (1..10), then re-emitted on turn 11
    expect(todoRounds).toEqual([0, 11]);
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
    expect(checkpoints).toEqual([
      expect.objectContaining({ type: "model-request" }),
      expect.objectContaining({
        type: "assistant-stream",
        message: expect.objectContaining({
          content: "partial secret",
          status: "streaming",
        }),
      }),
    ]);
    expect(checkpoints.some(({ type }) => type === "assistant")).toBe(false);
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

    const steers = provider.requests.flatMap(({ messages }) =>
      messages
        .map(({ content }) => parsePromptEnvelopeXml(String(content)))
        .filter((value) => value?.attrs.source === "user-steer"),
    );
    expect(steers.map((entry) => JSON.parse(entry!.payload).message)).toEqual([
      "补充一",
      "补充一",
      "补充二",
    ]);
    expect(steers.every((entry) => entry?.attrs.trust === "user")).toBe(true);
    expect(steers[0]).toMatchObject({
      tag: "duoflow_control",
      kind: "control",
      wrappedInSystemReminder: true,
      attrs: { source: "user-steer", trust: "user", ephemeral: "true" },
    });
    expect(JSON.parse(steers[0]!.payload)).toMatchObject({
      type: "steer",
      message: "补充一",
      instruction: "用户在任务中途插话，请立即以此为准调整当前任务方向并优先响应",
    });
  });

  it("carries a steering message's attachments into its checkpointed user turn", async () => {
    const steering = new SteeringQueue();
    const artifactId = createId("artifact");
    steering.push("结合截图检查", undefined, [artifactId]);
    const checkpoints: AgentCheckpoint[] = [];
    const provider = new FixtureProvider([
      [
        { type: "text", delta: "Done" },
        { type: "finish", reason: "stop" },
      ],
    ]);

    await runAgent({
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
      async checkpoint(checkpoint) {
        checkpoints.push(checkpoint);
      },
    });

    const steered = checkpoints.find(({ type }) => type === "steering");
    expect(steered).toMatchObject({
      message: { role: "user", content: "结合截图检查", artifactIds: [artifactId] },
    });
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
    const parsedLast = parsePromptEnvelopeXml(String(requests[1]?.messages.at(-1)?.content));
    expect(parsedLast).toMatchObject({
      tag: "duoflow_control",
      kind: "control",
      wrappedInSystemReminder: true,
      attrs: { source: "user-steer", trust: "user" },
    });
    expect(JSON.parse(parsedLast?.payload ?? "")).toMatchObject({
      type: "steer",
      message: "继续检查遗漏",
    });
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

  it("leaves no dangling assistant tool calls when the tool limit stops the run", async () => {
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
    expect(danglingToolCalls(result.messages)).toEqual([]);
    expect(result.messages.at(-1)).toMatchObject({
      role: "assistant",
      runOutcome: "limit",
      toolCallIds: [],
      unexecutedToolCalls: [{ name: "page_snapshot", executed: false }],
    });
    expect(result.messages.at(-1)?.toolCalls ?? []).toEqual([]);
  });

  it("never serializes an unpublished assistant tool call to an OpenAI-compatible provider", async () => {
    // Distinct ids: a repeated fixture id would let the executed call mask the dangling one.
    const limited = await runAgent({
      runId: createId("run"),
      messages: [userMessage()],
      tools: [snapshotTool],
      provider: new FixtureProvider([
        [
          { type: "tool-call", id: "executed-call", name: "page_snapshot", arguments: {} },
          { type: "finish", reason: "tool_calls" },
        ],
        [
          { type: "tool-call", id: "never-executed-call", name: "page_snapshot", arguments: {} },
          { type: "finish", reason: "tool_calls" },
        ],
      ]),
      dispatcher: {
        async dispatch() {
          return { ok: true, observation: "Page" };
        },
      },
      maxToolCalls: 1,
      async checkpoint() {},
    });
    expect(limited.status).toBe("tool-limit");

    const bodies: unknown[] = [];
    const fetch = vi.fn(async (_input: unknown, init?: { body?: unknown }) => {
      bodies.push(JSON.parse(String(init?.body)));
      return new Response(
        `data: ${JSON.stringify({
          choices: [{ delta: { content: "Stopped" }, finish_reason: "stop" }],
        })}\n\ndata: [DONE]\n\n`,
      );
    });
    const provider = new OpenAiCompatibleProvider(
      { ...new FixtureProvider([]).profile, apiKey: "fixture-only" },
      fetch,
    );

    const next = await runAgent({
      runId: createId("run"),
      messages: limited.messages,
      tools: [snapshotTool],
      provider,
      dispatcher: {
        async dispatch() {
          return { ok: true, observation: "Page" };
        },
      },
      maxToolCalls: 1,
      retry: { maxRetries: 0 },
      async checkpoint() {},
    });
    expect(next.status).toBe("completed");

    const messages = (bodies[0] as { messages: Array<Record<string, unknown>> }).messages;
    const answered = new Set(
      messages.flatMap((message) =>
        typeof message.tool_call_id === "string" ? [message.tool_call_id] : [],
      ),
    );
    const unanswered = messages.flatMap((message) =>
      Array.isArray(message.tool_calls)
        ? message.tool_calls.flatMap((call) =>
            typeof call === "object" &&
            call !== null &&
            "id" in call &&
            typeof call.id === "string" &&
            !answered.has(call.id)
              ? [call.id]
              : [],
          )
        : [],
    );
    expect(unanswered).toEqual([]);
  });

  it("projects away a legacy assistant call that never received a result", () => {
    const conversationId = createId("conversation");
    const base = { conversationId, createdAt: 1, updatedAt: 1 };
    const answeredCall = createId("tool");
    const danglingCall = createId("tool");
    const legacy = [
      CanonicalMessageSchema.parse({
        ...base,
        id: createId("message"),
        role: "user",
        content: "go",
      }),
      CanonicalMessageSchema.parse({
        ...base,
        id: createId("message"),
        role: "assistant",
        content: "running",
        toolCallIds: [answeredCall, danglingCall],
        toolCalls: [
          { id: answeredCall, name: "page_snapshot", arguments: {}, status: "planned" },
          { id: danglingCall, name: "page_snapshot", arguments: {}, status: "planned" },
        ],
      }),
      CanonicalMessageSchema.parse({
        ...base,
        id: createId("message"),
        role: "tool",
        content: "Page",
        toolCallIds: [answeredCall],
        toolResult: {
          toolCallId: answeredCall,
          name: "page_snapshot",
          result: "Page",
          outputTrust: "page",
        },
      }),
    ];

    const projected = projectToolMessages(legacy);
    expect(projected[1]?.toolCalls?.map((call) => call.id)).toEqual([answeredCall]);
    expect(projected[1]?.toolCallIds).toEqual([]);
    expect(danglingToolCalls(projected)).toEqual([]);
  });

  it("drops orphan tool results whose parent assistant tool calls were stripped on an incomplete turn", () => {
    const conversationId = createId("conversation");
    const strippedCall = "call-stripped-1";
    const transcript = [
      CanonicalMessageSchema.parse({
        id: createId("message"),
        conversationId,
        role: "user",
        content: "继续",
        createdAt: 1,
        updatedAt: 1,
      }),
      CanonicalMessageSchema.parse({
        id: createId("message"),
        conversationId,
        role: "assistant",
        content: "尝试按下 j",
        incompleteReason: "no_progress",
        toolCalls: [{ id: strippedCall, name: "press_key", arguments: { key: "j" } }],
        toolCallIds: [],
        createdAt: 2,
        updatedAt: 2,
      }),
      CanonicalMessageSchema.parse({
        id: createId("message"),
        conversationId,
        role: "tool",
        content: '{"ok":false}',
        toolCallIds: [],
        toolResult: {
          toolCallId: strippedCall,
          name: "press_key",
          result: '{"ok":false}',
          outputTrust: "page",
          status: "failed",
        },
        createdAt: 3,
        updatedAt: 3,
      }),
    ];

    const projected = projectToolMessages(transcript);
    expect(projected).toHaveLength(2);
    expect(projected[1]?.role).toBe("assistant");
    expect(projected[1]?.toolCalls).toBeUndefined();
    expect(projected.some((message) => message.role === "tool")).toBe(false);
  });

  it("reorders interleaved non-tool messages after matching tool results to preserve protocol adjacency", () => {
    const conversationId = createId("conversation");
    const transcript = [
      CanonicalMessageSchema.parse({
        id: createId("message"),
        conversationId,
        role: "user",
        content: "启动验证",
        createdAt: 1,
        updatedAt: 1,
      }),
      CanonicalMessageSchema.parse({
        id: createId("message"),
        conversationId,
        role: "assistant",
        content: "",
        toolCalls: [
          { id: "call_open_1", name: "open_tab", arguments: { url: "https://example.com" } },
          { id: "call_read_1", name: "get_page_text", arguments: {} },
        ],
        toolCallIds: [],
        createdAt: 2,
        updatedAt: 2,
      }),
      CanonicalMessageSchema.parse({
        id: createId("message"),
        conversationId,
        role: "user",
        content: "后台任务中止 · `studio.example.com`：任务标签页已被手动关闭",
        createdAt: 3,
        updatedAt: 3,
      }),
      CanonicalMessageSchema.parse({
        id: createId("message"),
        conversationId,
        role: "tool",
        content: '{"ok":true}',
        toolCallIds: [],
        toolResult: {
          toolCallId: "call_read_1",
          name: "get_page_text",
          result: '{"ok":true}',
          outputTrust: "page",
        },
        createdAt: 4,
        updatedAt: 4,
      }),
      CanonicalMessageSchema.parse({
        id: createId("message"),
        conversationId,
        role: "user",
        content: "用户中途补充要求",
        createdAt: 5,
        updatedAt: 5,
      }),
      CanonicalMessageSchema.parse({
        id: createId("message"),
        conversationId,
        role: "tool",
        content: '{"status":"completed"}',
        toolCallIds: [],
        toolResult: {
          toolCallId: "call_open_1",
          name: "open_tab",
          result: '{"status":"completed"}',
          outputTrust: "cross-tab",
        },
        createdAt: 6,
        updatedAt: 6,
      }),
      CanonicalMessageSchema.parse({
        id: createId("message"),
        conversationId,
        role: "assistant",
        content: "处理完成",
        createdAt: 7,
        updatedAt: 7,
      }),
    ];

    const projected = projectToolMessages(transcript);
    expect(projected.map((message) => message.role)).toEqual([
      "user",
      "assistant",
      "tool",
      "tool",
      "user",
      "user",
      "assistant",
    ]);
    // Relative completion order of parallel tool outputs is preserved (call_read_1 before call_open_1).
    expect(projected[2]?.toolResult?.toolCallId).toBe("call_read_1");
    expect(projected[3]?.toolResult?.toolCallId).toBe("call_open_1");
    expect(projected[4]?.content).toContain("后台任务中止");
    expect(projected[5]?.content).toBe("用户中途补充要求");
    expect(projected[6]?.content).toBe("处理完成");
  });

  it("allows more than 50 tool calls under the default run limit", async () => {
    const calls = Array.from({ length: 51 }, (_, index) => [
      { type: "tool-call" as const, id: `call-${index}`, name: "page_snapshot", arguments: {} },
      { type: "finish" as const, reason: "tool_calls" },
    ]);
    const provider = new FixtureProvider([
      ...calls,
      [
        { type: "text" as const, delta: "Completed" },
        { type: "finish" as const, reason: "stop" },
      ],
    ]);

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
      maxTurns: 60,
      async checkpoint() {},
    });

    expect(result.status).toBe("completed");
    expect(result.toolCalls).toBe(51);
  });

  it("retries a retryable provider failure before any model output", async () => {
    let attempts = 0;
    const sessionIds: Array<string | undefined> = [];
    const provider: ModelProvider = {
      profile: new FixtureProvider([]).profile,
      async *stream(request) {
        sessionIds.push(request.sessionId);
        attempts += 1;
        if (attempts === 1) {
          throw new ProviderStreamError("PROVIDER_ERROR", "temporary upstream failure", true);
        }
        yield { type: "text", delta: "Recovered" };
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
          return { ok: true };
        },
      },
      retry: { retryDelayMs: 0, onRetry: vi.fn() },
      sessionId: "conversation-stable",
      async checkpoint() {},
    });

    expect(result.status).toBe("completed");
    expect(attempts).toBe(2);
    expect(sessionIds).toEqual(["conversation-stable", "conversation-stable"]);
  });

  it("never replays a partially streamed turn", async () => {
    let attempts = 0;
    const provider: ModelProvider = {
      profile: new FixtureProvider([]).profile,
      async *stream() {
        attempts += 1;
        yield { type: "text", delta: "partial" };
        throw new ProviderStreamError("PROVIDER_ERROR", "stream disconnected", true);
      },
    };

    await expect(
      runAgent({
        runId: createId("run"),
        messages: [userMessage()],
        tools: [],
        provider,
        dispatcher: {
          async dispatch() {
            return { ok: true };
          },
        },
        retry: { retryDelayMs: 0 },
        async checkpoint() {},
      }),
    ).rejects.toThrow("stream disconnected");
    expect(attempts).toBe(1);
  });

  it("retries once on malformed provider JSON when only hidden reasoning/tool deltas arrived before failure", async () => {
    let attempts = 0;
    const provider: ModelProvider = {
      profile: new FixtureProvider([]).profile,
      async *stream() {
        attempts += 1;
        if (attempts === 1) {
          yield { type: "reasoning", delta: "checking results" };
          throw new ProviderStreamError(
            "PROVIDER_ERROR",
            "The model provider returned malformed JSON",
            true,
          );
        }
        yield { type: "text", delta: "Recovered cleanly." };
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
          return { ok: true };
        },
      },
      retry: { retryDelayMs: 0 },
      async checkpoint() {},
    });
    expect(result.status).toBe("completed");
    expect(attempts).toBe(2);
    expect(result.messages.at(-1)?.content).toBe("Recovered cleanly.");
  });

  it("retries once on malformed provider JSON even after tool-call-progress deltas arrived", async () => {
    let attempts = 0;
    const provider: ModelProvider = {
      profile: new FixtureProvider([]).profile,
      async *stream() {
        attempts += 1;
        if (attempts === 1) {
          yield { type: "tool-call-progress", id: "call_partial_1", name: "page_snapshot" };
          throw new ProviderStreamError(
            "PROVIDER_ERROR",
            "The model provider returned malformed JSON",
            true,
          );
        }
        yield { type: "text", delta: "Recovered from mid-tool malformed JSON." };
        yield { type: "finish", reason: "stop" };
      },
    };
    const result = await runAgent({
      runId: createId("run"),
      messages: [userMessage()],
      tools: [snapshotTool],
      provider,
      dispatcher: {
        async dispatch() {
          return { ok: true };
        },
      },
      retry: { retryDelayMs: 0 },
      async checkpoint() {},
    });
    expect(result.status).toBe("completed");
    expect(attempts).toBe(2);
    expect(result.messages.at(-1)?.content).toBe("Recovered from mid-tool malformed JSON.");
  });

  it("recovers once from a mid-run empty response after tool calls have already run", async () => {
    const provider = new FixtureProvider([
      [
        { type: "tool-call", id: "call_nav_1", name: "page_snapshot", arguments: {} },
        { type: "finish", reason: "tool_calls" },
      ],
      [{ type: "finish", reason: "stop" }],
      [
        { type: "text", delta: "Recovered after empty response." },
        { type: "finish", reason: "stop" },
      ],
    ]);
    const result = await runAgent({
      runId: createId("run"),
      messages: [userMessage("Check page")],
      tools: [snapshotTool],
      maxTurns: 10,
      provider,
      dispatcher: {
        async dispatch() {
          return { ok: true, observation: '{"url":"https://example.com"}' };
        },
      },
      async checkpoint() {},
    });
    expect(result.status).toBe("completed");
    expect(result.messages.at(-1)?.content).toBe("Recovered after empty response.");
  });

  it("retries once on a transient provider 502/api_error when only hidden reasoning deltas arrived before failure", async () => {
    let attempts = 0;
    const provider: ModelProvider = {
      profile: new FixtureProvider([]).profile,
      async *stream() {
        attempts += 1;
        if (attempts === 1) {
          yield { type: "reasoning", delta: "planning next filter step" };
          throw new ProviderStreamError(
            "PROVIDER_ERROR",
            "Provider stream error: api_error The model provider failed (code: 502).",
            true,
          );
        }
        yield { type: "text", delta: "Recovered after 502." };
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
          return { ok: true };
        },
      },
      retry: { retryDelayMs: 0 },
      async checkpoint() {},
    });
    expect(result.status).toBe("completed");
    expect(attempts).toBe(2);
    expect(result.messages.at(-1)?.content).toBe("Recovered after 502.");
  });

  it("does not trigger reload_loop during hub-and-spoke browsing across distinct detail pages", async () => {
    const navTool = ToolDefinitionSchema.parse({
      ...snapshotTool,
      name: "navigate",
      parameters: {
        type: "object",
        properties: { url: { type: "string" } },
        required: ["url"],
      },
    });
    const urls = [
      "https://example.com/list",
      "https://example.com/item/1",
      "https://example.com/list",
      "https://example.com/item/2",
      "https://example.com/list",
      "https://example.com/item/3",
      "https://example.com/list",
      "https://example.com/item/4",
      "https://example.com/list",
      "https://example.com/item/5",
      "https://example.com/list",
      "https://example.com/item/6",
    ];
    const provider = new FixtureProvider([
      ...urls.map((url, idx) => [
        { type: "tool-call" as const, id: `call_hub_${idx}`, name: "navigate", arguments: { url } },
        { type: "finish" as const, reason: "tool_calls" },
      ]),
      [
        { type: "text" as const, delta: "Checked all 6 candidates." },
        { type: "finish" as const, reason: "stop" },
      ],
    ]);

    const result = await runAgent({
      runId: createId("run"),
      messages: [userMessage("Check items from the list")],
      tools: [navTool],
      maxTurns: 20,
      provider,
      dispatcher: {
        async dispatch(call) {
          return { ok: true, observation: `已导航到 ${String(call.arguments.url)}` };
        },
      },
      async checkpoint() {},
    });

    expect(result.status).toBe("completed");
    expect(result.messages.at(-1)?.content).toBe("Checked all 6 candidates.");
  });

  it("still stops on a true 2-page bounce reload_loop when no new pages are visited", async () => {
    const navTool = ToolDefinitionSchema.parse({
      ...snapshotTool,
      name: "navigate",
      parameters: {
        type: "object",
        properties: { url: { type: "string" } },
        required: ["url"],
      },
    });
    const bounceTurns = Array.from({ length: 16 }, (_, idx) => {
      const url = idx % 2 === 0 ? "https://example.com/list" : "https://example.com/challenge";
      return [
        { type: "tool-call" as const, id: `call_b_${idx}`, name: "navigate", arguments: { url } },
        { type: "finish" as const, reason: "tool_calls" },
      ];
    });
    const provider = new FixtureProvider(bounceTurns);

    const result = await runAgent({
      runId: createId("run"),
      messages: [userMessage("Open list")],
      tools: [navTool],
      maxTurns: 20,
      provider,
      dispatcher: {
        async dispatch(call) {
          return { ok: true, observation: `已导航到 ${String(call.arguments.url)}` };
        },
      },
      async checkpoint() {},
    });

    expect(result.status).toBe("incomplete-response");
    expect(result.incompleteReason).toBe("no_progress");
  });

  it("switches to a tools-free delivery-only turn when wall-clock timeBudgetMs reaches the delivery threshold", async () => {
    const observedToolCounts: number[] = [];
    const observedBudgetNotices: boolean[] = [];
    let callIdx = 0;
    const provider: ModelProvider = {
      profile: new FixtureProvider([]).profile,
      async *stream(request) {
        callIdx += 1;
        observedToolCounts.push(request.tools.length);
        observedBudgetNotices.push(
          request.messages.some(
            (m) => typeof m.content === "string" && m.content.includes('source="budget-delivery"'),
          ),
        );
        if (callIdx === 1) {
          yield {
            type: "tool-call",
            id: "call_snap_1",
            name: "page_snapshot",
            arguments: {},
          };
          yield { type: "finish", reason: "tool_calls" };
          return;
        }
        yield {
          type: "text",
          delta: '{"task_type":"RETRIEVE","status":"SUCCESS","retrieved_data":["OK"]}',
        };
        yield { type: "finish", reason: "stop" };
      },
    };

    const result = await runAgent({
      runId: createId("run"),
      messages: [userMessage("Find data")],
      tools: [snapshotTool],
      maxTurns: 20,
      timeBudgetMs: 30,
      provider,
      dispatcher: {
        async dispatch() {
          await new Promise((r) => setTimeout(r, 35));
          return { ok: true, observation: '{"url":"https://example.com"}' };
        },
      },
      async checkpoint() {},
    });

    expect(result.status).toBe("completed");
    expect(observedToolCounts).toEqual([1, 0]);
    expect(observedBudgetNotices).toEqual([false, true]);
    expect(result.messages.at(-1)?.content).toContain('"status":"SUCCESS"');
  });

  it("retries an OpenAI-compatible role-only EOF before output", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          'data: {"choices":[{"delta":{"role":"assistant"},"finish_reason":null}]}\n\n',
          { status: 200, headers: { "content-type": "text/event-stream" } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          'data: {"choices":[{"delta":{"content":"Recovered"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
          { status: 200, headers: { "content-type": "text/event-stream" } },
        ),
      );
    const provider = new OpenAiCompatibleProvider(
      {
        id: "provider-openai-compatible",
        name: "OpenAI compatible",
        kind: "openai-compatible",
        baseUrl: "https://provider.example/v1",
        model: "test-model",
        apiKey: "test-key",
      },
      fetch,
    );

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
      retry: { maxRetries: 2, retryDelayMs: 0 },
      async checkpoint() {},
    });

    expect(result.status).toBe("completed");
    expect(result.messages.at(-1)?.content).toBe("Recovered");
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("wraps an exhausted retry failure instead of rewriting the shared error", async () => {
    const failure = Object.freeze(
      new ProviderStreamError("PROVIDER_ERROR", "upstream exploded", true, undefined, {
        status: 503,
        providerCode: "upstream_unavailable",
        provider: "fixture-provider",
        requestId: "fixture-request",
        providerDetails: { attempts: 2 },
      }),
    );
    const originalMessage = failure.message;
    const provider: ModelProvider = {
      profile: new FixtureProvider([]).profile,
      async *stream() {
        // Unreachable yield keeps this a generator while the retry loop only ever
        // observes the throw, matching a provider that dies before its first event.
        if (failure) throw failure;
        yield { type: "finish" as const, reason: "stop" };
      },
    };

    const rejection = await runAgent({
      runId: createId("run"),
      messages: [userMessage()],
      tools: [],
      provider,
      dispatcher: {
        async dispatch() {
          return { ok: true };
        },
      },
      retry: { maxRetries: 1, retryDelayMs: 0 },
      async checkpoint() {},
    }).catch((error: unknown) => error);

    expect(failure.message).toBe(originalMessage);
    expect(rejection).toBeInstanceOf(ProviderStreamError);
    expect((rejection as Error).message).toContain("已重试 1 次后仍失败");
    expect((rejection as Error).cause).toBe(failure);
    expect(rejection).toMatchObject({
      retryAttempts: 1,
      retryable: true,
      status: 503,
      providerCode: "upstream_unavailable",
      provider: "fixture-provider",
      requestId: "fixture-request",
      providerDetails: { attempts: 2 },
    });
  });

  it("does not replay OpenAI-compatible partial text after clean EOF", async () => {
    const fetch = vi.fn(
      async () =>
        new Response(
          'data: {"choices":[{"delta":{"content":"Partial"},"finish_reason":null}]}\n\n',
          { status: 200, headers: { "content-type": "text/event-stream" } },
        ),
    );
    const provider = new OpenAiCompatibleProvider(
      {
        id: "provider-openai-compatible",
        name: "OpenAI compatible",
        kind: "openai-compatible",
        baseUrl: "https://provider.example/v1",
        model: "test-model",
        apiKey: "test-key",
      },
      fetch,
    );

    await expect(
      runAgent({
        runId: createId("run"),
        messages: [userMessage()],
        tools: [],
        provider,
        dispatcher: {
          async dispatch() {
            return { ok: true };
          },
        },
        retry: { maxRetries: 2, retryDelayMs: 0 },
        async checkpoint() {},
      }),
    ).rejects.toMatchObject({
      providerCode: "gateway_stream_terminated",
      retryable: true,
      eventCount: 1,
      charCount: 7,
    });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("retries a pre-output timeout and aborts the timed-out provider attempt", async () => {
    let attempts = 0;
    const provider: ModelProvider = {
      profile: new FixtureProvider([]).profile,
      async *stream(_request, signal, _observeFrame, onResponseStarted) {
        attempts += 1;
        if (attempts === 1) {
          onResponseStarted?.();
          await new Promise<void>((_, reject) => {
            signal.addEventListener("abort", () => reject(signal.reason), { once: true });
          });
          return;
        }
        onResponseStarted?.();
        yield { type: "text", delta: "After timeout" };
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
          return { ok: true };
        },
      },
      retry: {
        responseStartTimeoutRetries: 2,
        firstOutputTimeoutMs: 10,
        streamIdleTimeoutMs: 10,
        retryDelayMs: 0,
        onRetry: vi.fn(),
      },
      async checkpoint() {},
    });

    expect(result.status).toBe("completed");
    expect(attempts).toBe(2);
  });

  it("permits two retries before the provider sends its first valid event", async () => {
    let attempts = 0;
    const provider: ModelProvider = {
      profile: new FixtureProvider([]).profile,
      async *stream(_request, signal, _observeFrame, onResponseStarted) {
        attempts += 1;
        if (attempts < 3) {
          await new Promise<void>((_resolve, reject) => {
            const abort = () => reject(signal.reason ?? new DOMException("aborted", "AbortError"));
            signal.addEventListener("abort", abort, { once: true });
            if (signal.aborted) abort();
          });
          return;
        }
        onResponseStarted?.();
        yield { type: "text", delta: "Recovered after response start timeout" };
        yield { type: "finish", reason: "stop" };
      },
    };
    const onRetry = vi.fn();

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
      retry: {
        maxRetries: 6,
        retryBudgetMs: 1_000,
        responseStartTimeoutMs: 10,
        responseStartTimeoutRetries: 2,
        firstOutputTimeoutMs: 20,
        streamIdleTimeoutMs: 20,
        preOutputTimeoutRetries: 1,
        retryDelayMs: 0,
        onRetry,
      },
      async checkpoint() {},
    });

    expect(result.status).toBe("completed");
    expect(attempts).toBe(3);
    expect(onRetry).toHaveBeenCalledTimes(2);
    expect(onRetry.mock.calls.map(([, , attempt, limit]) => [attempt, limit])).toEqual([
      [1, 2],
      [2, 2],
    ]);
    expect(
      onRetry.mock.calls.map(([error]) => (error as ProviderStreamError).timeoutPhase),
    ).toEqual(["response_start", "response_start"]);
  });

  it("limits the response-start timeout to the remaining retry budget", async () => {
    let attempts = 0;
    const provider: ModelProvider = {
      profile: new FixtureProvider([]).profile,
      async *stream(_request, signal) {
        attempts += 1;
        await new Promise<void>((_resolve, reject) => {
          const abort = () => reject(signal.reason ?? new DOMException("aborted", "AbortError"));
          signal.addEventListener("abort", abort, { once: true });
          if (signal.aborted) abort();
        });
      },
    };
    const startedAt = Date.now();

    await expect(
      runAgent({
        runId: createId("run"),
        messages: [userMessage()],
        tools: [],
        provider,
        dispatcher: {
          async dispatch() {
            return { ok: true };
          },
        },
        retry: {
          maxRetries: 2,
          retryBudgetMs: 80,
          responseStartTimeoutMs: 5_000,
          responseStartTimeoutRetries: 2,
          retryDelayMs: 0,
        },
        async checkpoint() {},
      }),
    ).rejects.toMatchObject({ timeoutPhase: "response_start" });

    expect(attempts).toBe(1);
    expect(Date.now() - startedAt).toBeLessThan(1_000);
  });

  it("stops after one retry for a DNS failure that a longer backoff cannot fix", async () => {
    const retryDetails: Array<{ attempt: number; limit: number }> = [];
    let attempts = 0;
    const provider: ModelProvider = {
      profile: new FixtureProvider([]).profile,
      // biome-ignore lint/correctness/useYield: this provider fails before its first stream event.
      async *stream() {
        attempts += 1;
        throw normalizeProviderError(
          new TypeError("Failed to fetch", {
            cause: new Error("getaddrinfo ENOTFOUND invalid.example"),
          }),
        );
      },
    };

    await expect(
      runAgent({
        runId: createId("run"),
        messages: [userMessage()],
        tools: [],
        provider,
        dispatcher: {
          async dispatch() {
            return { ok: true };
          },
        },
        retry: {
          maxRetries: 6,
          retryBudgetMs: 600_000,
          retryDelayMs: 0,
          onRetry: (error, _delay, attempt, limit) => {
            retryDetails.push({ attempt, limit });
            expect(error).toMatchObject({ failureKind: "dns" });
          },
        },
        async checkpoint() {},
      }),
    ).rejects.toMatchObject({ failureKind: "dns" });

    expect(attempts).toBe(2);
    expect(retryDetails).toEqual([{ attempt: 1, limit: 1 }]);
  });

  it("retries transient mid-run network failures with establishedTransportFailureRetries while keeping cold-start network fast-fail", async () => {
    const coldRetries: Array<{ attempt: number; limit: number }> = [];
    let coldAttempts = 0;
    const coldProvider: ModelProvider = {
      profile: new FixtureProvider([]).profile,
      // biome-ignore lint/correctness/useYield: cold-start failure before first stream event.
      async *stream() {
        coldAttempts += 1;
        throw normalizeProviderError(new TypeError("Failed to fetch"));
      },
    };
    await expect(
      runAgent({
        runId: createId("run"),
        messages: [userMessage()],
        tools: [],
        provider: coldProvider,
        dispatcher: {
          async dispatch() {
            return { ok: true };
          },
        },
        retry: {
          maxRetries: 3,
          retryBudgetMs: 60_000,
          transportFailureRetries: 1,
          establishedTransportFailureRetries: 3,
          retryDelayMs: 0,
          onRetry: (_error, _delay, attempt, limit) => {
            coldRetries.push({ attempt, limit });
          },
        },
        async checkpoint() {},
      }),
    ).rejects.toMatchObject({ failureKind: "network" });
    expect(coldAttempts).toBe(2);
    expect(coldRetries).toEqual([{ attempt: 1, limit: 1 }]);

    // Warm connection: turn 1 succeeds with a tool call, then turn 2 hits two transient network blips and recovers on attempt 3.
    const warmRetries: Array<{ attempt: number; limit: number }> = [];
    let warmStreamCalls = 0;
    const warmProvider: ModelProvider = {
      profile: new FixtureProvider([]).profile,
      async *stream() {
        warmStreamCalls += 1;
        if (warmStreamCalls === 1) {
          yield { type: "tool-call", id: "call-warm-1", name: "page_snapshot", arguments: {} };
          yield { type: "finish", reason: "tool_calls" };
          return;
        }
        if (warmStreamCalls === 2 || warmStreamCalls === 3) {
          throw normalizeProviderError(new TypeError("Failed to fetch"));
        }
        yield { type: "text", delta: "Recovered after transient network blips." };
        yield { type: "finish", reason: "stop" };
      },
    };
    const result = await runAgent({
      runId: createId("run"),
      messages: [userMessage()],
      tools: [snapshotTool],
      provider: warmProvider,
      dispatcher: {
        async dispatch() {
          return { ok: true, observation: '{"url":"https://example.com","nodes":[]}' };
        },
      },
      retry: {
        maxRetries: 3,
        retryBudgetMs: 60_000,
        transportFailureRetries: 1,
        establishedTransportFailureRetries: 3,
        retryDelayMs: 0,
        onRetry: (_error, _delay, attempt, limit) => {
          warmRetries.push({ attempt, limit });
        },
      },
      async checkpoint() {},
    });
    expect(result.status).toBe("completed");
    expect(result.messages.at(-1)?.content).toBe("Recovered after transient network blips.");
    expect(warmStreamCalls).toBe(4);
    expect(warmRetries).toEqual([
      { attempt: 1, limit: 3 },
      { attempt: 2, limit: 3 },
    ]);
  });

  it("retries response_start timeout when retry budget covers multiple attempts", async () => {
    let attempts = 0;
    const retries: Array<{ attempt: number; limit: number }> = [];
    const provider: ModelProvider = {
      profile: new FixtureProvider([]).profile,
      async *stream(_request, signal) {
        attempts += 1;
        if (attempts <= 2) {
          await new Promise<void>((_, reject) => {
            const abort = () => reject(signal.reason ?? new DOMException("aborted", "AbortError"));
            signal.addEventListener("abort", abort, { once: true });
            if (signal.aborted) abort();
          });
        }
        yield { type: "text", delta: "Recovered after response_start timeouts." };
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
          return { ok: true };
        },
      },
      retry: {
        maxRetries: 3,
        retryBudgetMs: 1_000,
        responseStartTimeoutMs: 40,
        responseStartTimeoutRetries: 2,
        retryDelayMs: 0,
        onRetry: (_error, _delay, attempt, limit) => {
          retries.push({ attempt, limit });
        },
      },
      async checkpoint() {},
    });
    expect(result.status).toBe("completed");
    expect(result.messages.at(-1)?.content).toBe("Recovered after response_start timeouts.");
    expect(attempts).toBe(3);
    expect(retries).toEqual([
      { attempt: 1, limit: 2 },
      { attempt: 2, limit: 2 },
    ]);
  });

  it("retries stream_idle timeout when only reasoning progressed before visible output or tools", async () => {
    let attempts = 0;
    const provider: ModelProvider = {
      profile: new FixtureProvider([]).profile,
      async *stream(_request, signal) {
        attempts += 1;
        if (attempts === 1) {
          yield { type: "reasoning", delta: "Thinking..." };
          await new Promise<void>((_, reject) => {
            const abort = () => reject(signal.reason ?? new DOMException("aborted", "AbortError"));
            signal.addEventListener("abort", abort, { once: true });
            if (signal.aborted) abort();
          });
        }
        yield { type: "text", delta: "Completed after reasoning stall." };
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
          return { ok: true };
        },
      },
      retry: {
        maxRetries: 2,
        retryBudgetMs: 1_000,
        streamIdleTimeoutMs: 40,
        preOutputTimeoutRetries: 2,
        retryDelayMs: 0,
      },
      async checkpoint() {},
    });
    expect(result.status).toBe("completed");
    expect(result.messages.at(-1)?.content).toBe("Completed after reasoning stall.");
    expect(attempts).toBe(2);
  });

  it("keeps the full retry budget for an HTTP 500 provider failure", async () => {
    const retryDetails: Array<{ attempt: number; limit: number }> = [];
    let attempts = 0;
    const provider: ModelProvider = {
      profile: new FixtureProvider([]).profile,
      // biome-ignore lint/correctness/useYield: this provider fails before its first stream event.
      async *stream() {
        attempts += 1;
        throw new ProviderStreamError(
          "PROVIDER_ERROR",
          "HTTP 500 upstream exploded",
          true,
          undefined,
          {
            status: 500,
          },
        );
      },
    };

    await expect(
      runAgent({
        runId: createId("run"),
        messages: [userMessage()],
        tools: [],
        provider,
        dispatcher: {
          async dispatch() {
            return { ok: true };
          },
        },
        retry: {
          maxRetries: 6,
          retryBudgetMs: 600_000,
          retryDelayMs: 0,
          onRetry: (_error, _delay, attempt, limit) => {
            retryDetails.push({ attempt, limit });
          },
        },
        async checkpoint() {},
      }),
    ).rejects.toMatchObject({ status: 500 });

    expect(attempts).toBe(7);
    expect(retryDetails.map(({ limit }) => limit)).toEqual([6, 6, 6, 6, 6, 6]);
  });

  it("uses Retry-After for 429 retries and reports the effective retry limit", async () => {
    const controller = new AbortController();
    let attempts = 0;
    const provider: ModelProvider = {
      profile: new FixtureProvider([]).profile,
      // biome-ignore lint/correctness/useYield: this provider fails before its first stream event.
      async *stream() {
        attempts += 1;
        throw new ProviderStreamError("PROVIDER_ERROR", "provider rate limited", true, undefined, {
          status: 429,
          retryAfterMs: 120_000,
        });
      },
    };
    const retryDetails: Array<{ delay: number; attempt: number; limit: number }> = [];

    await expect(
      runAgent({
        runId: createId("run"),
        messages: [userMessage()],
        tools: [],
        provider,
        dispatcher: {
          async dispatch() {
            return { ok: true };
          },
        },
        signal: controller.signal,
        retry: {
          maxRetries: 6,
          retryBudgetMs: 600_000,
          onRetry: (_error, delay, attempt, limit) => {
            retryDetails.push({ delay, attempt, limit });
            controller.abort(new DOMException("stopped", "AbortError"));
          },
        },
        async checkpoint() {},
      }),
    ).rejects.toMatchObject({ name: "AbortError" });

    expect(attempts).toBe(1);
    expect(retryDetails).toHaveLength(1);
    expect(retryDetails[0]?.delay).toBeGreaterThanOrEqual(120_000);
    expect(retryDetails[0]?.delay).toBeLessThanOrEqual(121_000);
    expect(retryDetails[0]).toMatchObject({ attempt: 1, limit: 6 });
  });

  it("does not announce a retry when Retry-After exhausts the remaining retry budget", async () => {
    let attempts = 0;
    const onRetry = vi.fn();
    const provider: ModelProvider = {
      profile: new FixtureProvider([]).profile,
      // biome-ignore lint/correctness/useYield: this provider fails before its first stream event.
      async *stream() {
        attempts += 1;
        throw new ProviderStreamError("PROVIDER_ERROR", "provider rate limited", true, undefined, {
          status: 429,
          retryAfterMs: 60_000,
        });
      },
    };

    await expect(
      runAgent({
        runId: createId("run"),
        messages: [userMessage()],
        tools: [],
        provider,
        dispatcher: {
          async dispatch() {
            return { ok: true };
          },
        },
        retry: { maxRetries: 6, retryBudgetMs: 60_000, onRetry },
        async checkpoint() {},
      }),
    ).rejects.toMatchObject({ retryAfterMs: 60_000 });

    expect(attempts).toBe(1);
    expect(onRetry).not.toHaveBeenCalled();
  });

  it("does not count usage metadata as first model output", async () => {
    let attempts = 0;
    const provider: ModelProvider = {
      profile: new FixtureProvider([]).profile,
      async *stream(_request, signal, _observeFrame, onResponseStarted) {
        attempts += 1;
        if (attempts === 1) {
          yield {
            type: "usage",
            inputTokens: 10,
            outputTokens: 0,
            totalTokens: 10,
          };
          await new Promise<void>((_resolve, reject) => {
            const abort = () => reject(signal.reason ?? new DOMException("aborted", "AbortError"));
            signal.addEventListener("abort", abort, { once: true });
            if (signal.aborted) abort();
          });
          return;
        }
        onResponseStarted?.();
        yield { type: "text", delta: "Recovered after usage-only response" };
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
          return { ok: true };
        },
      },
      retry: {
        maxRetries: 2,
        responseStartTimeoutRetries: 2,
        responseStartTimeoutMs: 20,
        firstOutputTimeoutMs: 20,
        streamIdleTimeoutMs: 20,
        preOutputTimeoutRetries: 0,
        retryDelayMs: 0,
      },
      async checkpoint() {},
    });

    expect(result.status).toBe("completed");
    expect(attempts).toBe(2);
    expect(
      result.messages.some((message) =>
        message.content.includes("Recovered after usage-only response"),
      ),
    ).toBe(true);
  });

  it("refreshes the stream idle deadline on output and never replays partial text", async () => {
    let attempts = 0;
    const provider: ModelProvider = {
      profile: new FixtureProvider([]).profile,
      async *stream(_request, signal, _observeFrame, onResponseStarted) {
        attempts += 1;
        onResponseStarted?.();
        yield { type: "text", delta: "first" };
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(resolve, 60);
          const abort = () => {
            clearTimeout(timer);
            reject(signal.reason ?? new DOMException("aborted", "AbortError"));
          };
          signal.addEventListener("abort", abort, { once: true });
          if (signal.aborted) abort();
        });
        yield { type: "text", delta: "second" };
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(resolve, 60);
          const abort = () => {
            clearTimeout(timer);
            reject(signal.reason ?? new DOMException("aborted", "AbortError"));
          };
          signal.addEventListener("abort", abort, { once: true });
          if (signal.aborted) abort();
        });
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
          return { ok: true };
        },
      },
      retry: {
        maxRetries: 1,
        firstOutputTimeoutMs: 500,
        streamIdleTimeoutMs: 100,
        preOutputTimeoutRetries: 1,
        retryDelayMs: 0,
      },
      async checkpoint() {},
    });

    expect(result.status).toBe("completed");
    expect(attempts).toBe(1);
    expect(result.messages.some((message) => message.content.includes("firstsecond"))).toBe(true);
  });

  it("preserves partial text and never dispatches or retries a tool batch ended by a native failure", async () => {
    const dispatch = vi.fn(async (_call: unknown) => ({ ok: true }));
    const fetch = vi.fn(
      async () =>
        new Response(
          [
            `data: ${JSON.stringify({ choices: [{ delta: { content: "partial answer" }, finish_reason: null }] })}`,
            `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: "failed-tool", function: { name: "page_snapshot", arguments: "{}" } }] }, finish_reason: null }] })}`,
            `data: ${JSON.stringify({ choices: [{ delta: {}, native_finish_reason: "network_error" }] })}`,
            "data: [DONE]",
            "",
          ].join("\n\n"),
        ),
    );
    const provider = new OpenAiCompatibleProvider(
      { ...new FixtureProvider([]).profile, apiKey: "fixture-only" },
      fetch,
    );
    const checkpoints: AgentCheckpoint[] = [];
    await expect(
      runAgent({
        runId: createId("run"),
        messages: [userMessage()],
        tools: [snapshotTool],
        provider,
        dispatcher: { dispatch },
        retry: { maxRetries: 3, retryDelayMs: 0 },
        async checkpoint(checkpoint) {
          checkpoints.push(structuredClone(checkpoint));
        },
      }),
    ).rejects.toMatchObject({ code: "PROVIDER_ERROR", retryable: true });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(dispatch).not.toHaveBeenCalled();
    expect(checkpoints).toContainEqual(
      expect.objectContaining({
        type: "assistant-stream",
        message: expect.objectContaining({ content: "partial answer" }),
      }),
    );
    expect(
      checkpoints.some(
        (checkpoint) => checkpoint.type === "tool-planned" || checkpoint.type === "tool-result",
      ),
    ).toBe(false);
  });

  it("stops an idle stream after partial output without starting another request", async () => {
    let attempts = 0;
    let attemptAborted = false;
    const provider: ModelProvider = {
      profile: new FixtureProvider([]).profile,
      async *stream(_request, signal, _observeFrame, onResponseStarted) {
        attempts += 1;
        onResponseStarted?.();
        yield { type: "text", delta: "partial" };
        await new Promise<void>((_resolve, reject) => {
          const abort = () => {
            attemptAborted = true;
            reject(signal.reason ?? new DOMException("aborted", "AbortError"));
          };
          signal.addEventListener("abort", abort, { once: true });
          if (signal.aborted) abort();
        });
      },
    };

    await expect(
      runAgent({
        runId: createId("run"),
        messages: [userMessage()],
        tools: [],
        provider,
        dispatcher: {
          async dispatch() {
            return { ok: true };
          },
        },
        retry: {
          maxRetries: 3,
          firstOutputTimeoutMs: 500,
          streamIdleTimeoutMs: 20,
          preOutputTimeoutRetries: 1,
          retryDelayMs: 0,
        },
        async checkpoint() {},
      }),
    ).rejects.toThrow("made no progress");

    expect(attempts).toBe(1);
    expect(attemptAborted).toBe(true);
  });

  it("cancels a retry backoff immediately when the run is stopped", async () => {
    const controller = new AbortController();
    let attempts = 0;
    const provider: ModelProvider = {
      profile: new FixtureProvider([]).profile,
      // biome-ignore lint/correctness/useYield: this provider exercises failure before the first stream event.
      async *stream() {
        attempts += 1;
        throw new ProviderStreamError("PROVIDER_ERROR", "temporary upstream failure", true);
      },
    };

    const pending = runAgent({
      runId: createId("run"),
      messages: [userMessage()],
      tools: [],
      provider,
      dispatcher: {
        async dispatch() {
          return { ok: true };
        },
      },
      signal: controller.signal,
      retry: {
        retryDelayMs: 60_000,
        onRetry: () => controller.abort(new DOMException("stopped", "AbortError")),
      },
      async checkpoint() {},
    });

    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(attempts).toBe(1);
  });

  it("returns a recoverable tool error with similar-tool suggestions when the model calls an unknown tool", async () => {
    const webSearch = ToolDefinitionSchema.parse({ ...snapshotTool, name: "web_search" });
    const webSearchBatch = ToolDefinitionSchema.parse({
      ...snapshotTool,
      name: "web_search_batch",
    });
    const dispatched: string[] = [];
    const provider = new FixtureProvider([
      [
        {
          type: "tool-call",
          id: "call_unknown_1",
          name: "web_search_query",
          arguments: { query: "ESP32-S3" },
        },
        { type: "finish", reason: "tool_calls" },
      ],
      [
        {
          type: "tool-call",
          id: "call_valid_2",
          name: "web_search",
          arguments: { query: "ESP32-S3" },
        },
        { type: "finish", reason: "tool_calls" },
      ],
      [
        { type: "text", delta: "已通过 web_search 完成检索。" },
        { type: "finish", reason: "completed" },
      ],
    ]);

    const result = await runAgent({
      runId: createId("run"),
      messages: [userMessage("搜索 ESP32-S3")],
      tools: [webSearch, webSearchBatch],
      provider,
      dispatcher: {
        async dispatch(call) {
          dispatched.push(call.name);
          return { ok: true, observation: "search result ok" };
        },
      },
      async checkpoint() {},
    });

    expect(result.status).toBe("completed");
    expect(dispatched).toEqual(["web_search"]);
    const toolMessages = result.messages.filter((m) => m.role === "tool");
    expect(toolMessages).toHaveLength(2);
    expect(toolMessages[0]?.toolResult).toMatchObject({
      toolCallId: "call_unknown_1",
      name: "web_search_query",
      status: "failed",
    });
    expect(toolMessages[0]?.content).toContain("web_search_query");
    expect(toolMessages[0]?.content).toContain("web_search");
    expect(toolMessages[1]?.toolResult).toMatchObject({
      toolCallId: "call_valid_2",
      name: "web_search",
      status: "completed",
    });
  });

  it("still dispatches valid tools in the same turn when paired with an unknown tool call", async () => {
    const webSearch = ToolDefinitionSchema.parse({ ...snapshotTool, name: "web_search" });
    const dispatched: string[] = [];
    const provider = new FixtureProvider([
      [
        {
          type: "tool-call",
          id: "call_unknown_mix",
          name: "web_search_query",
          arguments: { query: "a" },
        },
        {
          type: "tool-call",
          id: "call_valid_mix",
          name: "web_search",
          arguments: { query: "b" },
        },
        { type: "finish", reason: "tool_calls" },
      ],
      [
        { type: "text", delta: "done" },
        { type: "finish", reason: "completed" },
      ],
    ]);

    const result = await runAgent({
      runId: createId("run"),
      messages: [userMessage("test mix")],
      tools: [webSearch],
      provider,
      dispatcher: {
        async dispatch(call) {
          dispatched.push(call.name);
          return { ok: true, observation: "ok" };
        },
      },
      async checkpoint() {},
    });

    expect(result.status).toBe("completed");
    expect(dispatched).toEqual(["web_search"]);
    const toolMessages = result.messages.filter((m) => m.role === "tool");
    expect(toolMessages.map((m) => m.toolResult?.status)).toEqual(["failed", "completed"]);
  });

  it("stops with an error after 3 consecutive turns where every tool call is unknown", async () => {
    const webSearch = ToolDefinitionSchema.parse({ ...snapshotTool, name: "web_search" });
    const checkpoints: string[] = [];
    const provider = new FixtureProvider([
      [
        { type: "tool-call", id: "call_u1", name: "ghost_tool_1", arguments: {} },
        { type: "finish", reason: "tool_calls" },
      ],
      [
        { type: "tool-call", id: "call_u2", name: "ghost_tool_2", arguments: {} },
        { type: "finish", reason: "tool_calls" },
      ],
      [
        { type: "tool-call", id: "call_u3", name: "ghost_tool_3", arguments: {} },
        { type: "finish", reason: "tool_calls" },
      ],
    ]);

    await expect(
      runAgent({
        runId: createId("run"),
        messages: [userMessage("loop")],
        tools: [webSearch],
        provider,
        dispatcher: {
          async dispatch() {
            throw new Error("should not dispatch unknown tools");
          },
        },
        async checkpoint(event) {
          if (event.type === "tool-result") {
            checkpoints.push(event.call.name);
          }
        },
      }),
    ).rejects.toThrow("Model requested an unknown tool: ghost_tool_3");

    expect(checkpoints).toEqual(["ghost_tool_1", "ghost_tool_2", "ghost_tool_3"]);
  });

  it("refreshes tail transientMessages returned by afterToolRound without mutating prefix history", async () => {
    const provider = new FixtureProvider([
      [
        { type: "tool-call", id: "call_nav", name: "page_snapshot", arguments: {} },
        { type: "finish", reason: "tool_calls" },
      ],
      [
        { type: "text", delta: "done" },
        { type: "finish", reason: "stop" },
      ],
    ]);
    const initialUser = userMessage("check site");
    const initialTransient = userMessage('<wa_context source="memory-recall">site-a</wa_context>');
    const refreshedTransient = userMessage(
      '<wa_context source="memory-recall">site-b</wa_context>',
    );

    const result = await runAgent({
      runId: createId("run"),
      messages: [initialUser],
      transientMessages: [initialTransient],
      tools: [snapshotTool],
      provider,
      dispatcher: {
        async dispatch() {
          return { ok: true, observation: "navigated to site-b" };
        },
      },
      async afterToolRound() {
        return { transientMessages: [refreshedTransient] };
      },
      async checkpoint() {},
    });

    expect(result.status).toBe("completed");
    expect(provider.requests).toHaveLength(2);
    expect(provider.requests[0]?.messages.at(-1)?.content).toContain("site-a");
    expect(provider.requests[1]?.messages.at(-1)?.content).toContain("site-b");
    expect(
      provider.requests[1]?.messages.some(
        (m) => typeof m.content === "string" && m.content.includes("site-a"),
      ),
    ).toBe(false);
    // Transient messages must never be persisted into the returned transcript
    expect(result.messages.some((m) => m.content.includes("memory-recall"))).toBe(false);
  });
});
