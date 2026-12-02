import assert from "node:assert/strict";
import test from "node:test";
import { normalizeTrajectoryData } from "./trajectory-eval-adapter.mjs";
import { createRecordedWorldCache, replayTrajectoryOffline } from "./trajectory-replay-offline.mjs";

test("createRecordedWorldCache enforces strict write matching and never fabricates ok:true", () => {
  const cache = createRecordedWorldCache([
    {
      name: "page_snapshot",
      arguments: {},
      result: '{"nodes":[{"index":1}]}',
      status: "completed",
    },
    {
      name: "click_element",
      arguments: { idx: 1 },
      result: '{"clicked":true}',
      status: "completed",
    },
  ]);

  // 1. Exact match works
  const exact = cache.match("click_element", { idx: 1 });
  assert.equal(exact.matched, true);
  assert.equal(exact.unevaluable, false);
  assert.equal(exact.matchType, "exact");

  // 2. Read-only tool with same target keys (only formatting flag differs) can approx-match
  const readApprox = cache.match("page_snapshot", { viewportOnly: true });
  assert.equal(readApprox.matched, true);
  assert.equal(readApprox.matchType, "readonly-approx");

  // 2b. Negative probe: read-only tool with DIFFERENT selector MUST NOT borrow old page text!
  const textCache = createRecordedWorldCache([
    {
      name: "get_page_text",
      arguments: { selector: "#section-1" },
      result: '{"text":"Section 1 text"}',
      status: "completed",
    },
  ]);
  const diffSelector = textCache.match("get_page_text", { selector: "#section-2" });
  assert.equal(diffSelector.matched, false);
  assert.equal(diffSelector.unevaluable, true);
  assert.ok(diffSelector.observation.includes("UNRECORDED_PATH"));

  // 3. Negative probe: write tool with UNRECORDED idx=99 MUST NOT borrow idx=1's observation!
  const unrecordedWrite = cache.match("click_element", { idx: 99 });
  assert.equal(unrecordedWrite.matched, false);
  assert.equal(unrecordedWrite.unevaluable, true);
  assert.equal(unrecordedWrite.matchType, "unrecorded");
  assert.ok(unrecordedWrite.observation.includes("UNRECORDED_PATH"));
  assert.ok(!unrecordedWrite.observation.includes('"ok":true'));

  // 4. Negative probe: unseen tool MUST return UNRECORDED_PATH, NEVER ok:true
  const unseen = cache.match("brand_new_tool", { x: 1 });
  assert.equal(unseen.matched, false);
  assert.equal(unseen.unevaluable, true);
  assert.equal(unseen.matchType, "unrecorded");
  assert.ok(unseen.observation.includes("UNRECORDED_PATH"));

  assert.equal(cache.stats().evidenceGrade, "unevaluable_divergence");
});

test("replayTrajectoryOffline pre-redacts secrets before model request and marks unrecorded divergence uncertain", async () => {
  const baseline = normalizeTrajectoryData({
    format: "duoflow-trajectory-report",
    version: 1,
    taskOutcome: "pass",
    runs: [
      {
        runId: "run_offline_1",
        origin: "https://mail.example.com/inbox",
        input: "查看邮件并用 sk-secretkey1234567890abcdef 登录",
        outcome: "completed",
        calls: [],
        tools: [
          {
            callId: "t1",
            name: "page_snapshot",
            status: "completed",
            arguments: {},
            result: '{"cookie":"sid=supersecret999","nodes":[{"index":1}]}',
          },
        ],
      },
    ],
  });

  const observedRequests = [];
  const candidate = await replayTrajectoryOffline(baseline, {
    model: "test-model",
    responder: async (req) => {
      observedRequests.push(JSON.stringify(req.messages));
      if (req.step === 0) {
        return {
          content: "",
          toolCalls: [
            { id: "c1", name: "page_snapshot", arguments: {} },
            { id: "c2", name: "unseen_write_tool", arguments: { idx: 7 } },
          ],
          usage: { inputTokens: 1000, outputTokens: 50, cacheReadTokens: 500 },
        };
      }
      return { content: "路径未录制，无法评估。", toolCalls: [] };
    },
  });

  // Secret MUST be redacted BEFORE entering HTTP model request
  assert.ok(observedRequests.every((r) => !r.includes("sk-secretkey1234567890abcdef")));
  assert.ok(observedRequests.every((r) => !r.includes("supersecret999")));
  // Unseen tool divergence MUST downgrade runStatus to "uncertain" and evidenceGrade to "unevaluable_divergence"
  assert.equal(candidate.telemetry.runStatus, "uncertain");
  assert.equal(candidate.telemetry.taskOutcome, "not_evaluated");
  assert.equal(candidate.metadata.evidenceGrade, "unevaluable_divergence");
  assert.equal(candidate.metadata.preRedacted, true);
});
