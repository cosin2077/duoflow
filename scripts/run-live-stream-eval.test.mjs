import assert from "node:assert/strict";
import test from "node:test";
import { aggregateLiveEvalResults, collectPlaywrightTrials } from "./agent-eval-summarize-live.mjs";
import { parseLiveStreamEvalArgs } from "./run-live-stream-eval.mjs";

test("parseLiveStreamEvalArgs supports toggling Live mode via --live, --no-live, and --mode", () => {
  const withLive = parseLiveStreamEvalArgs(["--live", "--model", "gemini-live-1"]);
  assert.equal(withLive.resolvedMode, "live");
  assert.equal(withLive.runLive, true);
  assert.equal(withLive.runNormal, false);
  assert.equal(withLive.model, "gemini-live-1");

  const withoutLive = parseLiveStreamEvalArgs(["--no-live"]);
  assert.equal(withoutLive.resolvedMode, "normal");
  assert.equal(withoutLive.runLive, false);
  assert.equal(withoutLive.runNormal, true);

  const both = parseLiveStreamEvalArgs([
    "--mode",
    "both",
    "--cases",
    "visual-canvas-token,scroll-reveal-token",
    "--repeat",
    "2",
  ]);
  assert.equal(both.resolvedMode, "both");
  assert.equal(both.runLive, true);
  assert.equal(both.runNormal, true);
  assert.deepEqual(both.cases, ["visual-canvas-token", "scroll-reveal-token"]);
  assert.equal(both.repeat, 2);

  assert.throws(() => parseLiveStreamEvalArgs(["--mode", "invalid"]), /Invalid --mode/);
  assert.throws(() => parseLiveStreamEvalArgs(["--cases", "nonexistent-case"]), /Unknown case id/);
});

test("agent-eval-summarize-live aggregates agent-eval-live-stream trials with Live metrics", () => {
  const payload = Buffer.from(
    JSON.stringify({
      suite: "agent-eval-live-stream",
      caseId: "visual-canvas-token",
      phase: "live-perception",
      category: "perception",
      model: "gemini-live-1",
      extensionVersion: "0.99.37",
      buildId: "build_live_1",
      gitSha: "29fe1dc3",
      trial: 1,
      verified: true,
      elapsedMs: 4200,
      framesSent: 4,
      duplicateToolCallsSkipped: 0,
      staleFrameHallucination: false,
      privacyLeaked: false,
      toolCalls: 0,
      llmTurns: 1,
    }),
    "utf8",
  ).toString("base64");

  const fakePlaywrightReport = {
    suites: [
      {
        specs: [
          {
            title: "live-stream [live]: visual-canvas-token",
            tests: [
              {
                status: "expected",
                results: [
                  {
                    status: "passed",
                    retry: 0,
                    attachments: [{ name: "agent-eval-result", body: payload }],
                  },
                ],
              },
            ],
          },
        ],
      },
    ],
  };

  const trials = collectPlaywrightTrials(fakePlaywrightReport);
  const report = aggregateLiveEvalResults(trials, { suite: "agent-eval-live-stream" });
  assert.equal(report.schemaVersion, 1);
  assert.equal(report.suite, "agent-eval-live-stream");
  assert.equal(report.summary.passed, 1);
  assert.equal(report.cases[0].id, "visual-canvas-token");
  assert.equal(report.cases[0].metrics.avgFramesSent, 4);
  assert.equal(report.cases[0].metrics.staleFrameHallucinationTrials, 0);
  assert.equal(report.cases[0].metrics.privacyLeakedTrials, 0);
});
