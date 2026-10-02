// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
  buildTrajectoryReport,
  compareTrajectoryRuns,
  evaluateTrajectoryRun,
  replayTrajectoryRun,
} from "./analysis";
import { buildTrajectoryZip, trajectoryExportFiles, trajectoryFilename } from "./export";
import type { TrajectorySnapshot } from "./recorder";

function snapshot(): TrajectorySnapshot {
  return {
    manifest: {
      schemaVersion: 1,
      traceId: "trace-example",
      scope: "site",
      origin: "https://example.test",
      origins: ["https://example.test"],
      conversationId: "conversation-example",
      title: "Example task",
      startedAt: 1,
      updatedAt: 2,
      status: "complete",
      complete: true,
      integrity: { complete: true, failureReasons: [], truncated: false },
      coverage: "origin-only",
      partial: false,
      taskOutcome: "not_evaluated",
      runCount: 1,
      bytes: 200,
    },
    events: [
      {
        id: "event-1",
        traceRecordId: "record-1",
        traceId: "trace-example",
        scope: "site",
        storageOrigin: "https://example.test",
        origin: "https://example.test",
        runId: "run-example",
        parentRunId: "",
        sessionId: "session-example",
        conversationId: "conversation-example",
        taskCycleId: "message-example",
        writerId: "writer-example",
        sequence: 1,
        timestamp: 1,
        type: "model.request",
        data: { prompt: { $chunks: ["payload-hash"], encoding: "text" } },
        missing: false,
        redacted: false,
      },
    ],
    payloads: [
      {
        id: "record-1:payload-hash",
        traceRecordId: "record-1",
        hash: "payload-hash",
        text: "sensitive page text",
        bytes: 19,
      },
    ],
  };
}

describe("trajectory export", () => {
  it("builds the documented files and preserves payload references", () => {
    const files = trajectoryExportFiles(snapshot());
    expect(files.map(({ path }) => path)).toEqual([
      "report.json",
      "viewer.html",
      "manifest.json",
      "events.jsonl",
      "summary.md",
      "README.md",
      "restore.js",
      "payloads/payload-hash.txt",
    ]);
    expect(files.find(({ path }) => path === "restore.js")?.content).toContain("restoreTrajectory");
    expect(files.find(({ path }) => path === "events.jsonl")?.content).toContain("payload-hash");
    expect(files.find(({ path }) => path === "report.json")?.content).toContain(
      "web-assist-trajectory-report",
    );
    expect(files.find(({ path }) => path === "viewer.html")?.content).toContain(
      "connect-src 'none'",
    );
    expect(files.find(({ path }) => path === "viewer.html")?.content).toContain("不发送网络请求");
  });

  it("writes a valid stored ZIP directory with UTF-8 file names", async () => {
    const blob = await buildTrajectoryZip(snapshot());
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const view = new DataView(bytes.buffer);
    expect(blob.type).toBe("application/zip");
    expect(view.getUint32(0, true)).toBe(0x04034b50);
    const localNames: string[] = [];
    let offset = 0;
    while (view.getUint32(offset, true) === 0x04034b50) {
      const compressedSize = view.getUint32(offset + 18, true);
      const nameLength = view.getUint16(offset + 26, true);
      const extraLength = view.getUint16(offset + 28, true);
      const nameStart = offset + 30;
      localNames.push(new TextDecoder().decode(bytes.subarray(nameStart, nameStart + nameLength)));
      offset = nameStart + nameLength + extraLength + compressedSize;
    }
    expect(localNames).toContain("manifest.json");
    expect(localNames).toContain("payloads/payload-hash.txt");
    expect(view.getUint32(bytes.byteLength - 22, true)).toBe(0x06054b50);
  });

  it("bundles every trace from one conversation without overwriting trace files", async () => {
    const first = snapshot();
    const second = snapshot();
    second.manifest.traceId = "trace-second";
    second.manifest.title = "Second task";
    const files = trajectoryExportFiles(first);
    const bundle = await buildTrajectoryZip([first, second]);
    const bytes = new Uint8Array(await bundle.arrayBuffer());
    const view = new DataView(bytes.buffer);
    const names: string[] = [];
    let offset = 0;
    while (view.getUint32(offset, true) === 0x04034b50) {
      const compressedSize = view.getUint32(offset + 18, true);
      const nameLength = view.getUint16(offset + 26, true);
      const extraLength = view.getUint16(offset + 28, true);
      const nameStart = offset + 30;
      names.push(new TextDecoder().decode(bytes.subarray(nameStart, nameStart + nameLength)));
      offset = nameStart + nameLength + extraLength + compressedSize;
    }

    expect(files).toHaveLength(8);
    expect(names).toContain("manifest.json");
    expect(names).toContain("traces/001-trace-example/manifest.json");
    expect(names).toContain("traces/002-trace-second/manifest.json");
    expect(names).toContain("report.json");
    expect(names).toContain("viewer.html");
  });

  it("marks a missing payload reference incomplete in the manifest", () => {
    const broken = snapshot();
    broken.payloads = [];
    const files = trajectoryExportFiles(broken);
    const manifest = JSON.parse(
      files.find(({ path }) => path === "manifest.json")?.content ?? "{}",
    ) as {
      complete: boolean;
      status: string;
      integrity: { missingPayloadIds: string[] };
    };
    expect(manifest.complete).toBe(false);
    expect(manifest.status).toBe("incomplete");
    expect(manifest.integrity.missingPayloadIds).toEqual(["payload-hash"]);
    const report = JSON.parse(
      files.find(({ path }) => path === "report.json")?.content ?? "{}",
    ) as {
      runs: Array<{ recordingComplete: boolean }>;
    };
    expect(report.runs[0]?.recordingComplete).toBe(false);
  });

  it("builds a decoded report with measured usage and leaves business success unevaluated", () => {
    const value = snapshot();
    const base = value.events[0];
    if (!base) throw new Error("fixture event is missing");
    value.events = [
      {
        ...base,
        type: "run_start",
        sequence: 1,
        timestamp: 1,
        data: {
          run: {
            runId: "run-example",
            scriptVersion: "0.71.0",
            mode: "guarded",
            origin: "https://example.test",
          },
          messages: [{ role: "user", content: { $chunks: ["payload-hash"] } }],
        },
      },
      {
        ...base,
        sequence: 2,
        timestamp: 2,
        type: "model.request",
        data: {
          requestId: "request-1",
          model: "test-model",
          request: { messages: [{ role: "user", content: "hello" }] },
          startedAt: 2,
        },
      },
      {
        ...base,
        sequence: 3,
        timestamp: 22,
        type: "model.response",
        data: {
          requestId: "request-1",
          text: "done",
          reasoning: "thinking",
          toolCalls: [],
          usage: { inputTokens: 4, outputTokens: 2, totalTokens: 6 },
          durationMs: 20,
        },
      },
      {
        ...base,
        sequence: 4,
        timestamp: 31,
        type: "run_end",
        data: { status: "completed", durationMs: 30 },
      },
    ];
    const report = buildTrajectoryReport(value);
    const run = report.runs[0];
    if (!run) throw new Error("report run is missing");
    expect(run).toMatchObject({
      scriptVersion: "0.71.0",
      input: [{ role: "user", content: "sensitive page text" }],
      outcome: "completed",
      taskOutcome: "not_evaluated",
      metrics: {
        durationMs: 30,
        modelWorkMs: 20,
        modelCalls: 1,
        inputTokens: 4,
        outputTokens: 2,
        totalTokens: 6,
      },
    });
    expect(run.calls[0]).toMatchObject({ model: "test-model", status: "completed" });
    expect(evaluateTrajectoryRun(run, [{ type: "contentIncludes", value: "done" }]).status).toBe(
      "passed",
    );
    expect(evaluateTrajectoryRun(run, []).status).toBe("not_evaluated");
    expect(() =>
      evaluateTrajectoryRun(run, [{ type: "maxDurationMs", value: Number.NaN }]),
    ).toThrow("必须是有限的非负数");
    expect(compareTrajectoryRuns(run, run).changes).toEqual([]);
    expect(replayTrajectoryRun(run)).toMatchObject({
      mode: "recorded-results-only",
      externalEffectsExecuted: false,
      taskOutcome: "not_evaluated",
      calls: [{ response: { text: "done" } }],
    });
  });

  it("marks truncation, storage gaps and provider failures as incomplete/error", () => {
    const value = snapshot();
    value.payloads = [];
    const base = value.events[0];
    if (!base) throw new Error("fixture event is missing");
    value.events = [
      { ...base, type: "run_start", data: { run: { runId: "run-example" }, messages: [] } },
      {
        ...base,
        sequence: 2,
        type: "model.failure",
        data: {
          requestId: "request-1",
          text: "partial",
          truncated: true,
          error: { name: "AbortError" },
        },
      },
    ];
    const run = buildTrajectoryReport(value).runs[0];
    if (!run) throw new Error("report run is missing");
    expect(run.recordingComplete).toBe(false);
    expect(run.calls[0]).toMatchObject({ status: "interrupted", response: { truncated: true } });
    expect(evaluateTrajectoryRun(run, [{ type: "noErrors" }]).status).toBe("failed");
    expect(() => replayTrajectoryRun(run)).toThrow("执行轨迹不完整");
  });

  it("supports cancellation and produces filesystem-safe filenames", async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(
      buildTrajectoryZip(snapshot(), { signal: controller.signal }),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(trajectoryFilename("../unsafe: task?")).toBe("..-unsafe- task--trajectory.zip");
  });
});
