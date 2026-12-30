import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { type TestContext } from "node:test";

type DiagnosticInsight = { severity: string; title: string; detail?: string };

function mockBrowserGlobals(t: TestContext) {
  Object.assign(globalThis, {
    document: { querySelector: () => null, documentElement: { lang: "zh-CN" } },
    window: { location: { pathname: "/console" } },
  });
  t.after(() => {
    Reflect.deleteProperty(globalThis, "document");
    Reflect.deleteProperty(globalThis, "window");
  });
}

test("summarizeToolResultPreview produces concise single-line previews for file spills, errors, and text", async (t) => {
  mockBrowserGlobals(t);
  const view = await import(
    new URL("../../assets/console/view-trajectories.js", import.meta.url).href
  );

  const spillObj = {
    ok: true,
    resultType: "file",
    path: "artifacts/tool-results/call_ba7df4f.json",
    bytes: 71880,
    preview: '{"ok":true}',
  };
  assert.equal(
    view.summarizeToolResultPreview(JSON.stringify(spillObj), spillObj),
    "file: artifacts/tool-results/call_ba7df4f.json (70.2 KB)",
  );

  const errObj = {
    ok: false,
    error: { code: "TOOL_TIMEOUT", message: "The tool execution timed out" },
  };
  assert.equal(
    view.summarizeToolResultPreview(JSON.stringify(errObj), errObj),
    "error: The tool execution timed out",
  );

  const obsObj = { ok: true, observation: "line 1\n  line 2\tline 3" };
  assert.equal(
    view.summarizeToolResultPreview(JSON.stringify(obsObj), obsObj),
    "line 1 line 2 line 3",
  );

  const longPlain = "a".repeat(120);
  assert.equal(view.summarizeToolResultPreview(longPlain), `${"a".repeat(96)}…`);
});

test("view-trajectories wraps tool results in collapsible lazy details synced with expand/collapse all", () => {
  const source = readFileSync(
    new URL("../../assets/console/view-trajectories.js", import.meta.url),
    "utf8",
  );

  assert.match(source, /key:\s*`\$\{docKey\}:msg:\$\{i\}:toolres`/);
  assert.match(
    source,
    /cls:\s*`df-details df-msg-toolres-item\$\{isToolErr \? " is-error" : ""\}`/,
  );
  assert.match(source, /defaultOpen:\s*isToolErr \|\| !isBulkyToolResult/);
  assert.match(source, /t\("traj\.toolResultOutput"\)/);
  assert.match(
    source,
    /const isOpen = state\.openDetails\.has\(key\) \|\| \(defaultOpen && !state\.closedDetails\.has\(key\)\);/,
  );
});

test("detectRepeatedToolCalls filters normal observation/wait cadence and null args while catching real retry loops", async (t) => {
  mockBrowserGlobals(t);
  const diag = await import(
    new URL("../../assets/console/traj-diagnostics.js", import.meta.url).href
  );

  // 1. Spaced page_snapshot/wait across state changes + unrecorded run_js(null) should NOT be flagged
  const healthyRuns = [
    {
      tools: [
        { name: "page_snapshot", status: "completed", arguments: {}, errors: [] },
        { name: "click_element", status: "completed", arguments: { idx: 5 }, errors: [] },
        { name: "wait", status: "completed", arguments: { ms: 5000 }, errors: [] },
        { name: "page_snapshot", status: "completed", arguments: {}, errors: [] },
        { name: "input_text", status: "completed", arguments: { idx: 8, text: "hi" }, errors: [] },
        { name: "wait", status: "completed", arguments: { ms: 5000 }, errors: [] },
        { name: "page_snapshot", status: "completed", arguments: {}, errors: [] },
        { name: "run_js", status: "completed", arguments: null, errors: [] },
        { name: "run_js", status: "completed", arguments: null, errors: [] },
      ],
    },
  ];
  const healthyResult = diag.detectRepeatedToolCalls(healthyRuns);
  assert.equal(healthyResult.hasTools, true);
  assert.equal(healthyResult.total, 0);

  // Even if legacy diagnostics stored a noisy repeatedToolCallCount, insights should use refined count
  const healthyInsights = diag.buildTrajectoryInsights(
    {
      runs: healthyRuns,
      diagnostics: { repeatedToolCallCount: 22 },
      meta: {},
    },
    { repeatedToolCalls: 22 },
  );
  assert.equal(
    healthyInsights.some((ins: DiagnosticInsight) =>
      /重复工具调用|repeated identical tool calls/i.test(ins.title),
    ),
    false,
  );

  // 2. Real failing switch_tab loop (interleaved with list/reload) + back-to-back snapshot IS caught
  const loopingRuns = [
    {
      tools: [
        {
          name: "switch_tab",
          status: "failed",
          arguments: { tab_id: 647681808 },
          errors: [{ message: "not ready" }],
        },
        {
          name: "switch_tab",
          status: "failed",
          arguments: { tab_id: 647681808 },
          errors: [{ message: "not ready" }],
        },
        { name: "browser_tabs_list", status: "completed", arguments: {}, errors: [] },
        {
          name: "switch_tab",
          status: "failed",
          arguments: { tab_id: 647681808 },
          errors: [{ message: "not ready" }],
        },
        {
          name: "switch_tab",
          status: "failed",
          arguments: { tab_id: 647681808 },
          errors: [{ message: "not ready" }],
        },
        { name: "page_snapshot", status: "completed", arguments: {}, errors: [] },
        { name: "page_snapshot", status: "completed", arguments: {}, errors: [] },
      ],
    },
  ];
  const loopingResult = diag.detectRepeatedToolCalls(loopingRuns);
  assert.equal(loopingResult.total, 4);
  assert.equal(loopingResult.counts.get("switch_tab"), 3);
  assert.equal(loopingResult.counts.get("page_snapshot"), 1);
  assert.equal(loopingResult.firstAnchor, "step-run-0-tool-1");

  const loopInsights = diag.buildTrajectoryInsights(
    {
      runs: loopingRuns,
      diagnostics: { repeatedToolCallCount: 7 },
      meta: {},
    },
    {},
  );
  const repeatInsight = loopInsights.find((ins: DiagnosticInsight) =>
    /重复工具调用|repeated identical tool calls/i.test(ins.title),
  );
  assert.ok(repeatInsight);
  assert.equal(repeatInsight.severity, "error");
  assert.match(repeatInsight.title, /4/);

  // 3. Fallback when runs have no tool records
  const noToolInsights = diag.buildTrajectoryInsights(
    {
      runs: [],
      diagnostics: { repeatedToolCallCount: 2 },
      meta: {},
    },
    {},
  );
  assert.equal(
    noToolInsights.some((ins: DiagnosticInsight) =>
      /重复工具调用|repeated identical tool calls/i.test(ins.title),
    ),
    true,
  );
});

test("extractToolDefinitionItems and renderToolDefCardHtml support clicking individual tools", async (t) => {
  mockBrowserGlobals(t);
  const diag = await import(
    new URL("../../assets/console/traj-diagnostics.js", import.meta.url).href
  );
  const view = await import(
    new URL("../../assets/console/view-trajectories.js", import.meta.url).href
  );

  const items = diag.extractToolDefinitionItems([
    {
      type: "function",
      name: "page_snapshot",
      description: "Capture interactive snapshot",
      parameters: {
        type: "object",
        required: ["scope"],
        properties: {
          scope: {
            type: "string",
            enum: ["viewport", "full"],
            description: "Snapshot region",
          },
          tags: {
            type: "array",
            items: { type: "string" },
          },
        },
      },
    },
    {
      type: "function",
      function: {
        name: "click_element",
        description: "Click by index",
        parameters: {
          type: "object",
          required: ["index"],
          properties: {
            index: { type: "number", description: "Target element index" },
          },
        },
      },
    },
    {
      name: "read_file",
      description: "Anthropic style tool",
      input_schema: {
        type: "object",
        required: ["path"],
        properties: {
          path: { type: "string", description: "File path" },
        },
      },
    },
    {
      functionDeclarations: [
        {
          name: "gemini_search",
          description: "Gemini style tool",
          parameters: { type: "object", properties: {} },
        },
      ],
    },
  ]);

  assert.equal(items.length, 4);
  assert.equal(items[0].name, "page_snapshot");
  assert.equal(items[0].properties.length, 2);
  assert.deepEqual(items[0].properties[0], {
    name: "scope",
    type: "string",
    required: true,
    description: "Snapshot region",
    enumValues: ["viewport", "full"],
  });
  assert.equal(items[0].properties[1].type, "string[]");
  assert.equal(items[1].name, "click_element");
  assert.equal(items[1].properties[0].required, true);
  assert.equal(items[2].name, "read_file");
  assert.equal(items[2].properties[0].name, "path");
  assert.equal(items[3].name, "gemini_search");
  assert.equal(items[3].properties.length, 0);

  const cardHtml = view.renderToolDefCardHtml(items[0], "doc:defs:toolset:0");
  assert.match(cardHtml, /data-tool-def-name="page_snapshot"/);
  assert.match(cardHtml, /Capture interactive snapshot/);
  assert.match(cardHtml, /viewport \| full/);
  assert.match(cardHtml, /data-toolset-key="doc:defs:toolset:0"/);
  assert.match(cardHtml, /data-tool-idx="all"/);
});

test("isToolMessageError and computeEffectiveToolCounts detect preflight-failed tool messages deduped by run+call", async (t) => {
  mockBrowserGlobals(t);
  const diag = await import(
    new URL("../../assets/console/traj-diagnostics.js", import.meta.url).href
  );
  const i18n = await import(new URL("../../assets/console/i18n.js", import.meta.url).href);

  const failedMsg = {
    role: "tool",
    runId: "run_1",
    toolResult: { toolCallId: "call_preflight", name: "read_page", isError: false },
    content: JSON.stringify({ ok: false, error: { code: "RESTRICTED_PAGE", message: "blocked" } }),
  };
  const okMsg = {
    role: "tool",
    runId: "run_1",
    toolResult: { toolCallId: "call_ok", name: "read_page", isError: false },
    content: JSON.stringify({ ok: true, text: "hello" }),
  };

  assert.equal(diag.isToolMessageError(failedMsg), true);
  assert.equal(diag.isToolMessageError(okMsg), false);

  // Historical trajectory with empty run.tools and stale diagnostics (toolCalls: 0, toolFailureCount: 0)
  const historicalDoc = {
    runs: [{ runId: "run_1", tools: [] }],
    toolCallRecords: [
      { id: "call_preflight", runId: "run_1", name: "read_page", status: "failed" },
    ],
    messages: [failedMsg, okMsg],
    diagnostics: { toolCalls: 0, toolFailureCount: 0 },
  };
  const counts = diag.computeEffectiveToolCounts(historicalDoc, {
    toolCalls: 0,
    toolFailures: 0,
  });
  assert.deepEqual(counts, { toolCalls: 2, toolFailures: 1 });

  // Mode & signal localization
  i18n.setLocale("zh-CN");
  assert.equal(i18n.formatExecutionMode("guarded"), "按需确认");
  assert.equal(i18n.formatExecutionMode("autonomous"), "自动执行");
  assert.equal(i18n.formatSignalLabel("tool_retry_recovered"), "工具重试恢复");
});

test("Console reconcileToolCalls, buildToolLookup, and comparison stay consistent across real internal/external IDs, outer complete + inner failed, cross-run reuse, and later ok:false", async (t) => {
  mockBrowserGlobals(t);
  const diag = await import(
    new URL("../../assets/console/traj-diagnostics.js", import.meta.url).href
  );
  const viewSource = readFileSync(
    new URL("../../assets/console/view-trajectories.js", import.meta.url),
    "utf8",
  );

  // 1. Real DuoFlow IDs (tool_int vs call_ext) -> single call, 0 failures
  const realIdsDoc = {
    runs: [
      {
        runId: "run_1",
        tools: [{ callId: "tool_int_1", name: "read_page", status: "completed", durationMs: 100 }],
      },
    ],
    toolCallRecords: [
      {
        id: "tool_int_1",
        idempotencyKey: "call_ext_1",
        runId: "run_1",
        name: "read_page",
        status: "completed",
      },
    ],
    messages: [
      {
        role: "tool",
        status: "complete",
        toolCallIds: ["tool_int_1"],
        toolResult: { toolCallId: "call_ext_1", name: "read_page", status: "completed" },
        content: JSON.stringify({ ok: true }),
      },
    ],
    diagnostics: { toolCalls: 2, toolFailureCount: 0 },
  };
  assert.deepEqual(diag.computeEffectiveToolCounts(realIdsDoc, { toolCalls: 2, toolFailures: 0 }), {
    toolCalls: 1,
    toolFailures: 0,
  });
  const realLookup = diag.buildToolLookup(realIdsDoc);
  assert.equal(realLookup.get("tool_int_1")?.name, "read_page");
  assert.equal(realLookup.get("call_ext_1")?.name, "read_page");

  // 2. Outer status="complete" must NEVER mask toolResult.status="failed"
  const outerCompleteFailMsg = {
    role: "tool",
    status: "complete",
    toolCallIds: ["tool_int_fail"],
    toolResult: { toolCallId: "call_ext_fail", name: "read_page", status: "failed" },
    content: "blocked by policy",
  };
  assert.equal(diag.isToolMessageError(outerCompleteFailMsg), true);
  assert.deepEqual(
    diag.computeEffectiveToolCounts(
      { runs: [{ runId: "run_1", tools: [] }], messages: [outerCompleteFailMsg] },
      {},
    ),
    { toolCalls: 1, toolFailures: 1 },
  );

  // 3. Reused callId across Run A (ok) and Run B (failed) -> 2 calls, 1 failure,
  //    AND Run B's failure must NEVER pollute Run A's detail/filter error flag (bare or run-scoped).
  const reusedMessages = [
    {
      runId: "run_a",
      role: "tool",
      status: "complete",
      toolResult: { toolCallId: "call_1", name: "read_page", status: "completed", result: "plain" },
    },
    {
      runId: "run_b",
      role: "tool",
      status: "complete",
      toolResult: { toolCallId: "call_1", name: "read_page", status: "failed", result: "plain" },
    },
  ];
  const reusedDoc = {
    runs: [
      {
        runId: "run_a",
        tools: [{ callId: "call_1", name: "read_page", status: "completed", durationMs: 100 }],
      },
      {
        runId: "run_b",
        tools: [{ callId: "call_1", name: "read_page", status: "failed", durationMs: 100 }],
      },
    ],
    messages: reusedMessages,
  };
  assert.deepEqual(diag.computeEffectiveToolCounts(reusedDoc, {}), {
    toolCalls: 2,
    toolFailures: 1,
  });
  const reusedLookup = diag.buildToolLookup(reusedDoc);
  assert.deepEqual(
    reusedMessages.map((m) =>
      diag.isToolMessageError(m, undefined, reusedLookup.get(m.toolResult.toolCallId)),
    ),
    [false, true],
  );
  assert.deepEqual(
    reusedMessages.map((m) =>
      diag.isToolMessageError(m, undefined, diag.resolveToolLookupForMessage(reusedLookup, m)),
    ),
    [false, true],
  );

  // 3b. Run-scoped lookup distinguishes Run A failed only in run.tools vs Run B ok with same callId
  const reusedRunToolOnlyFailDoc = {
    runs: [
      { runId: "run_a", tools: [{ callId: "reused", name: "read_page", status: "failed" }] },
      { runId: "run_b", tools: [{ callId: "reused", name: "read_page", status: "completed" }] },
    ],
    messages: [
      {
        runId: "run_a",
        role: "tool",
        status: "complete",
        toolResult: { toolCallId: "reused", name: "read_page", status: "completed", result: "ok" },
      },
      {
        runId: "run_b",
        role: "tool",
        status: "complete",
        toolResult: { toolCallId: "reused", name: "read_page", status: "completed", result: "ok" },
      },
    ],
  };
  const scopedLookup = diag.buildToolLookup(reusedRunToolOnlyFailDoc);
  assert.deepEqual(
    reusedRunToolOnlyFailDoc.messages.map((m) =>
      diag.isToolMessageError(m, undefined, diag.resolveToolLookupForMessage(scopedLookup, m)),
    ),
    [true, false],
  );

  // 3c. Distinct internal IDs sharing an external alias ("one"/"two" -> "p") stay separate in counts & lookup
  const sharedAliasDoc = {
    runs: [{ runId: "internal", tools: [] }],
    toolCallRecords: [
      { id: "one", idempotencyKey: "p", runId: "internal", name: "click", status: "committed" },
      { id: "two", idempotencyKey: "p", runId: "internal", name: "click", status: "failed" },
    ],
    messages: [
      {
        role: "tool",
        status: "complete",
        toolCallIds: ["one"],
        toolResult: { toolCallId: "p", name: "click", status: "completed", result: "ok" },
      },
      {
        role: "tool",
        status: "complete",
        toolCallIds: ["two"],
        toolResult: { toolCallId: "p", name: "click", status: "failed", result: "bad" },
      },
    ],
  };
  assert.deepEqual(diag.computeEffectiveToolCounts(sharedAliasDoc, {}), {
    toolCalls: 2,
    toolFailures: 1,
  });
  const sharedAliasLookup = diag.buildToolLookup(sharedAliasDoc);
  assert.deepEqual(
    sharedAliasDoc.messages.map((m) =>
      diag.isToolMessageError(m, undefined, diag.resolveToolLookupForMessage(sharedAliasLookup, m)),
    ),
    [false, true],
  );

  // 3d. Legacy unlinked two same-name calls without toolCallIds must count as 2, not 4
  const legacySameNameDoc = {
    runs: [
      {
        runId: "A",
        tools: [
          { callId: "t1", name: "read_page", status: "completed" },
          { callId: "t2", name: "read_page", status: "completed" },
        ],
      },
    ],
    messages: ["p1", "p2"].map((toolCallId) => ({
      role: "tool",
      status: "complete",
      toolResult: { toolCallId, name: "read_page", status: "completed", result: "ok" },
    })),
    diagnostics: { toolCalls: 2, toolFailureCount: 0 },
  };
  assert.deepEqual(diag.computeEffectiveToolCounts(legacySameNameDoc, {}), {
    toolCalls: 2,
    toolFailures: 0,
  });

  // 4. Later ok:false payload after run.tools completed -> 1 call, 1 failure, lookup reflects failure
  const laterFailDoc = {
    runs: [
      {
        runId: "run_a",
        tools: [{ callId: "call_1", name: "read_page", status: "completed", durationMs: 100 }],
      },
    ],
    messages: [
      {
        role: "tool",
        runId: "run_a",
        status: "complete",
        toolCallIds: ["call_1"],
        toolResult: { toolCallId: "call_1", name: "read_page", status: "completed" },
        content: JSON.stringify({ ok: false, error: { code: "E" } }),
      },
    ],
  };
  assert.deepEqual(diag.computeEffectiveToolCounts(laterFailDoc, {}), {
    toolCalls: 1,
    toolFailures: 1,
  });
  const laterLookup = diag.buildToolLookup(laterFailDoc);
  assert.equal(laterLookup.get("call_1")?.status, "failed");

  // 5. Comparison uses reconciled toolCalls & toolFailures
  const cmp = diag.buildTrajectoryComparison(
    realIdsDoc,
    { toolCalls: 2, toolFailures: 0 },
    laterFailDoc,
    { toolCalls: 1, toolFailures: 0 },
  );
  assert.equal(cmp.a.toolCalls, 1);
  assert.equal(cmp.a.toolFailures, 0);
  assert.equal(cmp.b.toolCalls, 1);
  assert.equal(cmp.b.toolFailures, 1);

  // 6. view-trajectories imports & uses run-scoped resolveToolLookupForMessage and makeScopedToolLookupKey
  assert.match(viewSource, /\bresolveToolLookupForMessage\b/);
  assert.match(viewSource, /\bmakeScopedToolLookupKey\b/);
});

test("Errors-only timeline surfaces toolCallRecords failures, truncated ok:false JSON, cross-source lookup errors, and failure insight", async (t) => {
  mockBrowserGlobals(t);
  const diag = await import(
    new URL("../../assets/console/traj-diagnostics.js", import.meta.url).href
  );

  // 1. Budget-truncated JSON starting with {"ok":false is still detected as tool error
  const truncatedErr =
    '{"ok":false,"code":"DOM_TIMEOUT","error":"Element not found\n...[truncated 5000 chars]...\nend"}';
  assert.equal(diag.hasJsonOkFalse(truncatedErr), true);
  assert.equal(
    diag.isToolMessageError({
      role: "tool",
      status: "complete",
      toolResult: { status: "completed" },
      content: truncatedErr,
    }),
    true,
  );
  assert.equal(
    diag.isToolCallError({
      name: "click_element",
      status: "committed",
      observation: truncatedErr,
    }),
    true,
  );

  // 2. collectSupplementalFailedToolRecords returns failed toolCallRecords omitted from run.tools/messages
  const doc = {
    runs: [
      {
        runId: "run_1",
        outcome: "completed",
        tools: [{ callId: "tool_covered", name: "read_page", status: "completed" }],
      },
    ],
    toolCallRecords: [
      {
        id: "tool_covered",
        runId: "run_1",
        name: "read_page",
        status: "failed",
        arguments: { url: "https://example.com" },
        observation: '{"ok":false,"error":"HTTP 500"}',
        createdAt: 100,
      },
      {
        id: "tool_orphan_fail",
        runId: "run_old_sw",
        name: "click_element",
        status: "failed",
        arguments: { idx: 12 },
        observation: '{"ok":false,"error":"Stale element"}',
        createdAt: 50,
      },
      {
        id: "tool_ok",
        runId: "run_old_sw",
        name: "wait",
        status: "committed",
        arguments: { ms: 500 },
        observation: '{"ok":true}',
        createdAt: 60,
      },
    ],
    messages: [],
  };

  // Cross-source enrichment in buildRunCausalSteps flags run_1's tool_covered via toolLookup
  const lookup = diag.buildToolLookup(doc);
  const steps = diag.buildRunCausalSteps(doc.runs[0], [], lookup);
  assert.equal(steps.length, 1);
  assert.equal(steps[0].isError, true);

  // Once tool_covered is marked covered, only tool_orphan_fail is returned as supplemental
  const covered = new Set([diag.makeScopedToolLookupKey("run_1", "tool_covered"), "tool_covered"]);
  const supplemental = diag.collectSupplementalFailedToolRecords(doc, covered);
  assert.equal(supplemental.length, 1);
  assert.equal(supplemental[0].id, "tool_orphan_fail");

  // Automated insights emit an actionable tool failure summary pointing to filter-errors
  const insights = diag.buildTrajectoryInsights(doc, {});
  const failInsight = insights.find((ins: DiagnosticInsight) =>
    /工具调用失败|tool call failure/i.test(ins.title),
  );
  assert.ok(failInsight);
  assert.equal(failInsight.severity, "error");
  assert.equal(failInsight.action?.type, "filter-errors");
});
