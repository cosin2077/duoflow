import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

async function loadDiagnostics() {
  const mod = await import(
    new URL("../../assets/console/traj-diagnostics.js", import.meta.url).href
  );
  return mod as {
    buildToolLookup: (doc: unknown) => Map<string, unknown>;
    buildWaterfallData: (doc: unknown) => unknown[];
    buildContextTrendData: (doc: unknown) => { steps: unknown[]; maxInput: number };
    extractDialogueMessages: (
      messages: unknown[],
      runs?: unknown[],
    ) => Array<{ m: Record<string, unknown>; i: number; displayIndex: number }>;
    projectLatestPayloadForDisplay: (
      doc: unknown,
      options?: { hideSystem?: boolean; hideTools?: boolean },
    ) => {
      context: {
        callPosition: number | null;
        totalCalls: number;
        model: string;
        incomplete: boolean;
        usage: { inputTokens: number; cacheReadTokens: number; hasData: boolean };
      };
      hideSystem: boolean;
      hideTools: boolean;
      displayBody: Record<string, unknown>;
      messageField: string | null;
      totalMessages: number;
      visibleMessages: number;
      hiddenSystemMessages: number;
      systemSummary: {
        present: boolean;
        count: number;
        chars: number;
        hash: string;
        entries: Array<{ source: string; chars: number; value: unknown }>;
      };
      toolsSummary: {
        present: boolean;
        count: number;
        chars: number;
        hash: string;
        names: string[];
        tools: unknown;
      };
    } | null;
  };
}

test("projectLatestPayloadForDisplay returns null for legacy trajectories without latestRequestPayload", async () => {
  const { projectLatestPayloadForDisplay } = await loadDiagnostics();
  assert.equal(projectLatestPayloadForDisplay({ runs: [] }), null);
  assert.equal(
    projectLatestPayloadForDisplay({ runs: [], latestRequestPayload: { body: null } }),
    null,
  );
});

test("projectLatestPayloadForDisplay handles OpenAI Chat messages, hides/restores system & $ref tools without mutating source", async () => {
  const { projectLatestPayloadForDisplay } = await loadDiagnostics();
  const rawTools = [
    { type: "function", function: { name: "page_snapshot", parameters: {} } },
    { type: "function", function: { name: "click", parameters: {} } },
  ];
  const doc = {
    contextDefinitions: {
      systemPrompts: {
        sys_abc: { hash: "sys_abc", chars: 20, text: "System prompt body" },
      },
      toolDefinitions: {
        tools_xyz: {
          hash: "tools_xyz",
          count: 2,
          chars: JSON.stringify(rawTools).length,
          names: ["page_snapshot", "click"],
          tools: rawTools,
        },
      },
    },
    runs: [
      {
        runId: "run-1",
        calls: [
          {
            requestId: "req-1",
            ordinal: 1,
            model: "dsv4",
            response: { usage: { inputTokens: 10_000, outputTokens: 200, cacheReadTokens: 0 } },
          },
          {
            requestId: "req-2",
            ordinal: 2,
            model: "dsv4",
            systemPromptHash: "sys_abc",
            toolDefinitionsHash: "tools_xyz",
            response: {
              usage: { inputTokens: 123_378, outputTokens: 500, cacheReadTokens: 110_000 },
            },
          },
        ],
      },
    ],
    latestRequestPayload: {
      runId: "run-1",
      requestId: "req-2",
      callOrdinal: 2,
      model: "dsv4",
      capturedAt: 1_764_000_020_000,
      incomplete: false,
      systemPromptHash: "sys_abc",
      toolDefinitionsHash: "tools_xyz",
      body: {
        model: "dsv4",
        tools: {
          $ref: "contextDefinitions.toolDefinitions",
          hash: "tools_xyz",
          count: 2,
          chars: JSON.stringify(rawTools).length,
        },
        messages: [
          { role: "system", content: "Stable system prefix" },
          { role: "developer", content: "Dynamic memory tail" },
          { role: "user", content: "Turn 1 user" },
          { role: "assistant", content: "Turn 1 assistant" },
          { role: "tool", name: "page_snapshot", content: '{"ok":true}' },
        ],
      },
    },
  };

  const hidden = projectLatestPayloadForDisplay(doc, { hideSystem: true, hideTools: true });
  assert.ok(hidden);
  assert.equal(hidden.context.callPosition, 2);
  assert.equal(hidden.context.totalCalls, 2);
  assert.equal(hidden.context.usage.inputTokens, 123_378);
  assert.equal(hidden.context.usage.cacheReadTokens, 110_000);
  assert.equal(hidden.messageField, "messages");
  assert.equal(hidden.totalMessages, 5);
  assert.equal(hidden.visibleMessages, 3);
  assert.equal(hidden.hiddenSystemMessages, 2);
  assert.equal("tools" in hidden.displayBody, false);
  assert.equal((hidden.displayBody.messages as unknown[]).length, 3);
  assert.equal(hidden.systemSummary.present, true);
  assert.equal(hidden.systemSummary.count, 2);
  assert.equal(hidden.toolsSummary.present, true);
  assert.equal(hidden.toolsSummary.count, 2);
  assert.deepEqual(hidden.toolsSummary.names, ["page_snapshot", "click"]);

  // Source doc must remain untouched
  assert.equal(doc.latestRequestPayload.body.messages.length, 5);
  assert.ok(doc.latestRequestPayload.body.tools);

  const shown = projectLatestPayloadForDisplay(doc, { hideSystem: false, hideTools: false });
  assert.ok(shown);
  assert.equal((shown.displayBody.messages as unknown[]).length, 5);
  assert.deepEqual(shown.displayBody.tools, rawTools);
});

test("projectLatestPayloadForDisplay hides top-level system fields across OpenAI Responses, Anthropic, and Gemini", async () => {
  const { projectLatestPayloadForDisplay } = await loadDiagnostics();

  // OpenAI Responses
  const responsesDoc = {
    runs: [],
    latestRequestPayload: {
      runId: "r1",
      requestId: "q1",
      callOrdinal: 1,
      model: "gpt-5",
      capturedAt: 1000,
      incomplete: false,
      body: {
        model: "gpt-5",
        instructions: "Top-level instructions",
        input: [
          { role: "developer", content: "Dev note" },
          { role: "user", content: "Hello" },
        ],
        tools: [{ type: "function", name: "search" }],
      },
    },
  };
  const respView = projectLatestPayloadForDisplay(responsesDoc, {
    hideSystem: true,
    hideTools: true,
  });
  assert.ok(respView);
  assert.equal("instructions" in respView.displayBody, false);
  assert.equal("tools" in respView.displayBody, false);
  assert.equal((respView.displayBody.input as unknown[]).length, 1);
  assert.equal(respView.systemSummary.count, 2);
  assert.equal(respView.toolsSummary.count, 1);

  // Anthropic
  const anthropicDoc = {
    runs: [],
    latestRequestPayload: {
      runId: "r2",
      requestId: "q2",
      callOrdinal: 1,
      model: "claude-sonnet",
      capturedAt: 2000,
      incomplete: false,
      body: {
        model: "claude-sonnet",
        system: [{ type: "text", text: "Claude system", cache_control: { type: "ephemeral" } }],
        messages: [{ role: "user", content: "Hi Claude" }],
      },
    },
  };
  const anthHidden = projectLatestPayloadForDisplay(anthropicDoc, {
    hideSystem: true,
    hideTools: true,
  });
  assert.ok(anthHidden);
  assert.equal("system" in anthHidden.displayBody, false);
  assert.equal(anthHidden.systemSummary.count, 1);
  const anthShown = projectLatestPayloadForDisplay(anthropicDoc, {
    hideSystem: false,
    hideTools: false,
  });
  assert.ok(anthShown);
  assert.deepEqual(anthShown.displayBody.system, anthropicDoc.latestRequestPayload.body.system);

  // Gemini
  const geminiDoc = {
    runs: [],
    latestRequestPayload: {
      runId: "r3",
      requestId: "q3",
      callOrdinal: 1,
      model: "gemini-2.5-pro",
      capturedAt: 3000,
      incomplete: false,
      body: {
        systemInstruction: { parts: [{ text: "Gemini system instruction" }] },
        contents: [{ role: "user", parts: [{ text: "Hi Gemini" }] }],
      },
    },
  };
  const gemHidden = projectLatestPayloadForDisplay(geminiDoc, {
    hideSystem: true,
    hideTools: true,
  });
  assert.ok(gemHidden);
  assert.equal("systemInstruction" in gemHidden.displayBody, false);
  assert.equal(gemHidden.messageField, "contents");
  assert.equal(gemHidden.visibleMessages, 1);
  assert.equal(gemHidden.systemSummary.count, 1);
});

test("diagnostics builders memoize per trajectory document object", async () => {
  const { buildToolLookup, buildWaterfallData, buildContextTrendData } = await loadDiagnostics();
  const doc = {
    runs: [
      {
        runId: "run_memo_1",
        outcome: "completed",
        startedAt: 1000,
        endedAt: 2500,
        durationMs: 1500,
        calls: [
          {
            ordinal: 1,
            model: "dsv4",
            startedAt: 1050,
            endedAt: 1800,
            durationMs: 750,
            response: {
              usage: { inputTokens: 1000, outputTokens: 200, cacheReadTokens: 600 },
            },
          },
        ],
        tools: [
          {
            callId: "call_memo_1",
            name: "page_snapshot",
            startedAt: 1850,
            endedAt: 2200,
            durationMs: 350,
          },
        ],
      },
    ],
  };

  const lookup1 = buildToolLookup(doc);
  const lookup2 = buildToolLookup(doc);
  assert.strictEqual(lookup1, lookup2);
  assert.equal(lookup1.has("call_memo_1"), true);

  const wf1 = buildWaterfallData(doc);
  const wf2 = buildWaterfallData(doc);
  assert.strictEqual(wf1, wf2);
  assert.equal(wf1.length, 1);

  const trend1 = buildContextTrendData(doc);
  const trend2 = buildContextTrendData(doc);
  assert.strictEqual(trend1, trend2);
  assert.equal(trend1.steps.length, 1);
});

test("extractDialogueMessages keeps user prompts, agent replies, and agent reasoning while excluding tool/system/empty shells", async () => {
  const { extractDialogueMessages } = await loadDiagnostics();
  const messages = [
    { role: "user", content: "帮我查一下打回原因" },
    { role: "assistant", content: "", toolCalls: [{ id: "tc1", name: "page_snapshot" }] },
    { role: "tool", content: '{"ok":true}' },
    {
      role: "assistant",
      content: "",
      reasoning: "先看一下页面里的退回通知区域",
      toolCalls: [{ id: "tc1b", name: "read_page" }],
    },
    { role: "tool", content: '{"text":"通知"}' },
    {
      role: "assistant",
      content: "先看下通知，再核实一下链接",
      reasoning: "通知里附带了审核链接，需要核实",
      toolCalls: [{ id: "tc2", name: "fetch_url" }],
    },
    { role: "tool", content: '{"status":200}' },
    {
      role: "assistant",
      content: "查清楚了，原因是标题重复。",
      reasoning: "两条记录标题完全一致",
    },
    { role: "system", content: "Context compaction summary", contextSummary: "summary" },
    { role: "user", content: '<wa_control source="page-transition">nav</wa_control>' },
    { role: "user", content: '<duoflow_control source="nav">sync</duoflow_control>' },
    // Interrupted turn: reasoning + progress replies even without a final tool-less message
    { role: "user", content: "继续搜索一下同类文章" },
    {
      role: "assistant",
      content: "先搜第一批",
      toolCalls: [{ id: "tc3", name: "web_search" }],
    },
    { role: "tool", content: '{"error":"rate limit"}' },
    {
      role: "assistant",
      content: "主引擎限流，换用备用检索源。",
      toolCalls: [{ id: "tc4", name: "fetch_url" }],
    },
    { role: "tool", content: '{"items":[]}' },
  ];

  const dialogue = extractDialogueMessages(messages);
  assert.deepEqual(
    dialogue.map((item) => ({
      role: item.m.role,
      content: item.m.content,
      reasoning: item.m.reasoning ?? "",
      i: item.i,
      displayIndex: item.displayIndex,
    })),
    [
      { role: "user", content: "帮我查一下打回原因", reasoning: "", i: 0, displayIndex: 1 },
      {
        role: "assistant",
        content: "",
        reasoning: "先看一下页面里的退回通知区域",
        i: 3,
        displayIndex: 2,
      },
      {
        role: "assistant",
        content: "先看下通知，再核实一下链接",
        reasoning: "通知里附带了审核链接，需要核实",
        i: 5,
        displayIndex: 3,
      },
      {
        role: "assistant",
        content: "查清楚了，原因是标题重复。",
        reasoning: "两条记录标题完全一致",
        i: 7,
        displayIndex: 4,
      },
      { role: "user", content: "继续搜索一下同类文章", reasoning: "", i: 11, displayIndex: 5 },
      { role: "assistant", content: "先搜第一批", reasoning: "", i: 12, displayIndex: 6 },
      {
        role: "assistant",
        content: "主引擎限流，换用备用检索源。",
        reasoning: "",
        i: 14,
        displayIndex: 7,
      },
    ],
  );
});

test("extractDialogueMessages falls back to runs calls response text and reasoning when assistant messages are missing", async () => {
  const { extractDialogueMessages } = await loadDiagnostics();
  const messages = [
    { role: "user", content: "继续", createdAt: 1000 },
    { role: "user", content: "继续", createdAt: 5000 },
  ];
  const runs = [
    {
      runId: "run_1",
      input: { prompt: "继续" },
      startedAt: 1050,
      outcome: "cancelled",
      calls: [
        {
          ordinal: 1,
          startedAt: 1100,
          endedAt: 1800,
          response: {
            reasoning: "第一轮正在检查页面结构",
            text: "",
          },
        },
      ],
    },
    {
      runId: "run_2",
      input: { prompt: "继续" },
      startedAt: 5050,
      outcome: "completed",
      calls: [
        {
          ordinal: 1,
          startedAt: 5100,
          endedAt: 5900,
          response: {
            reasoning: "第二轮已经拿到所需数据",
            text: "处理完成，共找到 3 条记录。",
          },
        },
      ],
    },
  ];

  const dialogue = extractDialogueMessages(messages, runs);
  assert.deepEqual(
    dialogue.map((item) => ({
      role: item.m.role,
      content: item.m.content,
      reasoning: item.m.reasoning ?? "",
      runOutcome: item.m.runOutcome ?? "",
      displayIndex: item.displayIndex,
    })),
    [
      { role: "user", content: "继续", reasoning: "", runOutcome: "", displayIndex: 1 },
      {
        role: "assistant",
        content: "",
        reasoning: "第一轮正在检查页面结构",
        runOutcome: "cancelled",
        displayIndex: 2,
      },
      { role: "user", content: "继续", reasoning: "", runOutcome: "", displayIndex: 3 },
      {
        role: "assistant",
        content: "处理完成，共找到 3 条记录。",
        reasoning: "第二轮已经拿到所需数据",
        runOutcome: "",
        displayIndex: 4,
      },
    ],
  );

  // Also works when messages is completely empty (e.g. legacy v1 trajectory with runs only)
  const runsOnly = extractDialogueMessages([], runs);
  assert.deepEqual(
    runsOnly.map((item) => [item.m.role, item.m.content, item.m.reasoning ?? ""]),
    [
      ["user", "继续", ""],
      ["assistant", "", "第一轮正在检查页面结构"],
      ["user", "继续", ""],
      ["assistant", "处理完成，共找到 3 条记录。", "第二轮已经拿到所需数据"],
    ],
  );
});

test("view-trajectories renders reasoning in dialogue-only mode and passes runs to extractDialogueMessages", () => {
  const source = readFileSync(
    new URL("../../assets/console/view-trajectories.js", import.meta.url),
    "utf8",
  );
  assert.match(source, /extractDialogueMessages\(messages,\s*runs\)/);
  assert.match(source, /defaultOpen:\s*dialogueOnly/);
  assert.match(source, /\$\{dialogueOnly \? reasoningHtml : ""\}/);
  assert.doesNotMatch(source, /!dialogueOnly && m\.reasoning/);
});
