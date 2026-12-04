import assert from "node:assert/strict";
import test from "node:test";
import {
  countRepeatedNoOpPairs,
  inferReplayMode,
  normalizeTrajectoryData,
  redactTrajectoryText,
} from "./trajectory-eval-adapter.mjs";

test("normalizeTrajectoryData parses duoflow-trajectory-report format with telemetry", () => {
  const report = {
    format: "duoflow-trajectory-report",
    version: 1,
    taskOutcome: "completed",
    runs: [
      {
        runId: "run_prod_1",
        traceId: "trace_1",
        scriptVersion: "0.97.4",
        origin: "https://x.com/settings/screen_name",
        input: "帮我把推特的 handle 改成 cosin2077",
        startedAt: 1000,
        endedAt: 8500,
        durationMs: 7500,
        outcome: "completed",
        taskOutcome: "completed",
        calls: [
          {
            requestId: "req_1",
            ordinal: 1,
            model: "gpt-5.4",
            status: "completed",
            durationMs: 1200,
            request: {
              messages: [
                { role: "user", content: "帮我把推特的 handle 改成 cosin2077" },
                { role: "user", content: "查看上一条消息关联的页面截图。" },
              ],
            },
            response: {
              text: "",
              reasoning: "",
              toolCalls: [{ id: "tc_1", name: "page_snapshot", arguments: {} }],
              usage: { inputTokens: 4000, outputTokens: 120, cacheReadTokens: 2000 },
              finishReason: "tool_calls",
              truncated: false,
            },
            errors: [],
          },
          {
            requestId: "req_2",
            ordinal: 2,
            model: "gpt-5.4",
            status: "completed",
            durationMs: 900,
            request: {
              messages: [
                { role: "user", content: "帮我把推特的 handle 改成 cosin2077" },
                { role: "user", content: "顺便确认一下保存按钮点成功了" },
              ],
            },
            response: {
              text: "已修改为 cosin2077 并保存成功。",
              reasoning: "",
              toolCalls: [],
              usage: { inputTokens: 4200, outputTokens: 80, cacheReadTokens: 3150 },
              finishReason: "stop",
              truncated: false,
            },
            errors: [],
          },
        ],
        tools: [
          {
            callId: "tc_1",
            name: "page_snapshot",
            status: "completed",
            arguments: {},
            result: '{"nodes":[{"index":1,"tag":"input"}]}',
            durationMs: 150,
            errors: [],
          },
          {
            callId: "tc_2",
            name: "click_element",
            status: "error",
            arguments: { idx: 1 },
            result: '{"error":"STALE_TARGET"}',
            durationMs: 200,
            errors: ["STALE_TARGET"],
          },
        ],
        metrics: {
          durationMs: 7500,
          modelWorkMs: 2100,
          modelCalls: 2,
          toolCalls: 2,
          inputTokens: 8200,
          outputTokens: 200,
          totalTokens: 8400,
        },
      },
    ],
  };

  const normalized = normalizeTrajectoryData(report);
  assert.equal(normalized.sourceFormat, "duoflow-trajectory-report");
  assert.equal(normalized.replayMode, "offline"); // x.com/settings -> offline
  assert.equal(normalized.userTurns.length, 2);
  assert.equal(normalized.userTurns[0].content, "帮我把推特的 handle 改成 cosin2077");
  assert.equal(normalized.userTurns[1].content, "顺便确认一下保存按钮点成功了");
  assert.equal(normalized.userTurns[1].isSteering, true);
  assert.equal(normalized.telemetry.toolCalls, 2);
  assert.equal(normalized.telemetry.toolErrors, 1);
  assert.equal(normalized.telemetry.toolErrorRate, 0.5);
  assert.equal(normalized.telemetry.cacheReadTokens, 5150);
  assert.equal(normalized.telemetry.promptCacheHitRate, 0.628);
});

test("normalizeTrajectoryData parses /export json conversation format", () => {
  const conv = {
    title: "阅读文档并总结要点",
    exportedAt: "2026-12-01T10:00:00.000Z",
    origin: "https://docs.example.com/guide",
    messages: [
      { role: "user", content: "总结这页的核心架构要点", createdAt: "2026-12-01T09:59:00.000Z" },
      {
        role: "assistant",
        content: "核心要点如下：1) ... 2) ...",
        createdAt: "2026-12-01T09:59:20.000Z",
      },
      { role: "user", content: "再补充安全边界部分", createdAt: "2026-12-01T09:59:40.000Z" },
      { role: "assistant", content: "安全边界包括...", createdAt: "2026-12-01T10:00:00.000Z" },
    ],
  };

  const normalized = normalizeTrajectoryData(conv);
  assert.equal(normalized.sourceFormat, "conversation-json");
  assert.equal(normalized.replayMode, "live"); // public read-only docs page
  assert.equal(normalized.userTurns.length, 2);
  assert.equal(normalized.assistantTurns.length, 2);
  assert.equal(normalized.toolEvents.length, 0);
});

test("redactTrajectoryText strips secrets, tokens, and data URIs", () => {
  const raw =
    'Authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.abc.def sk-proj-1234567890abcdefghijklmnop cookie="sid=secretvalue123" img="data:image/png;base64,' +
    "A".repeat(120) +
    '"';
  const clean = redactTrajectoryText(raw);
  assert.ok(!clean.includes("eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9"));
  assert.ok(!clean.includes("sk-proj-1234567890"));
  assert.ok(!clean.includes("secretvalue123"));
  assert.ok(clean.includes("[REDACTED_DATA_URI]"));
});

test("countRepeatedNoOpPairs detects consecutive identical tool loops", () => {
  assert.equal(
    countRepeatedNoOpPairs([
      { name: "click_element", arguments: { idx: 5 }, result: '{"ok":true}' },
      { name: "click_element", arguments: { idx: 5 }, result: '{"ok":true}' },
      { name: "click_element", arguments: { idx: 5 }, result: '{"ok":true}' },
    ]),
    2,
  );
  assert.equal(
    inferReplayMode({
      origin: "http://127.0.0.1:4123/test",
      toolEvents: [{ name: "click_element" }],
    }),
    "live",
  );
});

test("negative probes: preserves array input, repeated identical user turns, recordingComplete, and separate runStatus/taskOutcome", () => {
  // 1. Array-shaped run.input with no calls must NOT produce 0 userTurns
  const arrayInputReport = normalizeTrajectoryData({
    format: "duoflow-trajectory-report",
    version: 1,
    taskOutcome: "pass",
    runs: [
      {
        runId: "arr_in",
        origin: "https://docs.example.com/a",
        input: [
          { role: "user", content: "第一轮指令" },
          { role: "user", content: "第二轮追问" },
        ],
        outcome: "completed",
        recordingComplete: false,
        calls: [],
        tools: [],
      },
    ],
  });
  assert.equal(arrayInputReport.userTurns.length, 2);
  assert.equal(arrayInputReport.metadata.recordingComplete, false);
  assert.equal(arrayInputReport.telemetry.runStatus, "completed");
  assert.equal(arrayInputReport.telemetry.taskOutcome, "pass");

  // 2. Repeated identical user messages ("继续解释" twice) must NOT be collapsed!
  const repeatedUserReport = normalizeTrajectoryData({
    format: "duoflow-trajectory-report",
    version: 1,
    taskOutcome: "not_evaluated",
    runs: [
      {
        runId: "dup_user",
        origin: "https://docs.example.com/b",
        outcome: "completed",
        recordingComplete: true,
        calls: [
          {
            ordinal: 1,
            request: {
              messages: [
                { role: "user", content: "解释架构" },
                { role: "assistant", content: "第一段" },
                { role: "user", content: "继续解释" },
                { role: "assistant", content: "第二段" },
                { role: "user", content: "继续解释" },
              ],
            },
            response: { text: "第三段", reasoning: "", toolCalls: [], finishReason: "stop" },
          },
        ],
        tools: [],
      },
    ],
  });
  assert.equal(repeatedUserReport.userTurns.length, 3);
  assert.equal(repeatedUserReport.userTurns[1].content, "继续解释");
  assert.equal(repeatedUserReport.userTurns[2].content, "继续解释");
  // runStatus is "completed" while independent taskOutcome stays "not_evaluated"
  assert.equal(repeatedUserReport.telemetry.runStatus, "completed");
  assert.equal(repeatedUserReport.telemetry.taskOutcome, "not_evaluated");

  // 3. Cross-run cumulative projection: Run 1 has [U1], Run 2 has [U1, U2] -> MUST output [U1, U2] (NOT [U1, U1, U2]!)
  const crossRunReport = normalizeTrajectoryData({
    format: "duoflow-trajectory-report",
    version: 1,
    taskOutcome: "pass",
    runs: [
      {
        runId: "run_1",
        origin: "https://docs.example.com/c",
        outcome: "completed",
        calls: [
          {
            ordinal: 1,
            request: { messages: [{ role: "user", content: "U1: 总结页面" }] },
            response: { text: "A1", reasoning: "", toolCalls: [], finishReason: "stop" },
          },
        ],
        tools: [],
      },
      {
        runId: "run_2",
        origin: "https://docs.example.com/c",
        outcome: "completed",
        calls: [
          {
            ordinal: 1,
            request: {
              messages: [
                { role: "user", content: "U1: 总结页面" },
                { role: "assistant", content: "A1" },
                { role: "user", content: "U2: 补充安全边界" },
              ],
            },
            response: { text: "A2", reasoning: "", toolCalls: [], finishReason: "stop" },
          },
        ],
        tools: [],
      },
    ],
  });
  assert.deepEqual(
    crossRunReport.userTurns.map((u) => u.content),
    ["U1: 总结页面", "U2: 补充安全边界"],
  );
});

test("normalizeTrajectoryData parses OpenAI Responses body.input and detects structured/text tool errors", () => {
  const responsesExport = {
    schemaVersion: 3,
    source: "rebuilt-on-demand",
    model: "gpt-5",
    providerKind: "openai-responses",
    body: {
      model: "gpt-5",
      instructions: "You are DuoFlow.",
      input: [
        {
          type: "message",
          role: "user",
          content: [{ type: "input_text", text: "读取工作区文件并搜索" }],
        },
        {
          type: "function_call",
          call_id: "call_1",
          name: "file_system",
          arguments: '{"action":"read","path":"a.txt"}',
        },
        {
          type: "function_call",
          call_id: "call_2",
          name: "open_tab",
          arguments: '{"url":"https://example.com"}',
        },
        {
          type: "function_call",
          call_id: "call_3",
          name: "web_search",
          arguments: '{"query":"ok"}',
        },
        {
          type: "function_call_output",
          call_id: "call_1",
          output: "工具参数校验失败：Unrecognized keys",
        },
        {
          type: "function_call_output",
          call_id: "call_2",
          output: '{"status":"timeout","message":"等待超时"}',
        },
        {
          type: "function_call_output",
          call_id: "call_3",
          output: "1. Example Result",
        },
        {
          type: "message",
          role: "assistant",
          content: [{ type: "output_text", text: "已完成" }],
        },
      ],
    },
  };

  const normalized = normalizeTrajectoryData(responsesExport);
  assert.equal(normalized.sourceFormat, "messages-array");
  assert.equal(normalized.userTurns.length, 1);
  assert.equal(normalized.userTurns[0].content, "读取工作区文件并搜索");
  assert.equal(normalized.toolEvents.length, 3);
  assert.deepEqual(
    normalized.toolEvents.map((e) => [e.name, e.status]),
    [
      ["file_system", "failed"],
      ["open_tab", "failed"],
      ["web_search", "completed"],
    ],
  );
  assert.equal(normalized.telemetry.toolCalls, 3);
  assert.equal(normalized.telemetry.toolErrors, 2);
});
