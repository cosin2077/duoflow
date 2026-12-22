import "fake-indexeddb/auto";

import {
  AgentRunSchema,
  CanonicalMessageSchema,
  createId,
  RunEventSchema,
  SettingsSnapshotSchema,
} from "@duoflow/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DuoFlowDatabase } from "../../platform/storage/database";
import { TaskOutcomeSchema, taskOutcomeKey } from "../agent/task-outcome";
import { buildTrajectoryReport } from "./analysis";
import { TrajectoryRecorder } from "./recorder";

const databases: DuoFlowDatabase[] = [];

function createDatabase() {
  const database = new DuoFlowDatabase(`trajectory-test-${crypto.randomUUID()}`);
  databases.push(database);
  return database;
}

function settings(enabled: boolean, scope: "site" | "global" = "site") {
  return SettingsSnapshotSchema.parse({
    providers: {
      activeProfileId: "profile-1",
      profiles: [
        {
          id: "profile-1",
          name: "Test provider",
          kind: "openai-compatible",
          baseUrl: "https://model.example/v1",
          model: "test-model",
          apiKey: "trajectory-secret-value",
        },
      ],
    },
    services: {
      search: { provider: "anysearch", apiKey: "trajectory-header-secret", endpoint: "" },
    },
    agent: {
      trajectoryEnabled: enabled,
      trajectoryScope: scope,
    },
  });
}

function run(_label: string, url = "https://one.example/path?token=private") {
  const conversationId = createId("conversation");
  return AgentRunSchema.parse({
    id: createId("run"),
    sessionId: createId("session"),
    conversationId,
    mode: "guarded",
    source: "user",
    status: "created",
    target: { tabId: 1, frameId: 0, documentId: `document-${_label}`, url },
    revision: 0,
    eventSequence: 0,
    createdAt: 1,
    updatedAt: 1,
  });
}

function messages(conversationId: string, content = "用户任务") {
  return [
    CanonicalMessageSchema.parse({
      id: createId("message"),
      conversationId,
      role: "user",
      content,
      createdAt: 1,
      updatedAt: 1,
    }),
  ];
}

afterEach(async () => {
  await Promise.all(databases.splice(0).map((database) => database.delete()));
});

describe("TrajectoryRecorder", () => {
  it("keeps the matching response and reasoning with the latest wire request", async () => {
    const database = createDatabase();
    const configured = settings(false);
    configured.agent.llmRequestRecordingEnabled = true;
    const recorder = new TrajectoryRecorder(database, configured);
    const agentRun = run("request-response");
    const context = recorder.startRun({
      run: agentRun,
      messages: messages(agentRun.conversationId),
    });
    if (!context) throw Error("missing context");
    recorder.record(context, "model.http_request", {
      requestId: "attempt-1",
      body: {
        model: "fixture",
        messages: [{ role: "system", content: "rules" }],
        tools: [{ type: "function", function: { name: "search" } }],
      },
    });
    recorder.record(context, "model.response", {
      requestId: "attempt-1",
      status: "completed",
      reasoning: "reasoning text",
      response: {
        choices: [
          {
            message: { role: "assistant", content: "answer", reasoning_content: "reasoning text" },
          },
        ],
        capture: { complete: true },
      },
    });
    recorder.endRun(agentRun.id);
    await recorder.flush();
    const exported = (await recorder.latestRequest(agentRun.conversationId)).record;
    expect(exported.body).toMatchObject({
      messages: [{ role: "system", content: "rules" }],
      tools: [{ function: { name: "search" } }],
    });
    expect(exported.response).toMatchObject({
      reasoning: "reasoning text",
      response: { choices: [{ message: { reasoning_content: "reasoning text" } }] },
    });
    await recorder.dispose();
  });
  it("settles a closing recording within five seconds when auxiliary work never finishes", async () => {
    const database = createDatabase(),
      recorder = new TrajectoryRecorder(database, settings(true));
    const agentRun = run("bounded-close"),
      context = recorder.startRun({ run: agentRun, messages: messages(agentRun.conversationId) });
    if (!context) throw Error("missing context");
    await recorder.flush();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      recorder.record(context, "run.auxiliary.start", { kind: "reflection" });
      recorder.endRun(agentRun.id, { status: "failed" });
      await vi.advanceTimersByTimeAsync(5000);
      await recorder.flush();
      const snapshot = await recorder.snapshot(context.traceRecordId);
      expect(snapshot.manifest.status).toBe("incomplete");
      expect(snapshot.manifest.integrity.failureReasons).toContain("auxiliary_timeout");
      expect(snapshot.events.find((event) => event.type === "run_end")?.data).toMatchObject({
        status: "failed",
        auxiliaryPending: 1,
        recordingIncomplete: true,
      });
      expect(recorder.contextForRun(agentRun.id)).toBeUndefined();
    } finally {
      vi.useRealTimers();
      await recorder.dispose();
    }
  });
  it("redacts credentials discovered in request metadata before input definitions persist", async () => {
    const database = createDatabase(),
      recorder = new TrajectoryRecorder(database, settings(true));
    const agentRun = run("metadata-secrets"),
      context = recorder.startRun({ run: agentRun, messages: messages(agentRun.conversationId) });
    if (!context) throw Error("missing context");
    const secret = "unconfigured-fixture-credential";
    recorder.record(context, "model.http_request", {
      requestId: "one",
      headers: { authorization: `Bearer ${secret}` },
      body: { messages: [{ role: "user", content: `text contains ${secret}` }] },
    });
    recorder.endRun(agentRun.id);
    await recorder.flush();
    expect(JSON.stringify(await database.trajectoryPayloads.toArray())).not.toContain(secret);
    expect(
      JSON.stringify((await recorder.latestRequest(agentRun.conversationId)).record.body),
    ).not.toContain(secret);
    await recorder.dispose();
  });
  it("rejects total queued inputs over the bound even if each string is individually allowed", async () => {
    const database = createDatabase(),
      recorder = new TrajectoryRecorder(database, settings(true));
    const agentRun = run("queue-size"),
      context = recorder.startRun({ run: agentRun, messages: messages(agentRun.conversationId) });
    if (!context) throw Error("missing context");
    await recorder.flush();
    const part = "x".repeat(24 * 1024 * 1024);
    recorder.record(context, "model.http_request", {
      requestId: "large",
      body: { messages: [{ content: part }, { content: part }, { content: part }] },
    });
    expect(recorder.activeContexts()).toHaveLength(0);
    expect(
      (await recorder.snapshot(context.traceRecordId)).manifest.integrity.failureReasons,
    ).toContain("pending_queue_limit");
    expect(await database.trajectoryPayloads.count()).toBe(0);
    await recorder.dispose();
  });
  it("deduplicates v3 definitions across Worker recreation and retries an aborted transaction atomically", async () => {
    const database = createDatabase(),
      configured = settings(true),
      first = new TrajectoryRecorder(database, configured);
    const agentRun = run("v3"),
      input = messages(agentRun.conversationId),
      body = {
        messages: [
          { role: "user", content: "same task" },
          { role: "user", content: "same task" },
        ],
        tools: [],
        model: "model",
      };
    const context = first.startRun({ run: agentRun, messages: input });
    if (!context) throw Error("context missing");
    await first.flush();
    const put = vi
      .spyOn(database.trajectoryEvents, "put")
      .mockRejectedValueOnce(new DOMException("retry this transaction", "AbortError"));
    first.record(context, "model.http_request", { requestId: "first", body });
    first.endRun(agentRun.id);
    await first.flush();
    put.mockRestore();
    await first.dispose();
    const second = new TrajectoryRecorder(database, configured),
      next = { ...agentRun, id: createId("run") };
    const nextContext = second.startRun({ run: next, messages: input });
    if (!nextContext) throw Error("context missing");
    second.record(nextContext, "model.http_request", { requestId: "second", body });
    second.endRun(next.id);
    await second.flush();
    expect(
      (await database.trajectoryPayloads.toArray()).filter((row) => /^[mt]_/.test(row.hash)),
    ).toHaveLength(2);
    expect(
      (await database.trajectoryEvents.toArray()).filter(
        (row) => row.type === "model.http_request",
      ),
    ).toHaveLength(2);
    const snapshot = await second.snapshot(nextContext.traceRecordId);
    expect(snapshot.manifest.integrity.failureReasons).toEqual([]);
    expect((await second.latestRequest(agentRun.conversationId)).record.body).toEqual(body);
    await second.dispose();
  });
  it("rejects corrupted immutable v3 input definitions rather than exporting a wrong latest request", async () => {
    const database = createDatabase(),
      recorder = new TrajectoryRecorder(database, settings(true));
    const agentRun = run("v3-corrupt"),
      context = recorder.startRun({ run: agentRun, messages: messages(agentRun.conversationId) });
    if (!context) throw Error("missing");
    recorder.record(context, "model.http_request", {
      requestId: "corrupt",
      body: { messages: [{ role: "user", content: "original" }] },
    });
    recorder.endRun(agentRun.id);
    await recorder.flush();
    const row = await database.trajectoryPayloads
      .filter((row) => row.hash.startsWith("m_"))
      .first();
    if (!row) throw Error("definition missing");
    const definition = JSON.parse(row.text);
    definition.data.content = "corrupt";
    await database.trajectoryPayloads.put({ ...row, text: JSON.stringify(definition) });
    await expect(recorder.latestRequest(agentRun.conversationId)).rejects.toThrow(
      "输入定义缺失或损坏",
    );
    expect((await recorder.snapshot(context.traceRecordId)).manifest.complete).toBe(false);
    await recorder.dispose();
  });
  it("exports only independently saved outcomes bound to the recorded run and task, with secrets redacted", async () => {
    const database = createDatabase(),
      recorder = new TrajectoryRecorder(database, settings(true), () => 100);
    const agentRun = run("outcomes"),
      input = messages(agentRun.conversationId);
    const context = recorder.startRun({ run: agentRun, messages: input });
    if (!context) throw Error("recording context missing");
    recorder.endRun(context.runId, { status: "completed" });
    const outcome = TaskOutcomeSchema.parse({
      runId: context.runId,
      conversationId: context.conversationId,
      taskCycleId: context.taskCycleId,
      origin: context.origin,
      configurationId: crypto.randomUUID(),
      evaluationId: crypto.randomUUID(),
      declaredBy: "trusted-ui",
      scope: "declared-conditions",
      runtimeStatus: "completed",
      status: "pass",
      criteria: [{ kind: "page_text", text: "trajectory-secret-value" }],
      checks: [
        {
          criterion: { kind: "page_text", text: "trajectory-secret-value" },
          status: "pass",
          source: "page",
          observedAt: 100,
          reason: "独立读取",
          evidence: { found: true },
        },
      ],
      updatedAt: 100,
      reason: "指定条件通过",
    });
    await database.globalState.put({
      key: taskOutcomeKey(context.conversationId, context.taskCycleId),
      value: outcome,
      updatedAt: 100,
    });
    await database.globalState.put({
      key: taskOutcomeKey(context.conversationId, "other-task"),
      value: { ...outcome, taskCycleId: "other-task", status: "fail" },
      updatedAt: 100,
    });
    const snapshot = await recorder.snapshot(context.traceRecordId);
    expect(snapshot.manifest.taskOutcome).toBe("pass");
    expect(snapshot.taskOutcomes).toHaveLength(1);
    expect(snapshot.taskOutcomes?.[0]?.checks[0]?.observedAt).toBe(100);
    expect(JSON.stringify(snapshot.taskOutcomes)).not.toContain("trajectory-secret-value");
    await recorder.dispose();
  });
  it("keeps recording disabled by default and does not create data", async () => {
    const database = createDatabase();
    const recorder = new TrajectoryRecorder(
      database,
      SettingsSnapshotSchema.parse({ providers: { profiles: [] } }),
    );

    const agentRun = run("disabled");
    expect(
      recorder.startRun({ run: agentRun, messages: messages(agentRun.conversationId) }),
    ).toBeNull();
    await recorder.flush();
    await expect(database.trajectoryTraces.count()).resolves.toBe(0);
  });

  it("retire old detailed SSE preferences and never persists new frame/checkpoint copies", async () => {
    const database = createDatabase();
    const recorder = new TrajectoryRecorder(database, settings(true));
    const agentRun = run("retired");
    const context = recorder.startRun({
      run: agentRun,
      messages: messages(agentRun.conversationId),
    });
    expect(context).toBeTruthy();
    expect(recorder.record(agentRun.id, "model.sse", { data: "fixture" })).toBe(false);
    expect(recorder.record(agentRun.id, "model.checkpoint", { text: "fixture" })).toBe(false);
    await recorder.flush();
    expect((await database.trajectoryEvents.toArray()).some((e) => e.type === "model.sse")).toBe(
      false,
    );
  });

  it("redacts credentials inside one aggregate response", async () => {
    const database = createDatabase();
    const recorder = new TrajectoryRecorder(database, settings(true));
    const agentRun = run("raw-sse");
    const context = recorder.startRun({
      run: agentRun,
      messages: messages(agentRun.conversationId),
    });
    if (!context) throw new Error("recording context missing");

    recorder.record(context, "model.response", {
      data: JSON.stringify({ choices: [{ delta: { content: "trajectory-secret-value" } }] }),
    });
    recorder.endRun(context.runId);
    await recorder.flush(context.traceRecordId);

    const snapshot = await recorder.snapshot(context.traceRecordId);
    expect(JSON.stringify(snapshot)).not.toContain("trajectory-secret-value");
    expect(snapshot.events.find((event) => event.type === "model.response")?.redacted).toBe(true);
    await recorder.dispose();
  });

  it("persists a completed run and leaves its task outcome unevaluated", async () => {
    const database = createDatabase();
    const recorder = new TrajectoryRecorder(database, settings(true), () => 100);
    const agentRun = run("complete");
    const context = recorder.startRun({
      run: agentRun,
      messages: messages(agentRun.conversationId),
    });
    expect(context).not.toBeNull();
    if (!context) throw new Error("recording context missing");

    recorder.record(context, "tool.call", { name: "page_snapshot", arguments: { limit: 20 } });
    recorder.endRun(context.runId, { status: "completed", result: "finished" });
    await recorder.flush(context.traceRecordId);

    const snapshot = await recorder.snapshot(context.traceRecordId);
    expect(snapshot.manifest.status).toBe("complete");
    expect(snapshot.manifest.runCount).toBe(1);
    expect(snapshot.manifest.taskOutcome).toBe("not_evaluated");
    expect(snapshot.events.map((event) => event.type)).toEqual([
      "run_start",
      "tool.call",
      "run_end",
    ]);
    await recorder.dispose();
  });

  it("redacts configured credentials and de-duplicates large payload chunks", async () => {
    const database = createDatabase();
    const recorder = new TrajectoryRecorder(database, settings(true));
    const agentRun = run("redact");
    const context = recorder.startRun({
      run: agentRun,
      messages: messages(agentRun.conversationId, "token=trajectory-secret-value"),
    });
    expect(context).not.toBeNull();
    if (!context) throw new Error("recording context missing");
    const repeated = `page text ${"x".repeat(1_400)}`;
    recorder.record(context, "model.request", {
      headers: { Authorization: "Bearer trajectory-header-secret" },
      prompt: repeated,
    });
    recorder.record(context, "model.request.retry", { prompt: repeated });
    recorder.endRun(context.runId);
    await recorder.flush(context.traceRecordId);

    const snapshot = await recorder.snapshot(context.traceRecordId);
    const serialized = JSON.stringify({
      snapshot,
      rows: await database.trajectoryTraces.toArray(),
    });
    expect(serialized).not.toContain("trajectory-secret-value");
    expect(serialized).not.toContain("trajectory-header-secret");
    expect(snapshot.payloads).toHaveLength(1);
    expect(snapshot.events.some((event) => event.redacted)).toBe(true);
    await recorder.dispose();
  });

  it("does not prune ended traces when a repeated payload is already stored", async () => {
    const database = createDatabase();
    const configured = settings(true);
    configured.agent.trajectoryMaxMiB = 8;
    const recorder = new TrajectoryRecorder(database, configured, () => 100);
    const activeRun = run("deduplicated-quota-active");
    const active = recorder.startRun({
      run: activeRun,
      messages: messages(activeRun.conversationId),
    });
    if (!active) throw new Error("active recording context missing");
    const repeatedPayload = `large-page-body:${"x".repeat(64 * 1024)}`;
    recorder.record(active, "payload.first", { body: repeatedPayload });
    await recorder.flush(active.traceRecordId);
    const payloadHashesBeforeDuplicate = await database.trajectoryPayloads
      .where("traceRecordId")
      .equals(active.traceRecordId)
      .toArray()
      .then((payloads) => payloads.map(({ hash }) => hash).sort());

    const endedRun = run("deduplicated-quota-ended");
    const ended = recorder.startRun({ run: endedRun, messages: messages(endedRun.conversationId) });
    if (!ended) throw new Error("ended recording context missing");
    recorder.endRun(ended.runId);
    await recorder.flush(ended.traceRecordId);

    const activeRow = await database.trajectoryTraces.get(active.traceRecordId);
    expect(activeRow).toBeDefined();
    await database.trajectoryTraces.update(ended.traceRecordId, {
      bytes: 8 * 1024 * 1024 - (activeRow?.bytes ?? 0) - 32 * 1024,
    });

    recorder.record(active, "payload.duplicate", { body: repeatedPayload });
    await recorder.flush(active.traceRecordId);
    const payloadHashesAfterDuplicate = await database.trajectoryPayloads
      .where("traceRecordId")
      .equals(active.traceRecordId)
      .toArray()
      .then((payloads) => payloads.map(({ hash }) => hash).sort());

    await expect(database.trajectoryTraces.get(ended.traceRecordId)).resolves.toBeDefined();
    expect(payloadHashesAfterDuplicate).toEqual(payloadHashesBeforeDuplicate);
    recorder.endRun(active.runId);
    await recorder.dispose();
  });

  it("evicts the oldest ended trace for quota but keeps active traces", async () => {
    const database = createDatabase();
    const configured = settings(true);
    configured.agent.trajectoryMaxMiB = 8;
    const recorder = new TrajectoryRecorder(database, configured, () => 100);
    const oldRun = run("quota-oldest");
    const old = recorder.startRun({ run: oldRun, messages: messages(oldRun.conversationId) });
    if (!old) throw Error("old trace context missing");
    recorder.record(old, "tool.raw_result", {
      name: "page_snapshot",
      result: `old payload ${"x".repeat(3_000)}`,
    });
    recorder.endRun(old.runId, { status: "completed" });
    await recorder.flush(old.traceRecordId);
    expect((await recorder.snapshot(old.traceRecordId)).payloads.length).toBeGreaterThan(0);

    const activeRun = run("quota-active");
    const active = recorder.startRun({
      run: activeRun,
      messages: messages(activeRun.conversationId),
    });
    if (!active) throw Error("active trace context missing");
    await recorder.flush(active.traceRecordId);
    const activeRow = await database.trajectoryTraces.get(active.traceRecordId);
    if (!activeRow) throw Error("active trace row missing");
    await database.trajectoryTraces.update(old.traceRecordId, {
      bytes: 8 * 1024 * 1024 - activeRow.bytes - 1,
      updatedAt: 1,
    });

    const freshRun = run("quota-fresh");
    const fresh = recorder.startRun({
      run: freshRun,
      messages: messages(freshRun.conversationId),
    });
    if (!fresh) throw Error("fresh trace context missing");
    recorder.record(fresh, "tool.call", { name: "page_snapshot" });
    await recorder.flush(fresh.traceRecordId);

    await expect(database.trajectoryTraces.get(old.traceRecordId)).resolves.toBeUndefined();
    await expect(
      database.trajectoryEvents.where("traceRecordId").equals(old.traceRecordId).count(),
    ).resolves.toBe(0);
    await expect(
      database.trajectoryPayloads.where("traceRecordId").equals(old.traceRecordId).count(),
    ).resolves.toBe(0);
    await expect(database.trajectoryTraces.get(active.traceRecordId)).resolves.toMatchObject({
      activeRuns: [expect.objectContaining({ runId: active.runId })],
    });
    await expect(database.trajectoryTraces.get(fresh.traceRecordId)).resolves.toBeDefined();

    recorder.endRun(active.runId);
    recorder.endRun(fresh.runId, { status: "completed" });
    await recorder.dispose();
  });

  it("marks an un-evictable quota failure incomplete and parks the active trace", async () => {
    const database = createDatabase();
    const configured = settings(true);
    configured.agent.trajectoryMaxMiB = 8;
    let now = 100;
    const failures: string[] = [];
    const recorder = new TrajectoryRecorder(
      database,
      configured,
      () => now,
      (_traceId, reason) => failures.push(reason),
    );
    const agentRun = run("quota-active");
    const context = recorder.startRun({
      run: agentRun,
      messages: messages(agentRun.conversationId),
    });
    if (!context) throw Error("recording context missing");
    await recorder.flush(context.traceRecordId);
    await database.trajectoryTraces.update(context.traceRecordId, { bytes: 8 * 1024 * 1024 });

    recorder.record(context, "tool.call", { name: "must-not-persist" });
    await recorder.flush(context.traceRecordId);
    await vi.waitFor(async () => {
      const trace = await database.trajectoryTraces.get(context.traceRecordId);
      expect(trace?.failureReasons).toContain("quota");
      expect(trace?.complete).toBe(false);
    });
    expect(recorder.activeContexts()).toHaveLength(0);
    expect(failures).toEqual(["quota"]);
    await expect(
      database.trajectoryEvents
        .where("traceRecordId")
        .equals(context.traceRecordId)
        .filter((event) => event.type === "tool.call")
        .count(),
    ).resolves.toBe(0);
    expect(
      recorder.startRun({
        run: { ...agentRun, id: createId("run") },
        messages: messages(agentRun.conversationId),
      }),
    ).toBeNull();

    await database.trajectoryTraces.update(context.traceRecordId, { bytes: 0 });
    now += 30_001;
    const resumedRun = { ...agentRun, id: createId("run") };
    const resumed = recorder.startRun({
      run: resumedRun,
      messages: messages(agentRun.conversationId),
    });
    if (!resumed) throw Error("trace did not recover after quota was freed");
    recorder.record(resumed, "tool.call", { name: "after-quota" });
    await recorder.flush(resumed.traceRecordId);
    expect(
      (
        await database.trajectoryEvents
          .where("traceRecordId")
          .equals(context.traceRecordId)
          .toArray()
      ).some(
        (event) => event.type === "tool.call" && JSON.stringify(event.data).includes("after-quota"),
      ),
    ).toBe(true);
    recorder.endRun(resumedRun.id, { status: "completed" });
    await recorder.flush();
    await recorder.dispose();
  });

  it("discovers event credentials before encoding earlier fields and suppresses incomplete scans", async () => {
    const database = createDatabase();
    const recorder = new TrajectoryRecorder(database, settings(true));
    const agentRun = run("event-secrets");
    const context = recorder.startRun({
      run: agentRun,
      messages: messages(agentRun.conversationId),
    });
    expect(context).not.toBeNull();
    if (!context) throw new Error("recording context missing");

    const earlierEcho = "event-secret-before-key";
    const nestedSecret = "event-secret-in-json";
    const oversizedSecret = "event-secret-after-scan-limit";
    let deeplyNested: unknown = { token: nestedSecret };
    for (let depth = 0; depth < 70; depth += 1) deeplyNested = { child: deeplyNested };
    recorder.record(context, "privacy.echo", {
      echo: earlierEcho,
      padding: Array(5_100).fill(0),
      token: earlierEcho,
    });
    recorder.record(context, "privacy.embedded-json", {
      echo: nestedSecret,
      details: `provider response: ${JSON.stringify({ claimToken: nestedSecret })}`,
    });
    recorder.record(context, "privacy.scan-limit", {
      echo: oversizedSecret,
      nested: deeplyNested,
      token: oversizedSecret,
    });
    recorder.endRun(context.runId);
    await recorder.flush(context.traceRecordId);

    const snapshot = await recorder.snapshot(context.traceRecordId);
    const stored = JSON.stringify({ snapshot, traces: await database.trajectoryTraces.toArray() });
    expect(stored).not.toContain(earlierEcho);
    expect(stored).not.toContain(nestedSecret);
    expect(stored).not.toContain(oversizedSecret);
    expect(snapshot.events.find((event) => event.type === "privacy.echo")?.data).toMatchObject({
      echo: "[REDACTED]",
    });
    expect(
      snapshot.events.find((event) => event.type === "privacy.embedded-json")?.data,
    ).toMatchObject({
      echo: "[REDACTED]",
    });
    expect(snapshot.events.find((event) => event.type === "privacy.scan-limit")).toMatchObject({
      missing: true,
      data: { $missing: true, reason: "redaction_scan_limit" },
    });
    await recorder.dispose();
  });

  it("inherits parent scope and trace identity while keeping site data partitioned by origin", async () => {
    const database = createDatabase();
    const recorder = new TrajectoryRecorder(database, settings(true, "site"));
    const parentRun = run("parent");
    const parent = recorder.startRun({
      run: parentRun,
      messages: messages(parentRun.conversationId),
    });
    expect(parent).not.toBeNull();
    if (!parent) throw new Error("parent context missing");
    const childRun = run("child", "https://two.example/other");
    const child = recorder.startRun({
      run: childRun,
      messages: messages(childRun.conversationId),
      parentRunId: parent.runId,
    });
    expect(child).not.toBeNull();
    if (!child) throw new Error("child context missing");
    expect(child.traceId).toBe(parent.traceId);
    expect(child.scope).toBe("site");
    expect(child.traceRecordId).not.toBe(parent.traceRecordId);

    recorder.endRun(child.runId);
    recorder.endRun(parent.runId);
    await recorder.flush();
    const childSnapshot = await recorder.snapshot(child.traceRecordId);
    expect(childSnapshot.manifest.coverage).toBe("origin-only");
    expect(childSnapshot.manifest.origins).toEqual(["https://two.example"]);
    expect(childSnapshot.events.some((event) => event.type === "external_origin")).toBe(true);
    await recorder.dispose();
  });

  it("restores a live run with its original scope and event sequence after worker restart", async () => {
    const database = createDatabase();
    const first = new TrajectoryRecorder(database, settings(true, "site"));
    const agentRun = run("restore");
    const original = first.startRun({ run: agentRun, messages: messages(agentRun.conversationId) });
    expect(original).not.toBeNull();
    if (!original) throw new Error("recording context missing");
    first.record(original, "context.before_restart", { value: 1 });
    await first.flush(original.traceRecordId);
    await first.dispose();

    const second = new TrajectoryRecorder(database, settings(true, "global"));
    await second.restoreActiveRuns();
    const restored = second.contextForRun(agentRun.id);
    expect(restored?.traceRecordId).toBe(original.traceRecordId);
    expect(restored?.scope).toBe("site");
    expect(
      second.startRun({
        run: agentRun,
        messages: messages(agentRun.conversationId),
        partialStart: true,
      }),
    ).toEqual(restored);
    second.record(agentRun.id, "context.after_restart", { value: 2 });
    second.endRun(agentRun.id);
    await second.flush(original.traceRecordId);
    const snapshot = await second.snapshot(original.traceRecordId);
    expect(snapshot.events.map((event) => event.sequence)).toEqual([1, 2, 3, 4]);
    await second.dispose();
  });

  it("marks an active trace incomplete when recording is disabled and invalidates its context", async () => {
    const database = createDatabase();
    const recorder = new TrajectoryRecorder(database, settings(true));
    const agentRun = run("disabled-live");
    const context = recorder.startRun({
      run: agentRun,
      messages: messages(agentRun.conversationId),
    });
    expect(context).not.toBeNull();
    if (!context) throw new Error("recording context missing");

    recorder.updateSettings(settings(false));
    expect(recorder.record(context, "late.event", { value: true })).toBe(false);
    recorder.endRun(context.runId, { status: "completed" });
    await recorder.flush(context.traceRecordId);
    const snapshot = await recorder.snapshot(context.traceRecordId);
    expect(snapshot.manifest.status).toBe("incomplete");
    expect(snapshot.events.some((event) => event.type === "recording_stopped")).toBe(true);
    expect(snapshot.events.some((event) => event.type === "late.event")).toBe(false);
    await recorder.dispose();
  });

  it("refuses deletion while active and deletes all trace data after completion", async () => {
    const database = createDatabase();
    const recorder = new TrajectoryRecorder(database, settings(true));
    const agentRun = run("remove");
    const context = recorder.startRun({
      run: agentRun,
      messages: messages(agentRun.conversationId),
    });
    expect(context).not.toBeNull();
    if (!context) throw new Error("recording context missing");
    await recorder.flush(context.traceRecordId);
    await expect(recorder.remove(context.traceRecordId)).resolves.toBe(false);
    recorder.endRun(context.runId);
    await recorder.flush(context.traceRecordId);
    await expect(recorder.remove(context.traceRecordId)).resolves.toBe(true);
    await expect(
      database.trajectoryEvents.where("traceRecordId").equals(context.traceRecordId).count(),
    ).resolves.toBe(0);
    await recorder.dispose();
  });
});

describe("actual request snapshots", () => {
  it("uses durable checkpoints to reject stale data after an identity write fails and the Worker restarts", async () => {
    const database = createDatabase(),
      recorder = new TrajectoryRecorder(database, settings(true)),
      active = run("checkpoint");
    let restored: TrajectoryRecorder | undefined;
    const putCheckpoint = async (sequence: number) => {
      await database.runs.put({ ...active, eventSequence: sequence, status: "running" });
      await database.runEvents.put(
        RunEventSchema.parse({
          id: createId("event"),
          runId: active.id,
          sequence,
          type: "transcript_updated",
          payload: { usage: "request-started" },
          createdAt: sequence,
        }),
      );
    };
    try {
      recorder.startRun({ run: active, messages: messages(active.conversationId) });
      await putCheckpoint(1);
      recorder.record(active.id, "model.request_prepared", { sequence: 1 });
      recorder.record(active.id, "model.http_request", {
        requestId: "recorded-first",
        body: { messages: [] },
      });
      await recorder.flush();
      expect((await recorder.latestRequest(active.conversationId)).record.requestId).toBe(
        "recorded-first",
      );
      recorder.endRun(active.id);
      await recorder.flush();
      recorder.updateSettings(settings(false));
      recorder.startRun({ run: active, messages: messages(active.conversationId) });
      await putCheckpoint(2);
      recorder.record(active.id, "model.request_prepared", { sequence: 2 });
      const writing = vi
        .spyOn(database.globalState, "put")
        .mockRejectedValueOnce(Error("fixture identity write failed"));
      try {
        recorder.record(active.id, "model.actual_request", { requestId: "unrecorded-second" });
        await recorder.flush();
      } finally {
        writing.mockRestore();
      }
      await expect(recorder.latestRequest(active.conversationId)).rejects.toThrow("最新");
      restored = new TrajectoryRecorder(database, settings(false));
      await restored.restoreActiveRuns();
      await expect(restored.latestRequest(active.conversationId)).rejects.toThrow("最新");
    } finally {
      await recorder.dispose();
      await restored?.dispose();
    }
  });

  it("keeps terminal reflection capture pending without restarting browser observation", async () => {
    const database = createDatabase(),
      recorder = new TrajectoryRecorder(database, settings(true)),
      active = run("reflection");
    try {
      const context = recorder.startRun({ run: active, messages: messages(active.conversationId) });
      if (!context) throw Error("fixture context missing");
      recorder.record(active.id, "run.auxiliary.start", { kind: "failure_reflection" });
      recorder.endRun(active.id, { status: "failed" });
      expect(recorder.activeContexts()).toHaveLength(0);
      expect(recorder.contextForRun(active.id)).toBe(context);
      recorder.record(active.id, "model.http_request", {
        requestId: "reflection-wire",
        body: { messages: [{ role: "user", content: "reflection" }] },
      });
      recorder.record(active.id, "model.response", {
        requestId: "reflection-wire",
        text: "reflected",
      });
      recorder.record(active.id, "run.auxiliary.end", { kind: "failure_reflection" });
      await recorder.flush();
      expect(recorder.contextForRun(active.id)).toBeUndefined();
      expect((await recorder.snapshot(context.traceRecordId)).manifest.complete).toBe(true);
      expect((await recorder.latestRequest(active.conversationId)).record.requestId).toBe(
        "reflection-wire",
      );
    } finally {
      await recorder.dispose();
    }
  });

  it("redacts known credentials used as object keys before storage and export", async () => {
    const database = createDatabase(),
      recorder = new TrajectoryRecorder(database, settings(true));
    const active = run("key-secret");
    const secret = "trajectory-secret-value";
    const body = {
      messages: [{ role: "user", content: "ordinary" }],
      extra: { [secret]: "ordinary", safe: "retained" },
    };
    const original = JSON.stringify(body);
    try {
      recorder.startRun({ run: active, messages: messages(active.conversationId) });
      recorder.record(active.id, "model.http_request", { requestId: "wire-key", body });
      recorder.record(active.id, "model.response", {
        response: { [secret]: "ordinary", safe: "retained" },
      });
      await recorder.flush();
      const stored = JSON.stringify({
        events: await database.trajectoryEvents.toArray(),
        payloads: await database.trajectoryPayloads.toArray(),
      });
      expect(stored).not.toContain(secret);
      const exported = (await recorder.latestRequest(active.conversationId)).record.body;
      expect(JSON.stringify(exported)).not.toContain(secret);
      expect(exported).toMatchObject({ extra: { safe: "retained" } });
      expect(JSON.stringify(body)).toBe(original);
    } finally {
      await recorder.dispose();
    }
  });
  it("rejects stale snapshots after a later unrecorded request, including after Worker restore", async () => {
    const database = createDatabase(),
      recorder = new TrajectoryRecorder(database, settings(true));
    const first = run("recorded"),
      second = AgentRunSchema.parse({ ...run("unrecorded"), conversationId: first.conversationId });
    let restored: TrajectoryRecorder | undefined;
    try {
      recorder.startRun({ run: first, messages: messages(first.conversationId) });
      recorder.record(first.id, "model.http_request", {
        requestId: "actual-old",
        body: { messages: [{ role: "user", content: "old" }] },
      });
      recorder.endRun(first.id);
      await recorder.flush();
      recorder.updateSettings(settings(false));
      expect(
        recorder.startRun({ run: second, messages: messages(second.conversationId) }),
      ).toBeNull();
      recorder.record(second.id, "model.http_request", {
        requestId: "actual-new",
        body: { messages: [{ role: "user", content: "unrecorded-private" }] },
      });
      await recorder.flush();
      await expect(recorder.latestRequest(first.conversationId)).rejects.toThrow("最新");
      restored = new TrajectoryRecorder(database, settings(false));
      await restored.restoreActiveRuns();
      await expect(restored.latestRequest(first.conversationId)).rejects.toThrow("最新");
      const stored = JSON.stringify({
        events: await database.trajectoryEvents.toArray(),
        payloads: await database.trajectoryPayloads.toArray(),
        state: await database.globalState.toArray(),
      });
      expect(stored).not.toContain("unrecorded-private");
    } finally {
      await recorder.dispose();
      await restored?.dispose();
    }
  });

  it("requires explicit opt-in, preserves a large body/images and selects by committed order across clock rollback", async () => {
    const database = createDatabase();
    let now = 2000;
    const configured = settings(false);
    configured.agent.llmRequestRecordingEnabled = true;
    const recorder = new TrajectoryRecorder(database, configured, () => now);
    const first = run("wire"),
      context = recorder.startRun({ run: first, messages: messages(first.conversationId) });
    if (!context) throw Error("capture not started");
    const body = {
      model: "fixture",
      messages: [
        { role: "user", content: "original".repeat(25000) },
        {
          role: "user",
          content: [{ type: "image_url", image_url: { url: "data:image/png;base64,aW1hZ2U=" } }],
        },
      ],
      tools: [],
      max_tokens: 60000,
    };
    recorder.record(first.id, "model.http_request", {
      requestId: "wire1",
      logicalRequestId: "logical",
      attempt: 1,
      body,
    });
    await recorder.flush();
    const latest = await recorder.latestRequest(first.conversationId);
    expect(latest.record.body).toEqual(body);
    expect(latest.messageCount).toBe(2);
    now = 1000;
    recorder.record(first.id, "model.http_request", {
      requestId: "wire2",
      logicalRequestId: "logical2",
      attempt: 1,
      body: { ...body, max_tokens: 123 },
    });
    await recorder.flush();
    const submitted = (await database.trajectoryEvents.toArray()).filter(
      (event) => event.type === "model.http_request",
    );
    for (const event of submitted)
      await database.trajectoryEvents.update(event.id, {
        recordedOrder: JSON.stringify(event.data).includes("wire1") ? 100 : 1,
      });
    expect((await recorder.latestRequest(first.conversationId)).record).toMatchObject({
      requestId: "wire2",
      body: { max_tokens: 123 },
    });
    recorder.record(first.id, "browser.dom", { private: "must not store" });
    await recorder.flush();
    expect((await database.trajectoryEvents.toArray()).some((e) => e.type === "browser.dom")).toBe(
      false,
    );
    await recorder.dispose();
  });
  it("redacts source literals, escaped and nested credentials before persistence without modifying the submitted body", async () => {
    const database = createDatabase();
    const recorder = new TrajectoryRecorder(database, settings(true));
    const active = run("secrets");
    recorder.startRun({
      run: active,
      messages: messages(active.conversationId, '{"password":"title-private-value"}'),
    });
    const secret = 'source"private';
    const toolArgs = JSON.stringify({
      hook: { source: `async()=>{const token='${secret}';return 1;}` },
    });
    const body = {
      messages: [
        {
          role: "assistant",
          tool_calls: [{ function: { name: "manage_scripts", arguments: toolArgs } }],
        },
        {
          role: "user",
          content: JSON.stringify({
            credentials: [{ value: "nested-private-value" }],
            echo: "nested-private-value",
          }),
        },
      ],
      temperature: 0.7,
    };
    const original = JSON.stringify(body);
    recorder.record(active.id, "model.http_request", { requestId: "secret-wire", body });
    await recorder.flush();
    const stored = JSON.stringify({
      events: await database.trajectoryEvents.toArray(),
      payloads: await database.trajectoryPayloads.toArray(),
      traces: await database.trajectoryTraces.toArray(),
    });
    expect(stored).not.toContain('source\\"private');
    expect(stored).not.toContain("nested-private-value");
    expect(stored).not.toContain("title-private-value");
    expect(JSON.stringify(body)).toBe(original);
    const exported = JSON.stringify(
      (await recorder.latestRequest(active.conversationId)).record.body,
    );
    expect(exported).toContain("REDACTED");
    expect(exported).not.toContain("nested-private-value");
    await recorder.dispose();
  });
  it("does not fall back from an incomplete latest request or select a child conversation", async () => {
    const database = createDatabase();
    const recorder = new TrajectoryRecorder(database, settings(true));
    const parent = run("parent");
    const context = recorder.startRun({ run: parent, messages: messages(parent.conversationId) });
    if (!context) throw Error("missing context");
    recorder.record(parent.id, "model.http_request", {
      requestId: "parent-wire",
      body: { messages: [{ role: "user", content: "parent" }] },
    });
    const child = run("child");
    recorder.startRun({
      run: child,
      messages: messages(child.conversationId),
      parentRunId: parent.id,
    });
    recorder.record(child.id, "model.http_request", {
      requestId: "child-wire",
      body: { messages: [{ role: "user", content: "child" }] },
    });
    await recorder.flush();
    expect((await recorder.latestRequest(parent.conversationId)).record.requestId).toBe(
      "parent-wire",
    );
    recorder.record(parent.id, "model.http_request_missing", {
      requestId: "broken-wire",
      reason: "fixture",
    });
    await recorder.flush();
    await expect(recorder.latestRequest(parent.conversationId)).rejects.toThrow("最新");
    await recorder.dispose();
  });
  it("restores explicitly enabled request-only context and respects disabling across Worker instances", async () => {
    const database = createDatabase(),
      configured = settings(false);
    configured.agent.llmRequestRecordingEnabled = true;
    const first = new TrajectoryRecorder(database, configured);
    const active = run("restart");
    first.startRun({ run: active, messages: messages(active.conversationId) });
    await first.flush();
    const restored = new TrajectoryRecorder(database, configured);
    await restored.restoreActiveRuns();
    expect(restored.contextForRun(active.id)?.captureMode).toBe("requests");
    restored.record(active.id, "model.http_request", {
      requestId: "after-restart",
      body: { messages: [] },
    });
    await restored.flush();
    expect((await restored.latestRequest(active.conversationId)).record.requestId).toBe(
      "after-restart",
    );
    const off = new TrajectoryRecorder(database, settings(false));
    await off.restoreActiveRuns();
    expect(off.activeContexts()).toHaveLength(0);
    await Promise.all([first.dispose(), restored.dispose(), off.dispose()]);
  });
  it("forgets a finished run's parent and logical-id maps but keeps it addressable by session", async () => {
    const database = createDatabase();
    const recorder = new TrajectoryRecorder(database, settings(true));
    const parent = run("parent");
    const child = run("child");
    recorder.startRun({ run: parent, messages: messages(parent.conversationId) });
    const childContext = recorder.startRun({
      run: child,
      messages: messages(child.conversationId),
      parentRunId: parent.id,
    });
    if (!childContext) throw Error("missing child context");
    // 子 run 复用父 trace：logicalIds/parentByRun 会为它建立条目。
    expect(recorder.runIdForSession(parent.sessionId)).toBeDefined();

    recorder.endRun(parent.id, { status: "completed" });
    await recorder.flush();

    // 父 run 结束后不再占着 parentByRun；knownRuns 仍保留，会话仍可定位到 run。
    expect(recorder.runIdForSession(parent.sessionId)).toBeDefined();
    recorder.endRun(child.id, { status: "completed" });
    await recorder.dispose();
  });

  it("resumes a trace once the failure backoff window elapses instead of closing it for good", async () => {
    const database = createDatabase();
    let now = 1000;
    const failures: string[] = [];
    const recorder = new TrajectoryRecorder(
      database,
      settings(true),
      () => now,
      (_traceId, reason) => failures.push(reason),
    );
    const agentRun = run("recover");
    const context = recorder.startRun({
      run: agentRun,
      messages: messages(agentRun.conversationId),
    });
    if (!context) throw Error("missing context");
    await recorder.flush();
    const put = vi
      .spyOn(database.trajectoryEvents, "put")
      .mockRejectedValueOnce(new Error("transient storage failure"));
    recorder.record(context, "tool.call", { name: "first" });
    await recorder.flush();
    put.mockRestore();
    expect(failures).toEqual(["storage_write_failed"]);
    expect(recorder.contextForRun(agentRun.id)).toBeUndefined();
    // Inside the window nothing may be written: the failed event leaves no partial row behind.
    expect(recorder.record(context, "tool.call", { name: "blocked" })).toBe(false);
    expect(
      recorder.startRun({
        run: { ...agentRun, id: createId("run") },
        messages: messages(agentRun.conversationId),
      }),
    ).toBeNull();
    now += 30_001;
    const resumedRun = { ...agentRun, id: createId("run") };
    const resumed = recorder.startRun({
      run: resumedRun,
      messages: messages(agentRun.conversationId),
    });
    if (!resumed) throw Error("recording did not recover after the backoff window");
    expect(resumed.traceRecordId).toBe(context.traceRecordId);
    recorder.record(resumed, "tool.call", { name: "second" });
    recorder.endRun(resumedRun.id, { status: "completed" });
    await recorder.flush();
    const snapshot = await recorder.snapshot(context.traceRecordId);
    expect(
      snapshot.events.filter((event) => event.type === "tool.call").map((e) => e.data),
    ).toEqual([{ name: "second" }]);
    await recorder.dispose();
  });
  it("keeps a trace recoverable across repeated single failures instead of spending its budget", async () => {
    const database = createDatabase();
    let now = 1000;
    const failures: string[] = [];
    const recorder = new TrajectoryRecorder(
      database,
      settings(true),
      () => now,
      (_traceId, reason) => failures.push(reason),
    );
    const agentRun = run("intermittent");
    const first = recorder.startRun({ run: agentRun, messages: messages(agentRun.conversationId) });
    if (!first) throw Error("missing context");
    await recorder.flush();
    for (let round = 0; round < 4; round += 1) {
      const put = vi
        .spyOn(database.trajectoryEvents, "put")
        .mockRejectedValueOnce(new Error("transient storage failure"));
      const active = recorder.startRun({
        run: { ...agentRun, id: createId("run") },
        messages: messages(agentRun.conversationId),
      });
      if (!active) throw Error("recording did not recover after the backoff window");
      recorder.record(active, "tool.call", { round });
      await recorder.flush();
      put.mockRestore();
      now += 300_001;
    }
    expect(failures).toHaveLength(4);
    expect(failures.every((reason) => reason === "storage_write_failed")).toBe(true);
    const lastRun = { ...agentRun, id: createId("run") };
    const last = recorder.startRun({ run: lastRun, messages: messages(agentRun.conversationId) });
    if (!last) throw Error("intermittent failures exhausted the retry budget");
    recorder.record(last, "tool.call", { name: "after-recovery" });
    await recorder.flush();
    expect(
      (await recorder.snapshot(first.traceRecordId)).events.some(
        (event) =>
          event.type === "tool.call" && JSON.stringify(event.data).includes("after-recovery"),
      ),
    ).toBe(true);
    await recorder.dispose();
  });
  it("stops a trace for good after the retry limit and reports the final failure", async () => {
    const database = createDatabase();
    let now = 1000;
    const failures: string[] = [];
    const recorder = new TrajectoryRecorder(
      database,
      settings(true),
      () => now,
      (_traceId, reason) => failures.push(reason),
    );
    const agentRun = run("halt");
    const context = recorder.startRun({
      run: agentRun,
      messages: messages(agentRun.conversationId),
    });
    if (!context) throw Error("missing context");
    await recorder.flush();
    const put = vi
      .spyOn(database.trajectoryEvents, "put")
      .mockRejectedValue(new Error("storage unavailable"));
    // Five consecutive failures is the documented cap: the fifth one halts the trace.
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const active = recorder.startRun({
        run: { ...agentRun, id: createId("run") },
        messages: messages(agentRun.conversationId),
      });
      if (!active) throw Error("trace halted before the retry limit");
      recorder.record(active, "tool.call", { attempt });
      await recorder.flush();
      now += 300_001;
    }
    expect(failures).toHaveLength(5);
    expect(failures.every((reason) => reason === "storage_write_failed")).toBe(true);
    expect(
      recorder.startRun({
        run: { ...agentRun, id: createId("run") },
        messages: messages(agentRun.conversationId),
      }),
    ).toBeNull();
    const trace = await database.trajectoryTraces.get(context.traceRecordId);
    expect(trace?.failureReasons).toContain("recording_stopped_after_failures");
    expect(trace?.status).toBe("incomplete");
    put.mockRestore();
    await recorder.dispose();
  });

  it("preserves safe correlation envelope on redaction_scan_limit so tool/model events do not split", async () => {
    const database = createDatabase();
    const recorder = new TrajectoryRecorder(database, settings(true));
    const active = run("envelope");
    const context = recorder.startRun({
      run: active,
      messages: messages(active.conversationId),
    });
    if (!context) throw Error("missing context");

    // Dynamic computed property write causes ExtensionSourceProtection to fail closed with redaction_scan_limit.
    recorder.record(active.id, "model.start", {
      logicalRequestId: "logical-1",
      model: "aigate::dsv4",
      startedAt: 1000,
    });
    recorder.record(active.id, "model.response", {
      requestId: "req-1",
      logicalRequestId: "logical-1",
      model: "aigate::dsv4",
      finishReason: "tool_calls",
      toolCalls: [{ id: "tc-1", name: "run_js", arguments: { code: "const o={}; o[k]=1;" } }],
    });
    recorder.record(active.id, "tool.call", {
      callId: "tool_dynamic_1",
      name: "run_js",
      status: "dispatched",
      arguments: { code: "const out={}; for (const p of ['/a']) out[p] = secretVal;" },
    });
    recorder.record(active.id, "tool.result", {
      callId: "tool_dynamic_1",
      name: "run_js",
      status: "completed",
      result: { ok: true, observation: "done" },
    });
    recorder.endRun(active.id, { status: "completed" });
    await recorder.flush();

    const snapshot = await recorder.snapshot(context.traceRecordId);
    const toolCallEvent = snapshot.events.find((e) => e.type === "tool.call");
    expect(toolCallEvent).toMatchObject({
      missing: true,
      data: {
        $missing: true,
        reason: "redaction_scan_limit",
        callId: "tool_dynamic_1",
        name: "run_js",
        status: "dispatched",
      },
    });
    // Sensitive / unscanned code must never leak when falling back.
    expect(JSON.stringify(toolCallEvent?.data)).not.toContain("secretVal");

    const report = buildTrajectoryReport(snapshot);
    expect(report.runs).toHaveLength(1);
    expect(report.runs[0]?.calls).toHaveLength(1);
    expect(report.runs[0]?.calls[0]?.model).toBe("aigate::dsv4");
    expect(report.runs[0]?.tools).toHaveLength(1);
    expect(report.runs[0]?.tools[0]).toMatchObject({
      callId: "tool_dynamic_1",
      name: "run_js",
      status: "completed",
    });
    await recorder.dispose();
  });

  it("preserves systemPrompts and toolDefinitions in model.http_request when one message hits redaction_scan_limit", async () => {
    const database = createDatabase();
    const recorder = new TrajectoryRecorder(database, settings(true));
    const active = run("http-partial-fallback");
    const context = recorder.startRun({
      run: active,
      messages: messages(active.conversationId),
    });
    if (!context) throw Error("missing context");

    recorder.record(active.id, "model.start", {
      logicalRequestId: "logical-http-1",
      model: "aigate::dsv4",
      startedAt: 1000,
    });
    recorder.record(active.id, "model.http_request", {
      requestId: "req-http-1",
      logicalRequestId: "logical-http-1",
      attempt: 1,
      model: "aigate::dsv4",
      url: "https://api.example.com/v1/chat/completions",
      method: "POST",
      startedAt: 1005,
      body: {
        model: "aigate::dsv4",
        temperature: 0.2,
        messages: [
          { role: "system", content: "You are DuoFlow system prompt." },
          { role: "user", content: "Check my page." },
          {
            role: "assistant",
            content: "",
            tool_calls: [
              {
                id: "tc_dyn",
                type: "function",
                function: {
                  name: "run_js",
                  arguments: JSON.stringify({
                    code: "const o={}; for (const k of ['x']) o[k] = secretDynVal;",
                  }),
                },
              },
            ],
          },
        ],
        tools: [
          {
            type: "function",
            function: {
              name: "run_js",
              description: "Execute JS",
              parameters: { type: "object", properties: {} },
            },
          },
          {
            type: "function",
            function: {
              name: "switch_tab",
              description: "Switch browser tab",
              parameters: { type: "object", properties: {} },
            },
          },
        ],
      },
    });
    recorder.record(active.id, "model.response", {
      requestId: "req-http-1",
      logicalRequestId: "logical-http-1",
      model: "aigate::dsv4",
      text: "Done.",
      finishReason: "stop",
      usage: { inputTokens: 1200, outputTokens: 50, totalTokens: 1250 },
    });
    recorder.endRun(active.id, { status: "completed" });
    await recorder.flush();

    const snapshot = await recorder.snapshot(context.traceRecordId);
    const serialized = JSON.stringify(snapshot);
    // Unscanned dynamic code must still fail closed and never leak.
    expect(serialized).not.toContain("secretDynVal");

    const report = buildTrajectoryReport(snapshot);
    expect(report.runs).toHaveLength(1);
    expect(report.runs[0]?.calls).toHaveLength(1);
    const sysPrompts = Object.values(report.contextDefinitions?.systemPrompts ?? {});
    const toolDefs = Object.values(report.contextDefinitions?.toolDefinitions ?? {});
    expect(sysPrompts).toHaveLength(1);
    expect(sysPrompts[0]?.text).toBe("You are DuoFlow system prompt.");
    expect(toolDefs).toHaveLength(1);
    expect(toolDefs[0]?.names).toEqual(["run_js", "switch_tab"]);
    expect(report.runs[0]?.calls[0]?.systemPromptHash).toBe(sysPrompts[0]?.hash);
    expect(report.runs[0]?.calls[0]?.toolDefinitionsHash).toBe(toolDefs[0]?.hash);
    await recorder.dispose();
  });
});
