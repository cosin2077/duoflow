import assert from "node:assert/strict";
import test from "node:test";
import { normalizeTrajectoryData } from "./trajectory-eval-adapter.mjs";
import { createRecordedWorldCache, replayTrajectoryOffline } from "./trajectory-replay-offline.mjs";

test("createRecordedWorldCache matches exact, semantic fallback, and synthesized calls", () => {
  const world = createRecordedWorldCache([
    {
      name: "page_snapshot",
      arguments: { viewportOnly: false },
      result: '{"nodes":[{"index":1,"name":"Save"}]}',
      status: "completed",
    },
    {
      name: "click_element",
      arguments: { idx: 1 },
      result: '{"clicked":true}',
      status: "completed",
    },
  ]);

  const m1 = world.resolve("page_snapshot", { viewportOnly: false });
  assert.equal(m1.matchType, "exact");
  const m2 = world.resolve("page_snapshot", { viewportOnly: true });
  assert.equal(m2.matchType, "semantic-fallback");
  const m3 = world.resolve("hover_element", { idx: 1 });
  assert.equal(m3.matchType, "synthesized");
  assert.ok(String(m3.entry.result).includes('"simulated":true'));
});

test("replayTrajectoryOffline pins userTurns and re-generates assistantTurns & telemetry", async () => {
  const baseline = normalizeTrajectoryData({
    format: "duoflow-trajectory-report",
    version: 1,
    taskOutcome: "completed",
    runs: [
      {
        runId: "run_offline_test",
        origin: "https://x.com/settings/screen_name",
        input: "把推特 handle 改成 cosin2077",
        calls: [],
        tools: [
          {
            callId: "t1",
            name: "page_snapshot",
            status: "completed",
            arguments: {},
            result:
              '{"nodes":[{"index":1,"tag":"input","name":"Username"},{"index":2,"tag":"button","name":"Save"}]}',
          },
          {
            callId: "t2",
            name: "input_text",
            status: "completed",
            arguments: { idx: 1, text: "cosin2077" },
            result: '{"value":"cosin2077"}',
          },
          {
            callId: "t3",
            name: "click_element",
            status: "completed",
            arguments: { idx: 2 },
            result: '{"clicked":true,"saved":true}',
          },
        ],
        metrics: { durationMs: 6000, modelWorkMs: 2500, modelCalls: 4, toolCalls: 3 },
      },
    ],
  });

  let step = 0;
  const candidate = await replayTrajectoryOffline(baseline, {
    modelName: "mock-candidate-model",
    extensionVersion: "0.98.0",
    callModel: async () => {
      step += 1;
      if (step === 1) {
        return {
          content: "",
          toolCalls: [{ id: "c1", name: "page_snapshot", arguments: {} }],
          durationMs: 120,
          usage: { inputTokens: 1000, outputTokens: 40, cacheReadTokens: 0 },
        };
      }
      if (step === 2) {
        return {
          content: "",
          toolCalls: [
            { id: "c2", name: "input_text", arguments: { idx: 1, text: "cosin2077" } },
            { id: "c3", name: "click_element", arguments: { idx: 2 } },
          ],
          durationMs: 150,
          usage: { inputTokens: 1400, outputTokens: 60, cacheReadTokens: 900 },
        };
      }
      return {
        content: "已将你的 X handle 修改为 cosin2077 并保存。",
        toolCalls: [],
        durationMs: 110,
        usage: { inputTokens: 1600, outputTokens: 30, cacheReadTokens: 1300 },
      };
    },
  });

  assert.equal(candidate.replayMode, "offline");
  assert.equal(candidate.userTurns.length, 1);
  assert.equal(candidate.userTurns[0].content, "把推特 handle 改成 cosin2077");
  assert.equal(candidate.telemetry.modelCalls, 3);
  assert.equal(candidate.telemetry.toolCalls, 3);
  assert.equal(candidate.telemetry.toolErrors, 0);
  assert.equal(candidate.telemetry.inputTokens, 4000);
  assert.equal(candidate.telemetry.cacheReadTokens, 2200);
  assert.equal(candidate.telemetry.promptCacheHitRate, 0.55);
  assert.equal(candidate.metadata.worldMatchStats.exact, 3);
});
