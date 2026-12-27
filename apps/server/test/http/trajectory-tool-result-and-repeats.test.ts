import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { type TestContext } from "node:test";

type DiagnosticInsight = { severity: string; title: string; detail?: string };

function mockBrowserGlobals(t: TestContext) {
  Object.assign(globalThis, {
    document: { querySelector: () => null },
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
