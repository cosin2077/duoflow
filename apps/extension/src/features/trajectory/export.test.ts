import { readZip } from "../../../e2e/fixtures/zip-reader";

// @vitest-environment node

import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { TaskOutcomeSchema } from "../agent/task-outcome";
import {
  buildTrajectoryReport,
  compareTrajectoryRuns,
  evaluateTrajectoryRun,
  replayTrajectoryRun,
} from "./analysis";
import { buildTrajectoryZip, trajectoryFilename } from "./export";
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
  it("ships a runnable offline expander that restores every request including duplicate positions", async () => {
    const value = snapshot(),
      event = value.events[0];
    if (!event) throw Error("missing");
    const body = {
      model: "test",
      messages: [
        { role: "user", content: "same" },
        { role: "user", content: "same" },
      ],
      tools: null,
      future: { unknown: true },
    };
    value.events = [
      {
        ...event,
        type: "model.http_request",
        data: { requestId: "one", body: JSON.stringify(body) },
      },
    ];
    const files = readZip(new Uint8Array(await (await buildTrajectoryZip(value)).arrayBuffer()));
    const directory = await mkdtemp(path.join(tmpdir(), "web-assist-v3-expand-"));
    try {
      for (const name of ["inputs.jsonl", "session.jsonl", "expand-requests.mjs"]) {
        const bytes = files.get(`conversation-example/${name}`);
        if (!bytes) throw Error("file missing");
        await writeFile(path.join(directory, name), bytes);
      }
      const result = await promisify(execFile)(process.execPath, [
        path.join(directory, "expand-requests.mjs"),
        directory,
      ]);
      expect(JSON.parse(result.stdout).data).toEqual(body);
      const definitions = new TextDecoder()
        .decode(files.get("conversation-example/inputs.jsonl"))
        .trim()
        .split("\n");
      expect(definitions).toHaveLength(2);
      await writeFile(path.join(directory, "inputs.jsonl"), "");
      await expect(
        promisify(execFile)(process.execPath, [
          path.join(directory, "expand-requests.mjs"),
          directory,
        ]),
      ).rejects.toThrow();
      await writeFile(
        path.join(directory, "session.jsonl"),
        JSON.stringify({ type: "error", reason: "request_capture_missing" }) +
          "\n" +
          JSON.stringify({ type: "session_end", complete: false }) +
          "\n",
      );
      const incomplete = await promisify(execFile)(process.execPath, [
        path.join(directory, "expand-requests.mjs"),
        directory,
      ]);
      expect(incomplete.stdout).toBe("");
      expect(incomplete.stderr).toContain("Source recording is incomplete");
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
  it("carries explicit task evidence and its time through ZIP, report and recorded replay", async () => {
    const value = snapshot(),
      event = value.events[0];
    if (!event) throw Error("fixture missing");
    value.events = [
      { ...event, type: "run_start", data: { run: { origin: event.origin } } },
      {
        ...event,
        id: "end",
        sequence: 2,
        timestamp: 2,
        type: "run_end",
        data: { status: "completed" },
      },
    ];
    const outcome = TaskOutcomeSchema.parse({
      runId: event.runId,
      conversationId: event.conversationId,
      taskCycleId: event.taskCycleId,
      origin: event.origin,
      configurationId: crypto.randomUUID(),
      evaluationId: crypto.randomUUID(),
      declaredBy: "trusted-ui",
      scope: "declared-conditions",
      runtimeStatus: "completed",
      status: "fail",
      criteria: [{ kind: "page_text", text: "confirmed" }],
      checks: [
        {
          criterion: { kind: "page_text", text: "confirmed" },
          status: "fail",
          source: "page",
          observedAt: 3,
          reason: "未找到",
          evidence: { found: false },
        },
      ],
      updatedAt: 3,
      reason: "指定条件未通过",
    });
    const previous = {
      ...outcome,
      evaluationId: crypto.randomUUID(),
      updatedAt: 2,
      status: "pass" as const,
    };
    value.taskOutcomes = [previous, outcome];
    const report = buildTrajectoryReport(value),
      run = report.runs[0];
    expect(report.taskOutcome).toBe("fail");
    expect(run?.taskOutcomes).toEqual([previous, outcome]);
    if (!run) throw Error("run missing");
    expect(replayTrajectoryRun(run)).toMatchObject({
      taskOutcome: "fail",
      taskOutcomes: [previous, outcome],
      externalEffectsExecuted: false,
    });
    const files = readZip(new Uint8Array(await (await buildTrajectoryZip(value)).arrayBuffer()));
    const body = files.get("conversation-example/session.jsonl");
    const rows = new TextDecoder()
      .decode(body)
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(rows[0].taskOutcome).toBe("fail");
    expect(rows.filter((row) => row.type === "task_outcome").at(-1)).toMatchObject({
      scope: "declared-conditions",
      observedAt: 3,
      data: { checks: [{ source: "page", observedAt: 3 }] },
    });
    expect(rows.at(-1).taskOutcome).toBe("fail");
  });
  it("marks unavailable referenced data incomplete even without a pre-existing missing flag", async () => {
    const value = snapshot(),
      base = value.events[0];
    if (!base) throw Error("fixture missing");
    value.events = [
      {
        ...base,
        type: "model.http_request",
        missing: false,
        data: { $jsonChunks: ["lost-record"] },
      },
    ];
    value.payloads = [];
    const files = readZip(new Uint8Array(await (await buildTrajectoryZip(value)).arrayBuffer()));
    const rows = new TextDecoder()
      .decode(files.get("conversation-example/session.jsonl"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(rows.at(-1)).toMatchObject({ complete: false });
    expect(JSON.stringify(rows)).toContain("$missing");
  });

  it("keeps model completion separate from response capture truncation", async () => {
    const value = snapshot(),
      base = value.events[0];
    if (!base) throw Error("fixture missing");
    value.events = [
      {
        ...base,
        type: "model.response",
        data: {
          requestId: "wire",
          response: {
            choices: [{ message: { content: "partial" }, finish_reason: "stop" }],
            capture: { complete: false, truncated: true, reason: "capture_limit" },
          },
        },
      },
    ];
    const files = readZip(new Uint8Array(await (await buildTrajectoryZip(value)).arrayBuffer()));
    const rows = new TextDecoder()
      .decode(files.get("conversation-example/session.jsonl"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(rows.find((row) => row.type === "response").status).toBe("completed");
    expect(rows.at(-1)).toMatchObject({ complete: false });
  });

  it("exports one compact JSONL session without report/viewer/payload copies", async () => {
    const value = snapshot();
    const base = value.events[0];
    if (!base) throw Error("fixture event missing");
    value.events = [
      {
        ...base,
        type: "model.http_request",
        data: {
          requestId: "wire1",
          logicalRequestId: "logical1",
          attempt: 1,
          body: JSON.stringify({
            model: "fixture",
            messages: [{ role: "user", content: "hello" }],
          }),
        },
      },
      {
        ...base,
        id: "event2",
        sequence: 2,
        type: "model.response",
        data: {
          requestId: "wire1",
          response: { choices: [{ message: { content: "done" }, finish_reason: "stop" }] },
        },
      },
    ];
    const files = readZip(new Uint8Array(await (await buildTrajectoryZip(value)).arrayBuffer()));
    expect([...files.keys()]).toEqual([
      "conversation-example/inputs.jsonl",
      "conversation-example/FORMAT.md",
      "conversation-example/expand-requests.mjs",
      "conversation-example/session.jsonl",
    ]);
    const rows = new TextDecoder()
      .decode(files.get("conversation-example/session.jsonl"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(rows[0]).toMatchObject({ type: "session", version: 3 });
    expect(rows[1]).toMatchObject({
      type: "request",
      id: "wire1",
      encoding: "input_refs_v1",
      messageIds: expect.any(Array),
      data: {},
    });
    expect(rows.at(-1)).toMatchObject({
      type: "session_end",
      complete: true,
      taskOutcome: "not_evaluated",
    });
  });
  it("groups all runs in a conversation and omits empty observation categories", async () => {
    const first = snapshot(),
      second = snapshot();
    second.manifest.traceId = "trace-second";
    second.events = second.events.map((e) => ({
      ...e,
      id: "event-second",
      traceId: "trace-second",
      runId: "run-second",
    }));
    const files = readZip(
      new Uint8Array(await (await buildTrajectoryZip([first, second])).arrayBuffer()),
    );
    expect([...files.keys()]).toEqual([
      "conversation-example/inputs.jsonl",
      "conversation-example/FORMAT.md",
      "conversation-example/expand-requests.mjs",
      "conversation-example/session.jsonl",
    ]);
    expect(new TextDecoder().decode(files.get("conversation-example/session.jsonl"))).toContain(
      "run-second",
    );
  });
  it("deduplicates actual image bytes and emits tool/DOM/mouse/network JSONL streams", async () => {
    const value = snapshot(),
      base = value.events[0];
    if (!base) throw Error("fixture missing");
    const image = "data:image/png;base64,aW1hZ2U=";
    value.events = [
      {
        ...base,
        type: "model.http_request",
        data: {
          requestId: "wire",
          body: JSON.stringify({
            messages: [
              {
                role: "user",
                content: [
                  { type: "image_url", image_url: { url: image } },
                  { type: "image_url", image_url: { url: image } },
                ],
              },
            ],
          }),
        },
      },
      ...(["tool.call", "browser.dom", "browser.mouse", "browser.network"] as const).map(
        (type, i) => ({
          ...base,
          id: `event-${i}`,
          sequence: i + 2,
          type,
          data: {
            source: "page",
            kind: "fixture",
            name: "click_at",
            callId: "call1",
            protocol: "fetch",
            url: "https://example.test",
          },
        }),
      ),
    ];
    const files = readZip(new Uint8Array(await (await buildTrajectoryZip(value)).arrayBuffer()));
    expect([...files.keys()].filter((path) => path.includes("/assets/"))).toHaveLength(1);
    expect([...files.keys()].filter((path) => path.endsWith(".jsonl"))).toHaveLength(6);
    const asset = [...files].find(([name]) => name.includes("/assets/"));
    expect(new TextDecoder().decode(asset?.[1])).toBe("image");
    const body = new TextDecoder().decode(files.get("conversation-example/inputs.jsonl"));
    expect(body).not.toContain(image);
    expect(body.match(/assets\/[a-f0-9]+\.png/gu)).toHaveLength(2);
  });
  it("marks truncated/missing payloads and pending attempts without claiming business success", async () => {
    const value = snapshot(),
      base = value.events[0];
    if (!base) throw Error("fixture missing");
    value.manifest.complete = false;
    value.events = [
      {
        ...base,
        type: "model.http_request",
        missing: true,
        data: { requestId: "wire", body: { $chunks: ["missing"] } },
      },
    ];
    value.payloads = [];
    const files = readZip(new Uint8Array(await (await buildTrajectoryZip(value)).arrayBuffer()));
    const text = new TextDecoder().decode(files.get("conversation-example/session.jsonl"));
    expect(text).toContain('"phase":"pending"');
    expect(text).toContain('"complete":false');
  });
  it.each([{ $chunks: ["absent"] }, "data:image/png;base64,a="])(
    "marks session integrity when a later tool category contains unavailable data",
    async (invalid) => {
      const value = snapshot(),
        base = value.events[0];
      if (!base) throw Error("fixture missing");
      value.events.push({
        ...base,
        id: "later-tool",
        sequence: 2,
        type: "tool.call",
        data: { callId: "call", arguments: { asset: invalid } },
      });
      const files = readZip(new Uint8Array(await (await buildTrajectoryZip(value)).arrayBuffer()));
      for (const [name, bytes] of files)
        if (name.endsWith(".jsonl") && !name.endsWith("/inputs.jsonl")) {
          const rows = new TextDecoder()
            .decode(bytes)
            .trim()
            .split("\n")
            .map((line) => JSON.parse(line));
          expect(rows.at(-1)).toMatchObject({ complete: false });
        }
    },
  );
  it("compresses repeated history while retaining every actual request", async () => {
    const value = snapshot(),
      base = value.events[0];
    if (!base) throw Error("fixture missing");
    value.events = Array.from({ length: 24 }, (_, i) => ({
      ...base,
      id: `event-${i}`,
      sequence: i + 1,
      type: "model.http_request",
      data: {
        requestId: `wire${i}`,
        body: JSON.stringify({ messages: [{ role: "user", content: "history".repeat(20000) }] }),
      },
    }));
    const blob = await buildTrajectoryZip(value);
    expect(blob.size).toBeLessThan(100000);
    const files = readZip(new Uint8Array(await blob.arrayBuffer()));
    expect(
      new TextDecoder()
        .decode(files.get("conversation-example/session.jsonl"))
        .match(/"type":"request"/gu),
    ).toHaveLength(24);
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
