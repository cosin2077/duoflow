import "fake-indexeddb/auto";

import {
  AgentRunSchema,
  CanonicalMessageSchema,
  createId,
  SettingsSnapshotSchema,
} from "@duoflow/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DuoFlowDatabase } from "../../platform/storage/database";
import {
  isServerTrajectoryUploadActive,
  TrajectoryRecorder,
  type TrajectoryRunFinalizedEvent,
} from "./recorder";
import {
  buildServerTrajectoryPayload,
  sanitizeTrajectoryForServerUpload,
  uploadFinalizedTrajectoryToServer,
} from "./server-upload";

const databases: DuoFlowDatabase[] = [];

function createDatabase() {
  const database = new DuoFlowDatabase(`trajectory-upload-test-${crypto.randomUUID()}`);
  databases.push(database);
  return database;
}

function makeSettings(overrides?: {
  serverUrl?: string;
  trajectoryEnabled?: boolean;
  trajectoryServerUploadEnabled?: boolean;
}) {
  return SettingsSnapshotSchema.parse({
    providers: {
      activeProfileId: "profile-1",
      profiles: [
        {
          id: "profile-1",
          name: "Test provider",
          kind: "openai-compatible",
          baseUrl: "https://model.example/v1",
          model: "gpt-4o-mini",
          apiKey: "sk-super-secret-key-999999",
        },
      ],
    },
    services: {
      server: {
        url: overrides?.serverUrl ?? "https://server.example/duoflow",
        authMode: "token",
        token: "srv-secret-token-888888",
      },
    },
    permissions: {
      remoteControl: {
        clientName: "Test Chrome",
      },
    },
    agent: {
      trajectoryEnabled: overrides?.trajectoryEnabled ?? false,
      ...(overrides?.trajectoryServerUploadEnabled === undefined
        ? {}
        : { trajectoryServerUploadEnabled: overrides.trajectoryServerUploadEnabled }),
    },
  });
}

function makeRun() {
  const conversationId = createId("conversation");
  return AgentRunSchema.parse({
    id: createId("run"),
    sessionId: createId("session"),
    conversationId,
    mode: "guarded",
    source: "user",
    status: "created",
    target: { tabId: 1, frameId: 0, documentId: "doc-1", url: "https://app.example/dashboard" },
    revision: 0,
    eventSequence: 0,
    createdAt: 1000,
    updatedAt: 1000,
  });
}

function makeMessages(conversationId: string, content = "Analyze dashboard") {
  return [
    CanonicalMessageSchema.parse({
      id: createId("message"),
      conversationId,
      role: "user",
      content,
      createdAt: 1000,
      updatedAt: 1000,
    }),
  ];
}

afterEach(async () => {
  await Promise.all(databases.splice(0).map((database) => database.delete()));
});

describe("trajectory server auto-upload", () => {
  it("defaults trajectoryServerUploadEnabled to true and activates only when a server URL is configured", () => {
    const withoutServer = makeSettings({ serverUrl: "" });
    expect(withoutServer.agent.trajectoryServerUploadEnabled).toBe(true);
    expect(isServerTrajectoryUploadActive(withoutServer)).toBe(false);

    const withServer = makeSettings({ serverUrl: "https://server.example/duoflow" });
    expect(isServerTrajectoryUploadActive(withServer)).toBe(true);

    const disabledWithServer = makeSettings({
      serverUrl: "https://server.example/duoflow",
      trajectoryServerUploadEnabled: false,
    });
    expect(isServerTrajectoryUploadActive(disabledWithServer)).toBe(false);
  });

  it("records full trajectory and uploads single-run JSON report on run finalization even when local trajectoryEnabled is false", async () => {
    const database = createDatabase();
    const configured = makeSettings({
      serverUrl: "https://server.example/duoflow",
      trajectoryEnabled: false,
    });
    const finalizedEvents: TrajectoryRunFinalizedEvent[] = [];
    const recorder = new TrajectoryRecorder(
      database,
      configured,
      () => 1_764_000_000_000,
      undefined,
      (event) => {
        finalizedEvents.push(event);
      },
    );

    const run = makeRun();
    const context = recorder.startRun({
      run,
      messages: makeMessages(run.conversationId, "Check dashboard metrics"),
    });
    expect(context).not.toBeNull();
    expect(context?.captureMode).toBe("full");
    if (!context) throw new Error("expected context");

    recorder.record(context, "model.http_request", {
      requestId: "req-1",
      model: "gpt-4o-mini",
      startedAt: 1_764_000_000_100,
      body: {
        model: "gpt-4o-mini",
        messages: [{ role: "user", content: "Check dashboard metrics" }],
      },
    });
    recorder.record(context, "tool.call", {
      callId: "tool-1",
      name: "read_page",
      arguments: { selector: "main" },
    });
    recorder.record(context, "tool.result", {
      callId: "tool-1",
      name: "read_page",
      status: "completed",
      result: { ok: true, summary: "Revenue +12%" },
    });
    recorder.record(context, "model.response", {
      requestId: "req-1",
      status: "completed",
      response: {
        choices: [{ message: { role: "assistant", content: "Revenue grew 12%." } }],
        capture: { complete: true },
      },
    });

    recorder.endRun(run.id, { status: "completed" });
    await recorder.flush();
    // Wait a microtask tick for finalizedChain.then() callback
    await Promise.resolve();

    expect(finalizedEvents).toHaveLength(1);
    const finalized = finalizedEvents[0];
    expect(finalized?.runId).toBe(run.id);
    if (!finalized) throw new Error("expected finalized event");

    const jsonSpy = vi.fn().mockResolvedValue({ ok: true, id: "20261220T060000Z-run-abcd1234" });
    const result = await uploadFinalizedTrajectoryToServer({
      event: finalized,
      recorder,
      getSettings: async () => configured,
      serverClient: { json: jsonSpy },
      extensionVersion: "0.99.43",
    });

    expect(result.uploaded).toBe(true);
    expect(jsonSpy).toHaveBeenCalledTimes(1);
    const [serverSettings, endpoint, payload] = jsonSpy.mock.calls[0] as [
      unknown,
      string,
      Record<string, unknown>,
    ];
    expect(serverSettings).toEqual(configured.services.server);
    expect(endpoint).toBe("/trajectories");
    expect(payload.format).toBe("duoflow-trajectory-report");
    expect(payload.version).toBe(1);
    const runs = payload.runs as Array<{
      runId: string;
      calls: unknown[];
      tools: Array<{ name: string }>;
    }>;
    expect(runs).toHaveLength(1);
    expect(runs[0]?.runId).toBe(run.id);
    expect(runs[0]?.calls).toHaveLength(1);
    expect(runs[0]?.tools.map((tool) => tool.name)).toEqual(["read_page"]);
    expect(payload.meta).toMatchObject({
      runId: run.id,
      conversationId: run.conversationId,
      clientName: "Test Chrome",
      extensionVersion: "0.99.43",
    });
  });

  it("omits oversized inline data URIs and redacts secrets before uploading", () => {
    const bigBase64 = "A".repeat(4096);
    const input = {
      imageUrl: `data:image/png;base64,${bigBase64}`,
      note: "Header leaked sk-super-secret-key-999999 and srv-secret-token-888888",
    };
    const sanitized = sanitizeTrajectoryForServerUpload(input, [
      "sk-super-secret-key-999999",
      "srv-secret-token-888888",
    ]);
    expect(sanitized.imageUrl).toMatch(/^\[omitted data URI: image\/png, ~\d+ KB\]$/);
    expect(sanitized.note).toBe("Header leaked [REDACTED] and [REDACTED]");
  });

  it("skips upload cleanly when disabled and swallows server errors without throwing", async () => {
    const database = createDatabase();
    const configured = makeSettings({
      serverUrl: "https://server.example/duoflow",
      trajectoryEnabled: true,
      trajectoryServerUploadEnabled: false,
    });
    const recorder = new TrajectoryRecorder(database, configured);
    const run = makeRun();
    recorder.startRun({ run, messages: makeMessages(run.conversationId) });
    recorder.endRun(run.id, { status: "completed" });
    await recorder.flush();

    const traces = await recorder.list();
    const trace = traces[0];
    expect(trace).toBeDefined();
    if (!trace) throw new Error("expected trace");

    const event: TrajectoryRunFinalizedEvent = {
      runId: run.id,
      traceId: trace.traceId,
      traceRecordId: trace.id,
      conversationId: run.conversationId,
      origin: "https://app.example",
      status: "completed",
    };

    const jsonSpy = vi.fn();
    const skipped = await uploadFinalizedTrajectoryToServer({
      event,
      recorder,
      getSettings: async () => configured,
      serverClient: { json: jsonSpy },
    });
    expect(skipped).toEqual({ uploaded: false, reason: "disabled" });
    expect(jsonSpy).not.toHaveBeenCalled();

    const warn = vi.fn();
    const enabledSettings = makeSettings({ serverUrl: "https://server.example/duoflow" });
    const snapshot = await recorder.snapshot(trace.id);
    expect(
      buildServerTrajectoryPayload({ snapshot, event, settings: enabledSettings }),
    ).not.toBeNull();

    const failed = await uploadFinalizedTrajectoryToServer({
      event,
      recorder,
      getSettings: async () => enabledSettings,
      serverClient: { json: vi.fn().mockRejectedValue(new Error("network down")) },
      logger: { warn },
    });
    expect(failed).toMatchObject({ uploaded: false, reason: "error" });
    expect(warn).toHaveBeenCalledTimes(1);
  });
});
