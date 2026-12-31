import "fake-indexeddb/auto";

import {
  AgentRunSchema,
  CanonicalMessageSchema,
  createId,
  SettingsSnapshotSchema,
} from "@duoflow/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DuoFlowDatabase } from "../../platform/storage/database";
import { ServerHttpError } from "../server/types";
import {
  isServerTrajectoryUploadActive,
  TrajectoryRecorder,
  type TrajectoryRunFinalizedEvent,
} from "./recorder";
import {
  buildServerTrajectoryPayload,
  EMERGENCY_FALLBACK_TRAJECTORY_UPLOAD_BYTES,
  enforcePayloadSizeBudget,
  getLastTrajectoryUploadDiagnostic,
  resetTrajectoryUploadStateForTests,
  type ServerTrajectoryUploadPayload,
  sanitizeTrajectoryForServerUpload,
  TRAJECTORY_SERVER_UPLOAD_TIMEOUT_MS,
  type TrajectoryUploadDiagnostic,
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
  resetTrajectoryUploadStateForTests();
  await Promise.all(databases.splice(0).map((database) => database.delete()));
});

describe("trajectory server auto-upload", () => {
  it("defaults trajectoryServerUploadEnabled to false and activates only when opted in with a server URL", () => {
    const withoutServer = makeSettings({ serverUrl: "" });
    expect(withoutServer.agent.trajectoryServerUploadEnabled).toBe(false);
    expect(isServerTrajectoryUploadActive(withoutServer)).toBe(false);

    const withServerDefault = makeSettings({ serverUrl: "https://server.example/duoflow" });
    expect(withServerDefault.agent.trajectoryServerUploadEnabled).toBe(false);
    expect(isServerTrajectoryUploadActive(withServerDefault)).toBe(false);

    const enabledWithServer = makeSettings({
      serverUrl: "https://server.example/duoflow",
      trajectoryServerUploadEnabled: true,
    });
    expect(isServerTrajectoryUploadActive(enabledWithServer)).toBe(true);

    const enabledWithoutServer = makeSettings({
      serverUrl: "",
      trajectoryServerUploadEnabled: true,
    });
    expect(isServerTrajectoryUploadActive(enabledWithoutServer)).toBe(false);
  });

  it("records full trajectory and uploads single-run JSON report on run finalization even when local trajectoryEnabled is false", async () => {
    const database = createDatabase();
    const configured = makeSettings({
      serverUrl: "https://server.example/duoflow",
      trajectoryEnabled: false,
      trajectoryServerUploadEnabled: true,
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

  it("omits oversized inline data URIs and redacts secrets, sensitive keys, Bearer/JWT, and known token prefixes before uploading", () => {
    const bigBase64 = "A".repeat(4096);
    const input = {
      imageUrl: `data:image/png;base64,${bigBase64}`,
      note: "Header leaked sk-super-secret-key-999999 and srv-secret-token-888888",
      authLine: "Authorization: Bearer super_secret_bearer_token_12345",
      jwtLine: "jwt=eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abc123XYZ_-",
      pastedKey:
        "My GitHub PAT is ghp_1234567890abcdefghij123456 and OpenAI sk-proj-abcdefghijklmnopqrstuvwxyz1234",
      nested: {
        password: "my-plain-password",
        cookie: "session_id=topsecret",
        authorization: "Basic dXNlcjpwYXNz",
        safeField: "visible",
      },
      urlWithSecret: "https://api.example/items?access_token=abc999&page=2",
    };
    const sanitized = sanitizeTrajectoryForServerUpload(input, [
      "sk-super-secret-key-999999",
      "srv-secret-token-888888",
    ]);
    expect(sanitized.imageUrl).toMatch(/^\[omitted data URI: image\/png, ~\d+ KB\]$/);
    expect(sanitized.note).toBe("Header leaked [REDACTED] and [REDACTED]");
    expect(sanitized.authLine).not.toContain("super_secret_bearer_token_12345");
    expect(sanitized.jwtLine).not.toContain("eyJhbGci");
    expect(sanitized.pastedKey).not.toContain("ghp_");
    expect(sanitized.pastedKey).not.toContain("sk-proj-");
    expect(sanitized.nested).toEqual({
      password: "[REDACTED]",
      cookie: "[REDACTED]",
      authorization: "[REDACTED]",
      safeField: "visible",
    });
    expect(sanitized.urlWithSecret).toBe(
      "https://api.example/items?access_token=[REDACTED]&page=2",
    );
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
    const enabledSettings = makeSettings({
      serverUrl: "https://server.example/duoflow",
      trajectoryServerUploadEnabled: true,
    });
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

  it("uploads full multi-turn conversation overwrite payload with deduplicated system/tool definitions, contextStats, DB history, and diagnostics", async () => {
    const database = createDatabase();
    const configured = makeSettings({
      serverUrl: "https://server.example/duoflow",
      trajectoryEnabled: false,
      trajectoryServerUploadEnabled: true,
    });
    const finalizedEvents: TrajectoryRunFinalizedEvent[] = [];
    let tick = 1_764_000_000_000;
    const recorder = new TrajectoryRecorder(
      database,
      configured,
      () => (tick += 100),
      undefined,
      (event) => finalizedEvents.push(event),
    );

    const run1 = makeRun();
    const convId = run1.conversationId;
    const run2 = AgentRunSchema.parse({
      ...run1,
      id: createId("run"),
      sessionId: createId("session"),
      createdAt: 2000,
      updatedAt: 2000,
    });

    const msg1 = CanonicalMessageSchema.parse({
      id: createId("message"),
      conversationId: convId,
      role: "user",
      content: "Turn 1: inspect dashboard",
      createdAt: 1000,
      updatedAt: 1000,
    });
    const msg2 = CanonicalMessageSchema.parse({
      id: createId("message"),
      conversationId: convId,
      role: "assistant",
      content: "Dashboard checked.",
      createdAt: 1500,
      updatedAt: 1500,
    });
    const msg3 = CanonicalMessageSchema.parse({
      id: createId("message"),
      conversationId: convId,
      role: "user",
      content: "Turn 2: click export button",
      createdAt: 2000,
      updatedAt: 2000,
    });
    await database.conversations.put({
      id: convId,
      currentRunId: run2.id,
      title: "Dashboard Export Session",
      titleSource: "auto",
      siteOrigin: "https://app.example",
      messageIds: [msg1.id, msg2.id, msg3.id],
      createdAt: 1000,
      updatedAt: 2500,
      revision: 3,
    });
    await database.messages.bulkPut([msg1, msg2, msg3]);
    await database.runs.bulkPut([run1, run2]);

    const sharedSystem = "You are DuoFlow. Never expose sk-super-secret-key-999999.";
    const sharedTools = [
      {
        type: "function",
        function: {
          name: "read_page",
          description: "Read current page",
          parameters: { type: "object", properties: {} },
        },
      },
      {
        type: "function",
        function: {
          name: "click_element",
          description: "Click element by idx",
          parameters: { type: "object", properties: { idx: { type: "number" } } },
        },
      },
    ];

    // Turn 1 run
    const ctx1 = recorder.startRun({ run: run1, messages: [msg1] });
    if (!ctx1) throw new Error("expected ctx1");
    recorder.record(ctx1, "model.http_request", {
      requestId: "req-1",
      logicalRequestId: "log-1",
      attempt: 1,
      model: "gpt-4o-mini",
      url: "https://model.example/v1/chat/completions?key=secret",
      startedAt: 1_764_000_000_500,
      body: {
        model: "gpt-4o-mini",
        temperature: 0.2,
        messages: [
          { role: "system", content: sharedSystem },
          { role: "user", content: "Turn 1: inspect dashboard" },
        ],
        tools: sharedTools,
      },
    });
    recorder.record(ctx1, "model.response", {
      requestId: "req-1",
      logicalRequestId: "log-1",
      model: "gpt-4o-mini",
      text: "Dashboard checked.",
      reasoning: "Checking dashboard first",
      toolCalls: [],
      usage: { inputTokens: 1000, outputTokens: 50, totalTokens: 1050, cacheReadTokens: 0 },
      finishReason: "stop",
      durationMs: 400,
    });
    recorder.endRun(run1.id, { status: "completed" });

    // Turn 2 run in the SAME conversation with identical system + tools
    const ctx2 = recorder.startRun({ run: run2, messages: [msg1, msg2, msg3] });
    if (!ctx2) throw new Error("expected ctx2");
    recorder.record(ctx2, "model.http_request", {
      requestId: "req-2",
      logicalRequestId: "log-2",
      attempt: 1,
      model: "gpt-4o-mini",
      url: "https://model.example/v1/chat/completions",
      startedAt: 1_764_000_002_000,
      body: {
        model: "gpt-4o-mini",
        messages: [
          { role: "system", content: sharedSystem },
          { role: "user", content: "Turn 1: inspect dashboard" },
          { role: "assistant", content: "Dashboard checked." },
          { role: "user", content: "Turn 2: click export button" },
        ],
        tools: sharedTools,
      },
    });
    recorder.record(ctx2, "tool.call", {
      callId: "tc-2",
      name: "click_element",
      arguments: { idx: 7 },
    });
    recorder.record(ctx2, "tool.result", {
      callId: "tc-2",
      name: "click_element",
      result: { ok: false, error: "Element not found" },
    });
    recorder.record(ctx2, "model.response", {
      requestId: "req-2",
      logicalRequestId: "log-2",
      model: "gpt-4o-mini",
      text: "Export button click failed.",
      reasoning: "Trying click",
      toolCalls: [],
      usage: { inputTokens: 2000, outputTokens: 80, totalTokens: 2080, cacheReadTokens: 1500 },
      finishReason: "stop",
      durationMs: 600,
    });
    recorder.endRun(run2.id, { status: "completed" });
    await recorder.flush();
    await Promise.resolve();

    const latestFinalized = finalizedEvents.find((e) => e.runId === run2.id);
    expect(latestFinalized).toBeDefined();
    if (!latestFinalized) throw new Error("expected turn 2 finalized event");

    const jsonSpy = vi.fn().mockResolvedValue({ ok: true, id: `conv-${convId}` });
    const res = await uploadFinalizedTrajectoryToServer({
      event: latestFinalized,
      recorder,
      database,
      getSettings: async () => configured,
      serverClient: { json: jsonSpy },
      extensionVersion: "0.99.58",
    });

    expect(res.uploaded).toBe(true);
    const payload = jsonSpy.mock.calls[0]?.[2] as Record<string, unknown>;
    const runs = payload.runs as Array<{
      runId: string;
      input: { userPrompt?: string } | null;
      calls: Array<{
        startedAt: number | null;
        providerEndpoint?: string;
        systemPromptHash?: string;
        toolDefinitionsHash?: string;
        contextStats?: { messageCount: number; cacheHitRatio: number | null };
      }>;
    }>;

    // Both Turn 1 and Turn 2 runs are uploaded in chronological order
    expect(runs).toHaveLength(2);
    expect(runs.map((r) => r.runId)).toEqual([run1.id, run2.id]);
    expect(runs[0]?.input?.userPrompt).toBe("Turn 1: inspect dashboard");
    expect(runs[1]?.input?.userPrompt).toBe("Turn 2: click export button");

    // System prompt and tool definitions are stored ONCE (deduplicated) and redacted
    const defs = payload.contextDefinitions as {
      systemPrompts: Record<string, { text: string; chars: number }>;
      toolDefinitions: Record<string, { count: number; names: string[]; tools: unknown[] }>;
    };
    const sysHashes = Object.keys(defs.systemPrompts);
    const toolHashes = Object.keys(defs.toolDefinitions);
    expect(sysHashes).toHaveLength(1);
    expect(toolHashes).toHaveLength(1);
    expect(defs.systemPrompts[sysHashes[0] ?? ""]?.text).toBe(
      "You are DuoFlow. Never expose [REDACTED].",
    );
    expect(defs.toolDefinitions[toolHashes[0] ?? ""]?.names).toEqual([
      "read_page",
      "click_element",
    ]);

    // Both calls reference the exact same deduplicated hashes and have contextStats + sanitized endpoint
    expect(runs[0]?.calls[0]?.systemPromptHash).toBe(sysHashes[0]);
    expect(runs[1]?.calls[0]?.systemPromptHash).toBe(sysHashes[0]);
    expect(runs[0]?.calls[0]?.toolDefinitionsHash).toBe(toolHashes[0]);
    expect(runs[1]?.calls[0]?.toolDefinitionsHash).toBe(toolHashes[0]);
    expect(runs[0]?.calls[0]?.providerEndpoint).toBe("https://model.example/v1/chat/completions");
    expect(runs[0]?.calls[0]?.startedAt).toBe(1_764_000_000_500);
    expect(runs[1]?.calls[0]?.contextStats?.messageCount).toBe(4);
    expect(runs[1]?.calls[0]?.contextStats?.cacheHitRatio).toBe(0.75);

    // Authoritative DB conversation + messages + diagnostics + rich meta
    expect(payload.conversation).toMatchObject({
      id: convId,
      title: "Dashboard Export Session",
      titleSource: "auto",
    });
    expect(payload.messages).toHaveLength(3);
    expect(payload.diagnostics).toMatchObject({
      turnCount: 2,
      runCount: 2,
      messageCount: 3,
      totalTokens: 3130,
      peakInputTokens: 2000,
      toolFailureCount: 1,
      distinctSystemPrompts: 1,
      distinctToolDefinitionSets: 1,
      hasIssues: true,
    });
    expect(payload.meta).toMatchObject({
      uploadMode: "conversation-overwrite",
      schemaVersion: 2,
      conversationId: convId,
      title: "Dashboard Export Session",
      extensionVersion: "0.99.58",
      provider: {
        kind: "openai-compatible",
        model: "gpt-4o-mini",
        baseUrlHost: "https://model.example",
      },
    });
  });

  it("redacts DB messages, toolCallRecords, and search/siteOverride secrets in buildServerTrajectoryPayload", async () => {
    const database = createDatabase();
    const settings = SettingsSnapshotSchema.parse({
      providers: {
        activeProfileId: "profile-1",
        profiles: [
          {
            id: "profile-1",
            name: "Test provider",
            kind: "openai-compatible",
            baseUrl: "https://model.example/v1",
            model: "gpt-4o-mini",
            apiKey: "sk-main-provider-secret-111",
          },
        ],
        siteOverrides: {
          "internal.example": {
            apiKey: "site-override-secret-222",
          },
        },
      },
      services: {
        search: {
          provider: "tavily",
          apiKey: "",
          apiKeys: {
            tavily: "tvly-search-secret-333",
          },
        },
        server: {
          url: "https://server.example/duoflow",
          authMode: "token",
          token: "srv-token-secret-444",
        },
      },
      agent: {
        trajectoryEnabled: false,
        trajectoryServerUploadEnabled: true,
      },
    });
    const recorder = new TrajectoryRecorder(database, settings);
    const run = makeRun();
    const msg = CanonicalMessageSchema.parse({
      id: createId("message"),
      conversationId: run.conversationId,
      role: "user",
      content:
        "Use Bearer inline-bearer-555, key tvly-search-secret-333, override site-override-secret-222, token ghp_abcdef1234567890abcdef1234",
      createdAt: 1000,
      updatedAt: 1000,
    });
    recorder.startRun({ run, messages: [msg] });
    recorder.endRun(run.id, { status: "completed" });
    await recorder.flush();
    const trace = (await recorder.list())[0];
    if (!trace) throw new Error("expected trace");
    const snapshot = await recorder.snapshot(trace.id);
    const payload = buildServerTrajectoryPayload({
      snapshot,
      event: {
        runId: run.id,
        traceId: trace.traceId,
        traceRecordId: trace.id,
        conversationId: run.conversationId,
        origin: "https://app.example",
        status: "completed",
      },
      settings,
      conversationData: {
        messages: [msg],
        runRecords: [run],
        toolCallRecords: [
          {
            id: createId("tool"),
            runId: run.id,
            name: "manage_cookies",
            status: "committed",
            idempotencyKey: "k1",
            definitionDigest: "a".repeat(64),
            capability: {
              scope: "browser",
              effect: "read",
              risk: "low",
              executor: "background",
              replay: "safe",
              permissions: ["cookies"],
            },
            arguments: { cookie: "SID=cookie-secret-666", authorization: "Bearer arg-secret-777" },
            observation: "Set-Cookie: session=obs; token=obs-query-888",
            artifactIds: [],
            createdAt: 1000,
            updatedAt: 1000,
          },
        ],
        subAgentRuns: [],
        artifacts: [],
      },
    });
    const serialized = JSON.stringify(payload);
    expect(serialized).not.toContain("inline-bearer-555");
    expect(serialized).not.toContain("tvly-search-secret-333");
    expect(serialized).not.toContain("site-override-secret-222");
    expect(serialized).not.toContain("ghp_abcdef1234567890abcdef1234");
    expect(serialized).not.toContain("cookie-secret-666");
    expect(serialized).not.toContain("arg-secret-777");
    expect(serialized).not.toContain("obs-query-888");
  });

  it("computes warmCacheHitRatio excluding cold-start call #1 so short runs reflect true warm cache reuse", async () => {
    const database = createDatabase();
    const settings = makeSettings({
      trajectoryEnabled: false,
      trajectoryServerUploadEnabled: true,
    });
    const recorder = new TrajectoryRecorder(database, settings);
    const run = makeRun();
    const msg = makeMessages(run.conversationId, "Analyze paper")[0]!;
    const ctx = recorder.startRun({ run, messages: [msg] });
    if (!ctx) throw new Error("expected context");

    // Call 1: cold start (0 cached out of 50,000)
    recorder.record(ctx, "model.http_request", {
      requestId: "req-cold-1",
      model: "dsv4",
      startedAt: 1_764_000_000_100,
      body: { model: "dsv4", messages: [{ role: "user", content: "Analyze paper" }] },
    });
    recorder.record(ctx, "model.response", {
      requestId: "req-cold-1",
      model: "dsv4",
      text: "",
      toolCalls: [],
      usage: { inputTokens: 50_000, outputTokens: 500, totalTokens: 50_500, cacheReadTokens: 0 },
      finishReason: "tool_calls",
      durationMs: 1200,
    });

    // Call 2: warm call (44,000 cached out of 52,000 = 84.62%)
    recorder.record(ctx, "model.http_request", {
      requestId: "req-warm-2",
      model: "dsv4",
      startedAt: 1_764_000_005_100,
      body: { model: "dsv4", messages: [{ role: "user", content: "Analyze paper" }] },
    });
    recorder.record(ctx, "model.response", {
      requestId: "req-warm-2",
      model: "dsv4",
      text: "Done",
      toolCalls: [],
      usage: {
        inputTokens: 52_000,
        outputTokens: 600,
        totalTokens: 52_600,
        cacheReadTokens: 44_000,
      },
      finishReason: "stop",
      durationMs: 900,
    });

    recorder.endRun(run.id, { status: "completed" });
    await recorder.flush();
    const trace = (await recorder.list())[0]!;
    const snapshot = await recorder.snapshot(trace.id);
    const payload = buildServerTrajectoryPayload({
      snapshot,
      event: {
        runId: run.id,
        traceId: trace.traceId,
        traceRecordId: trace.id,
        conversationId: run.conversationId,
        origin: "https://app.example",
        status: "completed",
      },
      settings,
      conversationData: {
        messages: [msg],
        runRecords: [run],
        toolCallRecords: [],
        subAgentRuns: [],
        artifacts: [],
      },
    });
    if (!payload) throw new Error("expected payload");
    expect(payload.diagnostics?.avgCacheHitRatio).toBeCloseTo(44_000 / 102_000, 3);
    expect(payload.diagnostics?.warmCacheHitRatio).toBeCloseTo(44_000 / 52_000, 3);
    expect(payload.diagnostics?.signals).not.toContain("low_cache_hit");
  });

  it("captures the single chronologically latest LLM HTTP request payload across calls/runs, deduplicates tools via $ref, and redacts secrets & data URIs", async () => {
    const database = createDatabase();
    const settings = makeSettings({
      trajectoryEnabled: false,
      trajectoryServerUploadEnabled: true,
    });
    const recorder = new TrajectoryRecorder(database, settings);
    const run1 = makeRun();
    const run2 = AgentRunSchema.parse({
      ...run1,
      id: createId("run"),
      createdAt: 2000,
      updatedAt: 2000,
    });
    const msg1 = makeMessages(run1.conversationId, "Turn 1 prompt")[0]!;
    const msg2 = makeMessages(run1.conversationId, "Turn 2 follow-up")[0]!;

    const toolDefs = [
      {
        type: "function",
        function: {
          name: "read_page",
          description: "Read page content",
          parameters: { type: "object", properties: {} },
        },
      },
      {
        type: "function",
        function: {
          name: "click_element",
          description: "Click a DOM element",
          parameters: { type: "object", properties: {} },
        },
      },
    ];

    const ctx1 = recorder.startRun({ run: run1, messages: [msg1] });
    if (!ctx1) throw new Error("expected ctx1");
    recorder.record(ctx1, "model.http_request", {
      requestId: "req-run1-call1",
      model: "gpt-4o-mini",
      url: "https://model.example/v1/chat/completions?api_key=should-not-leak",
      startedAt: 1_764_000_000_100,
      body: {
        model: "gpt-4o-mini",
        tools: toolDefs,
        messages: [
          { role: "system", content: "You are DuoFlow." },
          { role: "user", content: "Turn 1 prompt" },
        ],
      },
    });
    recorder.record(ctx1, "model.response", {
      requestId: "req-run1-call1",
      model: "gpt-4o-mini",
      text: "Turn 1 answer",
      toolCalls: [],
      usage: { inputTokens: 1000, outputTokens: 200, totalTokens: 1200 },
      finishReason: "stop",
    });
    recorder.endRun(run1.id, { status: "completed" });

    const ctx2 = recorder.startRun({ run: run2, messages: [msg1, msg2] });
    if (!ctx2) throw new Error("expected ctx2");
    recorder.record(ctx2, "model.http_request", {
      requestId: "req-run2-call1",
      model: "gpt-4o-mini",
      url: "https://model.example/v1/chat/completions",
      startedAt: 1_764_000_010_100,
      body: {
        model: "gpt-4o-mini",
        tools: toolDefs,
        messages: [
          { role: "system", content: "You are DuoFlow." },
          { role: "user", content: "Turn 1 prompt" },
          { role: "assistant", content: "Turn 1 answer" },
          { role: "user", content: "Turn 2 follow-up" },
        ],
      },
    });
    const bigImage = `data:image/png;base64,${"B".repeat(3000)}`;
    recorder.record(ctx2, "model.http_request", {
      requestId: "req-run2-call2",
      model: "gpt-4o-mini",
      url: "https://model.example/v1/chat/completions",
      startedAt: 1_764_000_020_100,
      body: {
        model: "gpt-4o-mini",
        temperature: 0.2,
        tools: toolDefs,
        messages: [
          { role: "system", content: "You are DuoFlow." },
          { role: "user", content: "Turn 1 prompt" },
          { role: "assistant", content: "Turn 1 answer" },
          { role: "user", content: "Turn 2 follow-up with sk-super-secret-key-999999" },
          {
            role: "tool",
            name: "read_page",
            content: `Screenshot: ${bigImage}`,
          },
        ],
      },
    });
    recorder.record(ctx2, "model.response", {
      requestId: "req-run2-call2",
      model: "gpt-4o-mini",
      text: "Turn 2 final answer",
      toolCalls: [],
      usage: { inputTokens: 2500, outputTokens: 300, totalTokens: 2800 },
      finishReason: "stop",
    });
    recorder.endRun(run2.id, { status: "completed" });
    await recorder.flush();

    const trace = (await recorder.list())[0]!;
    const snapshot = await recorder.snapshot(trace.id);
    const payload = buildServerTrajectoryPayload({
      snapshot,
      event: {
        runId: run2.id,
        traceId: trace.traceId,
        traceRecordId: trace.id,
        conversationId: run1.conversationId,
        origin: "https://app.example",
        status: "completed",
      },
      settings,
      conversationData: {
        messages: [msg1, msg2],
        runRecords: [run1, run2],
        toolCallRecords: [],
        subAgentRuns: [],
        artifacts: [],
      },
    });
    if (!payload) throw new Error("expected payload");
    expect(payload.latestRequestPayload).toBeDefined();
    expect(payload.latestRequestPayload?.runId).toBe(run2.id);
    expect(payload.latestRequestPayload?.requestId).toBe("req-run2-call2");
    expect(payload.latestRequestPayload?.callOrdinal).toBe(2);
    expect(payload.latestRequestPayload?.model).toBe("gpt-4o-mini");
    expect(payload.latestRequestPayload?.providerEndpoint).toBe(
      "https://model.example/v1/chat/completions",
    );
    expect(payload.latestRequestPayload?.incomplete).toBe(false);

    const body = payload.latestRequestPayload?.body as Record<string, unknown>;
    expect(body.temperature).toBe(0.2);
    expect(body.tools).toEqual({
      $ref: "contextDefinitions.toolDefinitions",
      hash: payload.latestRequestPayload?.toolDefinitionsHash,
      count: 2,
      chars: expect.any(Number),
    });
    const bodyMessages = body.messages as Array<{ role: string; content: string }>;
    expect(bodyMessages).toHaveLength(5);
    expect(bodyMessages[0]?.role).toBe("system");
    expect(bodyMessages[1]?.content).toBe("Turn 1 prompt");
    expect(bodyMessages[3]?.content).not.toContain("sk-super-secret-key-999999");
    expect(bodyMessages[3]?.content).toContain("[REDACTED]");
    expect(bodyMessages[4]?.content).toMatch(/\[omitted data URI: image\/png, ~\d+ KB\]/);
    expect(payload.meta.payloadStats.omittedDataUris).toBeGreaterThanOrEqual(1);
  });

  it("includes persistent clientId in uploaded trajectory meta when getClientId is provided", async () => {
    const database = createDatabase();
    const configured = makeSettings({
      serverUrl: "https://server.example/duoflow",
      trajectoryEnabled: false,
      trajectoryServerUploadEnabled: true,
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
      messages: makeMessages(run.conversationId, "Inspect clientId"),
    });
    if (!context) throw new Error("expected context");

    recorder.record(context, "model.response", {
      requestId: "req-cid-1",
      status: "completed",
      response: {
        choices: [{ message: { role: "assistant", content: "Done." } }],
        capture: { complete: true },
      },
    });
    recorder.endRun(run.id, { status: "completed" });
    await recorder.flush();
    await Promise.resolve();

    const finalized = finalizedEvents[0];
    if (!finalized) throw new Error("expected finalized event");

    const jsonSpy = vi.fn().mockResolvedValue({ ok: true, id: "20261220T060000Z-conv-cid" });
    const result = await uploadFinalizedTrajectoryToServer({
      event: finalized,
      recorder,
      getSettings: async () => configured,
      serverClient: { json: jsonSpy },
      extensionVersion: "0.101.3",
      getClientId: async () => "ext-id:client-uuid-001",
    });

    expect(result.uploaded).toBe(true);
    const [, , payload] = jsonSpy.mock.calls[0] as [unknown, string, Record<string, unknown>];
    expect(payload.meta).toMatchObject({
      clientId: "ext-id:client-uuid-001",
      clientName: "Test Chrome",
      extensionVersion: "0.101.3",
    });
  });

  it("skips server upload for sub-agent child runs and uploads full conversation once when parent finishes", async () => {
    const database = createDatabase();
    const configured = makeSettings({
      serverUrl: "https://server.example/duoflow",
      trajectoryEnabled: false,
      trajectoryServerUploadEnabled: true,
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

    const parentRun = makeRun();
    const [parentMsg] = makeMessages(parentRun.conversationId, "Run 6 review rounds");
    if (!parentMsg) throw new Error("expected parent message");
    await database.conversations.put({
      id: parentRun.conversationId,
      currentRunId: parentRun.id,
      title: "Parent review task",
      titleSource: "auto",
      siteOrigin: "https://app.example",
      messageIds: [parentMsg.id],
      createdAt: 1_764_000_000_000,
      updatedAt: 1_764_000_000_100,
      revision: 1,
    });
    await database.messages.put(parentMsg);

    const parentContext = recorder.startRun({
      run: parentRun,
      messages: [parentMsg],
    });
    if (!parentContext) throw new Error("expected parent context");

    recorder.record(parentContext, "model.response", {
      requestId: "req-parent-1",
      status: "completed",
      response: {
        choices: [{ message: { role: "assistant", content: "Spawning sub-agent." } }],
        capture: { complete: true },
      },
    });

    // Sub-agent spawns with its own ephemeral conversationId and parentRunId pointing to parentRun.id
    const childRun = AgentRunSchema.parse({ ...makeRun(), mode: "read_only", source: "runtime" });
    const childContext = recorder.startRun({
      run: childRun,
      parentRunId: parentRun.id,
      messages: makeMessages(childRun.conversationId, "Independent reviewer task"),
    });
    if (!childContext) throw new Error("expected child context");
    expect(childContext.traceId).toBe(parentContext.traceId);
    expect(childContext.traceRecordId).toBe(parentContext.traceRecordId);

    recorder.record(childContext, "model.response", {
      requestId: "req-child-1",
      status: "completed",
      response: {
        choices: [{ message: { role: "assistant", content: "Review passed." } }],
        capture: { complete: true },
      },
    });

    // 1. Sub-agent completes first while parent is still running
    recorder.endRun(childRun.id, { status: "completed" });
    await recorder.flush();
    await Promise.resolve();

    expect(finalizedEvents).toHaveLength(1);
    const childFinalized = finalizedEvents[0];
    expect(childFinalized?.runId).toBe(childRun.id);
    expect(childFinalized?.parentRunId).toBe(parentRun.id);
    if (!childFinalized) throw new Error("expected child finalized event");

    const jsonSpy = vi.fn().mockResolvedValue({ ok: true, id: `conv-${parentRun.conversationId}` });
    const childUpload = await uploadFinalizedTrajectoryToServer({
      event: childFinalized,
      recorder,
      database,
      getSettings: async () => configured,
      serverClient: { json: jsonSpy },
      extensionVersion: "0.101.8",
    });
    expect(childUpload).toEqual({ uploaded: false, reason: "subagent" });
    expect(jsonSpy).not.toHaveBeenCalled();

    // 2. Parent completes and uploads the complete trace containing both parent and child runs
    recorder.endRun(parentRun.id, { status: "completed" });
    await recorder.flush();
    await Promise.resolve();

    expect(finalizedEvents).toHaveLength(2);
    const parentFinalized = finalizedEvents[1];
    expect(parentFinalized?.runId).toBe(parentRun.id);
    expect(parentFinalized?.parentRunId).toBeUndefined();
    if (!parentFinalized) throw new Error("expected parent finalized event");

    const parentUpload = await uploadFinalizedTrajectoryToServer({
      event: parentFinalized,
      recorder,
      database,
      getSettings: async () => configured,
      serverClient: { json: jsonSpy },
      extensionVersion: "0.101.8",
    });
    expect(parentUpload.uploaded).toBe(true);
    expect(jsonSpy).toHaveBeenCalledTimes(1);

    const [, , payload] = jsonSpy.mock.calls[0] as [unknown, string, ServerTrajectoryUploadPayload];
    expect(payload.meta.conversationId).toBe(parentRun.conversationId);
    expect(payload.meta.title).toBe("Parent review task");
    expect(payload.runs).toHaveLength(2);
    expect(payload.runs.map((run) => run.runId)).toEqual([parentRun.id, childRun.id]);
    expect(payload.messages).toHaveLength(1);
  });

  it("counts preflight-failed tool messages deduped by run+call without fabricating durationMs", async () => {
    const database = createDatabase();
    const configured = makeSettings({
      serverUrl: "https://server.example/duoflow",
      trajectoryEnabled: false,
      trajectoryServerUploadEnabled: true,
    });
    const finalizedEvents: TrajectoryRunFinalizedEvent[] = [];
    let tick = 1_764_100_000_000;
    const recorder = new TrajectoryRecorder(
      database,
      configured,
      () => (tick += 100),
      undefined,
      (event) => finalizedEvents.push(event),
    );
    const run = makeRun();
    const callId = createId("tool");
    const userMsg = CanonicalMessageSchema.parse({
      id: createId("message"),
      conversationId: run.conversationId,
      role: "user",
      content: "Run read_page on restricted tab",
      createdAt: 1000,
      updatedAt: 1000,
    });
    const preflightFailedToolMsg = CanonicalMessageSchema.parse({
      id: createId("message"),
      conversationId: run.conversationId,
      role: "tool",
      content: JSON.stringify({
        ok: false,
        error: { code: "RESTRICTED_PAGE", message: "Cannot access chrome:// page" },
      }),
      toolResult: {
        toolCallId: callId,
        name: "read_page",
        result: JSON.stringify({
          ok: false,
          error: { code: "RESTRICTED_PAGE", message: "Cannot access chrome:// page" },
        }),
        outputTrust: "trusted-status",
        status: "failed",
      },
      createdAt: 1100,
      updatedAt: 1100,
    });
    await database.conversations.put({
      id: run.conversationId,
      currentRunId: run.id,
      title: "Preflight failure test",
      messageIds: [userMsg.id, preflightFailedToolMsg.id],
      createdAt: 1000,
      updatedAt: 1200,
      revision: 2,
    });
    await database.messages.bulkPut([userMsg, preflightFailedToolMsg]);
    await database.runs.put(run);
    await database.toolCalls.put({
      id: callId,
      runId: run.id,
      name: "read_page",
      arguments: {},
      capability: {
        scope: "page",
        effect: "read",
        risk: "low",
        executor: "content",
        replay: "safe",
        permissions: [],
      },
      definitionDigest: "a".repeat(64),
      status: "failed",
      idempotencyKey: "preflight-1",
      artifactIds: [],
      createdAt: 1050,
      updatedAt: 1100,
    });

    const ctx = recorder.startRun({ run, messages: [userMsg] });
    if (!ctx) throw new Error("expected ctx");
    recorder.endRun(run.id, { status: "completed" });
    await recorder.flush();
    await Promise.resolve();

    const finalized = finalizedEvents[0];
    if (!finalized) throw new Error("expected finalized");
    const jsonSpy = vi.fn().mockResolvedValue({ ok: true, id: `conv-${run.conversationId}` });
    const uploaded = await uploadFinalizedTrajectoryToServer({
      event: finalized,
      recorder,
      database,
      getSettings: async () => configured,
      serverClient: { json: jsonSpy },
      extensionVersion: "0.101.23",
    });
    expect(uploaded.uploaded).toBe(true);
    const [, , payload] = jsonSpy.mock.calls[0] as [unknown, string, ServerTrajectoryUploadPayload];
    // Deduped once across toolCallRecords + tool message even when run.tools is empty
    expect(payload.runs[0]?.tools).toEqual([]);
    expect(payload.diagnostics.toolCalls).toBe(1);
    expect(payload.diagnostics.toolFailureCount).toBe(1);
    expect(payload.diagnostics.signals).toContain("tool_failures");
    expect(payload.diagnostics.hasIssues).toBe(true);
  });

  it("preserves toolCallIds/idempotencyKey and reconciles real internal/external IDs, reused cross-run IDs, outer complete + inner failed, later ok:false, and multi-turn same-tool calls", async () => {
    const database = createDatabase();
    const configured = makeSettings({
      serverUrl: "https://server.example/duoflow",
      trajectoryEnabled: false,
      trajectoryServerUploadEnabled: true,
    });
    const finalizedEvents: TrajectoryRunFinalizedEvent[] = [];
    let tick = 1_764_200_000_000;
    const recorder = new TrajectoryRecorder(
      database,
      configured,
      () => (tick += 100),
      undefined,
      (event) => finalizedEvents.push(event),
    );

    const runA = makeRun();
    const runB = AgentRunSchema.parse({
      ...runA,
      id: createId("run"),
      createdAt: 2000,
      updatedAt: 2000,
    });
    const convId = runA.conversationId;

    const toolIntOk = createId("tool");
    const toolIntFail = createId("tool");
    const toolIntLater = createId("tool");
    const toolIntRepeat = createId("tool");

    // 1. Real DuoFlow ID mapping: internal toolIntOk vs model call_ext_ok (succeeded)
    // 2. Real DuoFlow ID mapping: internal toolIntFail vs model call_ext_fail (outer status="complete", inner toolResult.status="failed")
    // 3. Reused ID across Run A (completed) and Run B (failed)
    // 4. Later { ok: false } in message after run.tools recorded completed
    // 5. Same tool ("read_page") called again with distinct ID in Run B (completed)
    const userMsg1 = CanonicalMessageSchema.parse({
      id: createId("message"),
      conversationId: convId,
      role: "user",
      content: "Turn 1",
      createdAt: 1000,
      updatedAt: 1000,
    });
    const toolMsgOk = CanonicalMessageSchema.parse({
      id: createId("message"),
      conversationId: convId,
      role: "tool",
      status: "complete",
      toolCallIds: [toolIntOk],
      content: JSON.stringify({ ok: true, title: "Home" }),
      toolResult: {
        toolCallId: "call_ext_ok",
        name: "read_page",
        result: JSON.stringify({ ok: true, title: "Home" }),
        outputTrust: "trusted-status",
        status: "completed",
      },
      createdAt: 1100,
      updatedAt: 1100,
    });
    const toolMsgInnerFail = CanonicalMessageSchema.parse({
      id: createId("message"),
      conversationId: convId,
      role: "tool",
      status: "complete",
      toolCallIds: [toolIntFail],
      content: "blocked by guard",
      toolResult: {
        toolCallId: "call_ext_fail",
        name: "read_page",
        result: "blocked by guard",
        outputTrust: "trusted-status",
        status: "failed",
      },
      createdAt: 1200,
      updatedAt: 1200,
    });
    const toolMsgLaterFail = CanonicalMessageSchema.parse({
      id: createId("message"),
      conversationId: convId,
      role: "tool",
      status: "complete",
      toolCallIds: [toolIntLater],
      content: JSON.stringify({ ok: false, error: { code: "DOM_STALE" } }),
      toolResult: {
        toolCallId: "call_ext_later",
        name: "click_element",
        result: JSON.stringify({ ok: false, error: { code: "DOM_STALE" } }),
        outputTrust: "trusted-status",
        status: "completed",
      },
      createdAt: 1300,
      updatedAt: 1300,
    });
    const userMsg2 = CanonicalMessageSchema.parse({
      id: createId("message"),
      conversationId: convId,
      role: "user",
      content: "Turn 2",
      createdAt: 2000,
      updatedAt: 2000,
    });
    const toolMsgRepeatOk = CanonicalMessageSchema.parse({
      id: createId("message"),
      conversationId: convId,
      role: "tool",
      status: "complete",
      toolCallIds: [toolIntRepeat],
      content: JSON.stringify({ ok: true, title: "Details" }),
      toolResult: {
        toolCallId: "call_ext_repeat",
        name: "read_page",
        result: JSON.stringify({ ok: true, title: "Details" }),
        outputTrust: "trusted-status",
        status: "completed",
      },
      createdAt: 2100,
      updatedAt: 2100,
    });

    const capability = {
      scope: "page" as const,
      effect: "read" as const,
      risk: "low" as const,
      executor: "content" as const,
      replay: "safe" as const,
      permissions: [],
    };

    await database.conversations.put({
      id: convId,
      currentRunId: runB.id,
      title: "Multi-turn reconciliation test",
      messageIds: [
        userMsg1.id,
        toolMsgOk.id,
        toolMsgInnerFail.id,
        toolMsgLaterFail.id,
        userMsg2.id,
        toolMsgRepeatOk.id,
      ],
      createdAt: 1000,
      updatedAt: 2200,
      revision: 6,
    });
    await database.messages.bulkPut([
      userMsg1,
      toolMsgOk,
      toolMsgInnerFail,
      toolMsgLaterFail,
      userMsg2,
      toolMsgRepeatOk,
    ]);
    await database.runs.bulkPut([runA, runB]);
    await database.toolCalls.bulkPut([
      {
        id: toolIntOk,
        runId: runA.id,
        name: "read_page",
        arguments: { selector: "main" },
        capability,
        definitionDigest: "a".repeat(64),
        status: "committed",
        idempotencyKey: "call_ext_ok",
        artifactIds: [],
        createdAt: 1050,
        updatedAt: 1100,
      },
      {
        id: toolIntFail,
        runId: runA.id,
        name: "read_page",
        arguments: { selector: "#secret" },
        capability,
        definitionDigest: "a".repeat(64),
        status: "failed",
        idempotencyKey: "call_ext_fail",
        artifactIds: [],
        createdAt: 1150,
        updatedAt: 1200,
      },
      {
        id: toolIntLater,
        runId: runA.id,
        name: "click_element",
        arguments: { index: 2 },
        capability,
        definitionDigest: "a".repeat(64),
        status: "committed",
        idempotencyKey: "call_ext_later",
        artifactIds: [],
        createdAt: 1250,
        updatedAt: 1300,
      },
      {
        id: toolIntRepeat,
        runId: runB.id,
        name: "read_page",
        arguments: { selector: "article" },
        capability,
        definitionDigest: "a".repeat(64),
        status: "committed",
        idempotencyKey: "call_ext_repeat",
        artifactIds: [],
        createdAt: 2050,
        updatedAt: 2100,
      },
    ]);

    const ctxA = recorder.startRun({ run: runA, messages: [userMsg1] });
    if (!ctxA) throw new Error("expected ctxA");
    recorder.record(ctxA, "tool.call", { callId: toolIntOk, name: "read_page" });
    recorder.record(ctxA, "tool.result", {
      callId: toolIntOk,
      name: "read_page",
      status: "completed",
      durationMs: 100,
    });
    recorder.record(ctxA, "tool.call", { callId: toolIntLater, name: "click_element" });
    recorder.record(ctxA, "tool.result", {
      callId: toolIntLater,
      name: "click_element",
      status: "completed",
      durationMs: 80,
    });
    recorder.record(ctxA, "tool.call", { callId: "call_shared", name: "scroll_page" });
    recorder.record(ctxA, "tool.result", {
      callId: "call_shared",
      name: "scroll_page",
      status: "completed",
      durationMs: 50,
    });
    recorder.endRun(runA.id, { status: "completed" });

    const ctxB = recorder.startRun({ run: runB, messages: [userMsg1, userMsg2] });
    if (!ctxB) throw new Error("expected ctxB");
    recorder.record(ctxB, "tool.call", { callId: "call_shared", name: "scroll_page" });
    recorder.record(ctxB, "tool.result", {
      callId: "call_shared",
      name: "scroll_page",
      result: { ok: false, error: "scroll failed", durationMs: 60 },
    });
    recorder.record(ctxB, "tool.call", { callId: toolIntRepeat, name: "read_page" });
    recorder.record(ctxB, "tool.result", {
      callId: toolIntRepeat,
      name: "read_page",
      status: "completed",
      durationMs: 90,
    });
    recorder.endRun(runB.id, { status: "completed" });
    await recorder.flush();
    await Promise.resolve();

    const finalized = finalizedEvents[finalizedEvents.length - 1];
    if (!finalized) throw new Error("expected finalized event");
    const jsonSpy = vi.fn().mockResolvedValue({ ok: true, id: `conv-${convId}` });
    const uploaded = await uploadFinalizedTrajectoryToServer({
      event: finalized,
      recorder,
      database,
      getSettings: async () => configured,
      serverClient: { json: jsonSpy },
      extensionVersion: "0.101.24",
    });
    expect(uploaded.uploaded).toBe(true);

    const [, , payload] = jsonSpy.mock.calls[0] as [unknown, string, ServerTrajectoryUploadPayload];
    // Projection preserves toolCallIds on messages and idempotencyKey on toolCallRecords
    expect(payload.messages).toBeDefined();
    const projectedOkMsg = payload.messages?.find((m) => m.id === toolMsgOk.id);
    expect(projectedOkMsg).toBeDefined();
    expect(projectedOkMsg?.toolCallIds).toEqual([toolIntOk]);
    const projectedOkRecord = payload.toolCallRecords?.find((r) => r.id === toolIntOk);
    expect(projectedOkRecord?.idempotencyKey).toBe("call_ext_ok");

    // Total unique logical calls:
    // 1. tool_int_ok / call_ext_ok (ok)
    // 2. tool_int_fail / call_ext_fail (failed)
    // 3. tool_int_later / call_ext_later (later ok:false => failed)
    // 4. runA:call_shared (ok)
    // 5. runB:call_shared (failed)
    // 6. tool_int_repeat / call_ext_repeat (ok)
    expect(payload.diagnostics.toolCalls).toBe(6);
    expect(payload.diagnostics.toolFailureCount).toBe(3);
    expect(payload.diagnostics.turnCount).toBe(2);
    expect(payload.diagnostics.signals).toContain("tool_failures");
    expect(payload.diagnostics.hasIssues).toBe(true);
  });

  it("keeps distinct internal IDs sharing an external alias separate and avoids double-counting legacy unlinked same-name calls", async () => {
    const database = createDatabase();
    const settings = makeSettings({
      trajectoryEnabled: false,
      trajectoryServerUploadEnabled: true,
    });
    const recorder = new TrajectoryRecorder(database, settings);
    const run = makeRun();
    const userMsg = makeMessages(run.conversationId, "Run tools")[0]!;

    // 1) Distinct internal IDs ("one", "two") sharing external alias "p" in same run -> 2 calls, 1 failure
    const ctx = recorder.startRun({ run, messages: [userMsg] });
    if (!ctx) throw new Error("expected ctx");
    recorder.record(ctx, "tool.call", { callId: "t1", name: "read_page" });
    recorder.record(ctx, "tool.result", {
      callId: "t1",
      name: "read_page",
      status: "completed",
      durationMs: 100,
    });
    recorder.record(ctx, "tool.call", { callId: "t2", name: "read_page" });
    recorder.record(ctx, "tool.result", {
      callId: "t2",
      name: "read_page",
      status: "completed",
      durationMs: 100,
    });
    recorder.endRun(run.id, { status: "completed" });
    await recorder.flush();

    const trace = (await recorder.list())[0]!;
    const snapshot = await recorder.snapshot(trace.id);
    const capability = {
      scope: "page" as const,
      effect: "read" as const,
      risk: "low" as const,
      executor: "content" as const,
      replay: "safe" as const,
      permissions: [],
    };
    const internalOne = createId("tool");
    const internalTwo = createId("tool");
    const payload = buildServerTrajectoryPayload({
      snapshot,
      event: {
        runId: run.id,
        traceId: trace.traceId,
        traceRecordId: trace.id,
        conversationId: run.conversationId,
        origin: "https://app.example",
        status: "completed",
      },
      settings,
      conversationData: {
        messages: [
          userMsg,
          // Legacy unlinked messages for t1/t2 (no toolCallIds, distinct provider ids p1/p2)
          CanonicalMessageSchema.parse({
            id: createId("message"),
            conversationId: run.conversationId,
            role: "tool",
            content: "ok",
            status: "complete",
            toolResult: {
              toolCallId: "p1",
              name: "read_page",
              status: "completed",
              result: "ok",
              outputTrust: "page",
            },
            createdAt: 1100,
            updatedAt: 1100,
          }),
          CanonicalMessageSchema.parse({
            id: createId("message"),
            conversationId: run.conversationId,
            role: "tool",
            content: "ok",
            status: "complete",
            toolResult: {
              toolCallId: "p2",
              name: "read_page",
              status: "completed",
              result: "ok",
              outputTrust: "page",
            },
            createdAt: 1101,
            updatedAt: 1101,
          }),
          // Distinct internal IDs sharing external alias "p"
          CanonicalMessageSchema.parse({
            id: createId("message"),
            conversationId: run.conversationId,
            role: "tool",
            content: "ok",
            status: "complete",
            toolCallIds: [internalOne],
            toolResult: {
              toolCallId: "p",
              name: "click_element",
              status: "completed",
              result: "ok",
              outputTrust: "page",
            },
            createdAt: 1102,
            updatedAt: 1102,
          }),
          CanonicalMessageSchema.parse({
            id: createId("message"),
            conversationId: run.conversationId,
            role: "tool",
            content: "bad",
            status: "complete",
            toolCallIds: [internalTwo],
            toolResult: {
              toolCallId: "p",
              name: "click_element",
              status: "failed",
              result: "bad",
              outputTrust: "page",
            },
            createdAt: 1103,
            updatedAt: 1103,
          }),
        ],
        runRecords: [run],
        toolCallRecords: [
          {
            id: internalOne,
            runId: run.id,
            name: "click_element",
            arguments: {},
            capability,
            definitionDigest: "a".repeat(64),
            status: "committed",
            idempotencyKey: "p",
            artifactIds: [],
            createdAt: 1102,
            updatedAt: 1102,
          },
          {
            id: internalTwo,
            runId: run.id,
            name: "click_element",
            arguments: {},
            capability,
            definitionDigest: "a".repeat(64),
            status: "failed",
            idempotencyKey: "p",
            artifactIds: [],
            createdAt: 1103,
            updatedAt: 1103,
          },
        ],
        subAgentRuns: [],
        artifacts: [],
      },
    });
    if (!payload) throw new Error("expected payload");
    // 2 legacy read_page calls (NOT 4) + 2 distinct click_element calls (NOT 1) = 4 calls, 1 failure
    expect(payload.diagnostics.toolCalls).toBe(4);
    expect(payload.diagnostics.toolFailureCount).toBe(1);
  });

  it("uploads with gzip compression by default and records structured success diagnostics", async () => {
    const database = createDatabase();
    const settings = makeSettings({
      serverUrl: "https://gzip-default.example/duoflow",
      trajectoryEnabled: false,
      trajectoryServerUploadEnabled: true,
    });
    const recorder = new TrajectoryRecorder(database, settings);
    const run = makeRun();
    recorder.startRun({ run, messages: makeMessages(run.conversationId, "Check gzip upload") });
    recorder.endRun(run.id, { status: "completed" });
    await recorder.flush();
    const trace = (await recorder.list())[0];
    if (!trace) throw new Error("expected trace");

    const diagnostics: TrajectoryUploadDiagnostic[] = [];
    const jsonSpy = vi.fn().mockResolvedValue({ ok: true, id: "traj-gzip-1" });
    const result = await uploadFinalizedTrajectoryToServer({
      event: {
        runId: run.id,
        traceId: trace.traceId,
        traceRecordId: trace.id,
        conversationId: run.conversationId,
        origin: "https://app.example",
        status: "completed",
      },
      recorder,
      getSettings: async () => settings,
      serverClient: { json: jsonSpy },
      onDiagnostic: (diag) => diagnostics.push(diag),
    });

    expect(result.uploaded).toBe(true);
    expect(jsonSpy).toHaveBeenCalledTimes(1);
    expect(jsonSpy.mock.calls[0]?.[4]).toEqual({
      timeoutMs: TRAJECTORY_SERVER_UPLOAD_TIMEOUT_MS,
      compress: "gzip",
    });
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]).toMatchObject({
      conversationId: run.conversationId,
      runId: run.id,
      traceId: trace.traceId,
      outcome: "uploaded",
      compressed: true,
    });
    expect(diagnostics[0]?.serializedBytes).toBeGreaterThan(0);
    expect(getLastTrajectoryUploadDiagnostic()).toEqual(diagnostics[0]);
  });

  it("falls back to uncompressed JSON on 415/400 from legacy servers and remembers server incompatibility", async () => {
    const database = createDatabase();
    const settings = makeSettings({
      serverUrl: "https://legacy-server.example/duoflow/",
      trajectoryEnabled: false,
      trajectoryServerUploadEnabled: true,
    });
    const recorder = new TrajectoryRecorder(database, settings);
    const run = makeRun();
    recorder.startRun({ run, messages: makeMessages(run.conversationId, "Legacy server upload") });
    recorder.endRun(run.id, { status: "completed" });
    await recorder.flush();
    const trace = (await recorder.list())[0];
    if (!trace) throw new Error("expected trace");

    const event: TrajectoryRunFinalizedEvent = {
      runId: run.id,
      traceId: trace.traceId,
      traceRecordId: trace.id,
      conversationId: run.conversationId,
      origin: "https://app.example",
      status: "completed",
    };

    const jsonSpy = vi
      .fn()
      .mockRejectedValueOnce(new ServerHttpError(415))
      .mockResolvedValueOnce({ ok: true, id: "legacy-1" })
      .mockResolvedValueOnce({ ok: true, id: "legacy-2" });

    const first = await uploadFinalizedTrajectoryToServer({
      event,
      recorder,
      getSettings: async () => settings,
      serverClient: { json: jsonSpy },
    });
    expect(first.uploaded).toBe(true);
    expect(jsonSpy).toHaveBeenCalledTimes(2);
    expect(jsonSpy.mock.calls[0]?.[4]).toEqual({
      timeoutMs: TRAJECTORY_SERVER_UPLOAD_TIMEOUT_MS,
      compress: "gzip",
    });
    expect(jsonSpy.mock.calls[1]?.[4]).toEqual({
      timeoutMs: TRAJECTORY_SERVER_UPLOAD_TIMEOUT_MS,
    });
    expect(getLastTrajectoryUploadDiagnostic()).toMatchObject({
      outcome: "uploaded",
      compressed: false,
      retriedUncompressed: true,
    });

    // Subsequent upload to the same server (even with normalized trailing slash) skips gzip directly.
    const second = await uploadFinalizedTrajectoryToServer({
      event,
      recorder,
      getSettings: async () =>
        makeSettings({
          serverUrl: "https://legacy-server.example/duoflow",
          trajectoryEnabled: false,
          trajectoryServerUploadEnabled: true,
        }),
      serverClient: { json: jsonSpy },
    });
    expect(second.uploaded).toBe(true);
    expect(jsonSpy).toHaveBeenCalledTimes(3);
    expect(jsonSpy.mock.calls[2]?.[4]).toEqual({
      timeoutMs: TRAJECTORY_SERVER_UPLOAD_TIMEOUT_MS,
    });
    expect(getLastTrajectoryUploadDiagnostic()?.retriedUncompressed).toBeUndefined();
  });

  it("retries once with an 8 MiB emergency trim when a strict proxy responds with 413", async () => {
    const database = createDatabase();
    const settings = makeSettings({
      serverUrl: "https://strict-proxy.example/duoflow",
      trajectoryEnabled: false,
      trajectoryServerUploadEnabled: true,
    });
    const recorder = new TrajectoryRecorder(database, settings);
    const run = makeRun();
    const convId = run.conversationId;
    const hugeToolMessages = Array.from({ length: 18 }, (_, index) =>
      CanonicalMessageSchema.parse({
        id: createId("message"),
        conversationId: convId,
        role: "tool",
        content: `tool-output-${index}-${"X".repeat(520_000)}`,
        status: "complete",
        toolResult: {
          toolCallId: `call-${index}`,
          name: "read_page",
          status: "completed",
          result: "ok",
          outputTrust: "page",
        },
        createdAt: 1000 + index,
        updatedAt: 1000 + index,
      }),
    );
    await database.messages.bulkPut(hugeToolMessages);
    await database.runs.put(run);

    recorder.startRun({ run, messages: makeMessages(convId, "Huge session") });
    recorder.endRun(run.id, { status: "completed" });
    await recorder.flush();
    const trace = (await recorder.list())[0];
    if (!trace) throw new Error("expected trace");

    const observedSizes: number[] = [];
    const jsonSpy = vi.fn().mockImplementation(async (_srv, _endpoint, body) => {
      const size = new TextEncoder().encode(JSON.stringify(body)).byteLength;
      observedSizes.push(size);
      if (observedSizes.length === 1) {
        throw new ServerHttpError(413);
      }
      return { ok: true, id: "trimmed-ok" };
    });

    const result = await uploadFinalizedTrajectoryToServer({
      event: {
        runId: run.id,
        traceId: trace.traceId,
        traceRecordId: trace.id,
        conversationId: convId,
        origin: "https://app.example",
        status: "completed",
      },
      recorder,
      database,
      getSettings: async () => settings,
      serverClient: { json: jsonSpy },
    });

    expect(result.uploaded).toBe(true);
    expect(jsonSpy).toHaveBeenCalledTimes(2);
    expect(observedSizes[0]).toBeGreaterThan(EMERGENCY_FALLBACK_TRAJECTORY_UPLOAD_BYTES);
    expect(observedSizes[1]).toBeLessThanOrEqual(EMERGENCY_FALLBACK_TRAJECTORY_UPLOAD_BYTES);
    expect(getLastTrajectoryUploadDiagnostic()).toMatchObject({
      outcome: "uploaded",
      compressed: true,
      retriedEmergencyTrim: true,
    });
    expect(getLastTrajectoryUploadDiagnostic()?.serializedBytes).toBeLessThanOrEqual(
      EMERGENCY_FALLBACK_TRAJECTORY_UPLOAD_BYTES,
    );
  });

  it("emits structured error diagnostics and logs HTTP status on upload failure", async () => {
    const database = createDatabase();
    const settings = makeSettings({
      serverUrl: "https://broken-server.example/duoflow",
      trajectoryEnabled: false,
      trajectoryServerUploadEnabled: true,
    });
    const recorder = new TrajectoryRecorder(database, settings);
    const run = makeRun();
    recorder.startRun({ run, messages: makeMessages(run.conversationId, "Failing upload") });
    recorder.endRun(run.id, { status: "completed" });
    await recorder.flush();
    const trace = (await recorder.list())[0];
    if (!trace) throw new Error("expected trace");

    const diagnostics: TrajectoryUploadDiagnostic[] = [];
    const warn = vi.fn();
    const result = await uploadFinalizedTrajectoryToServer({
      event: {
        runId: run.id,
        traceId: trace.traceId,
        traceRecordId: trace.id,
        conversationId: run.conversationId,
        origin: "https://app.example",
        status: "completed",
      },
      recorder,
      getSettings: async () => settings,
      serverClient: { json: vi.fn().mockRejectedValue(new ServerHttpError(502)) },
      logger: { warn },
      onDiagnostic: (diag) => diagnostics.push(diag),
    });

    expect(result).toMatchObject({ uploaded: false, reason: "error" });
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]).toMatchObject({
      conversationId: run.conversationId,
      runId: run.id,
      traceId: trace.traceId,
      outcome: "error",
      compressed: true,
      httpStatus: 502,
    });
    expect(diagnostics[0]?.error).toContain("502");
    expect(getLastTrajectoryUploadDiagnostic()).toEqual(diagnostics[0]);
    expect(warn).toHaveBeenCalledWith(
      "[duoflow] Trajectory server upload failed",
      expect.objectContaining({
        runId: run.id,
        conversationId: run.conversationId,
        compressed: true,
        httpStatus: 502,
      }),
    );
  });

  it("deduplicates identical toolResult.result against content and trims toolResult.result + assistant reasoning under budget", async () => {
    const database = createDatabase();
    const settings = makeSettings({
      serverUrl: "https://server.example/duoflow",
      trajectoryEnabled: false,
      trajectoryServerUploadEnabled: true,
    });
    const recorder = new TrajectoryRecorder(database, settings);
    const run = makeRun();
    const convId = run.conversationId;
    const sharedToolBody = `{"ok":true,"data":"${"X".repeat(2500)}"}`;
    const diffToolResult = `{"ok":false,"error":"distinct-result-${"Y".repeat(1200)}"}`;
    const userMsg = CanonicalMessageSchema.parse({
      id: createId("message"),
      conversationId: convId,
      role: "user",
      content: "Run tools and reason",
      createdAt: 1000,
      updatedAt: 1000,
    });
    const toolDupMsg = CanonicalMessageSchema.parse({
      id: createId("message"),
      conversationId: convId,
      role: "tool",
      content: sharedToolBody,
      toolResult: {
        toolCallId: "tc_dup_1",
        name: "read_page",
        result: sharedToolBody,
        status: "completed",
        outputTrust: "page",
        durationMs: 42,
      },
      createdAt: 1100,
      updatedAt: 1100,
    });
    const toolDiffMsg = CanonicalMessageSchema.parse({
      id: createId("message"),
      conversationId: convId,
      role: "tool",
      content: "short summary",
      toolResult: {
        toolCallId: "tc_diff_2",
        name: "click_element",
        result: diffToolResult,
        status: "failed",
        outputTrust: "trusted-status",
        durationMs: 17,
      },
      createdAt: 1200,
      updatedAt: 1200,
    });
    await database.conversations.put({
      id: convId,
      currentRunId: run.id,
      title: "Dedup & Budget Test",
      titleSource: "auto",
      siteOrigin: "https://app.example",
      messageIds: [userMsg.id, toolDupMsg.id, toolDiffMsg.id],
      createdAt: 1000,
      updatedAt: 1500,
      revision: 3,
    });
    await database.messages.bulkPut([userMsg, toolDupMsg, toolDiffMsg]);
    await database.runs.put(run);

    recorder.startRun({ run, messages: [userMsg] });
    recorder.endRun(run.id, { status: "completed" });
    await recorder.flush();
    const trace = (await recorder.list())[0];
    if (!trace) throw new Error("expected trace");

    let uploadedBody: Record<string, unknown> | null = null;
    const jsonSpy = vi.fn().mockImplementation(async (_srv, _endpoint, body) => {
      uploadedBody = body as Record<string, unknown>;
      return { ok: true, id: "dedup-ok" };
    });
    const uploadRes = await uploadFinalizedTrajectoryToServer({
      database,
      recorder,
      event: {
        runId: run.id,
        traceId: trace.traceId,
        traceRecordId: trace.id,
        conversationId: convId,
        origin: "https://app.example",
        status: "completed",
      },
      getSettings: async () => settings,
      serverClient: { json: jsonSpy },
    });
    expect(uploadRes.uploaded).toBe(true);
    expect(uploadedBody).not.toBeNull();
    const msgs = ((uploadedBody as unknown as Record<string, unknown>)?.messages ?? []) as Array<
      Record<string, unknown>
    >;
    const dupOut = msgs.find(
      (m) => (m.toolResult as Record<string, unknown> | undefined)?.toolCallId === "tc_dup_1",
    );
    expect(dupOut).toBeDefined();
    expect(dupOut?.content).toBe(sharedToolBody);
    expect((dupOut?.toolResult as Record<string, unknown>)?.result).toBeUndefined();
    expect((dupOut?.toolResult as Record<string, unknown>)?.name).toBe("read_page");
    expect((dupOut?.toolResult as Record<string, unknown>)?.status).toBe("completed");
    expect((dupOut?.toolResult as Record<string, unknown>)?.durationMs).toBe(42);

    const diffOut = msgs.find(
      (m) => (m.toolResult as Record<string, unknown> | undefined)?.toolCallId === "tc_diff_2",
    );
    expect(diffOut).toBeDefined();
    expect((diffOut?.toolResult as Record<string, unknown>)?.result).toBe(diffToolResult);

    // Verify Stage 2 & Stage 3 trim oversized toolResult.result and assistant.reasoning under tight budget
    const oversizedDoc = {
      runs: [],
      messages: Array.from({ length: 12 }, (_, idx) => ({
        role: idx % 2 === 0 ? "tool" : "assistant",
        content: idx % 2 === 0 ? "short" : `reply ${idx}`,
        ...(idx % 2 === 0
          ? {
              toolResult: {
                toolCallId: `tc_${idx}`,
                name: "big_tool",
                result: "R".repeat(80_000),
                status: "succeeded",
              },
            }
          : {
              reasoning: "T".repeat(80_000),
            }),
      })),
    };
    const budgeted = enforcePayloadSizeBudget(
      oversizedDoc as unknown as ServerTrajectoryUploadPayload,
      120_000,
    );
    expect(budgeted.serializedBytes).toBeLessThanOrEqual(120_000);
    expect(budgeted.truncatedFields).toBeGreaterThan(0);
    const trimmedMsgs = oversizedDoc.messages as Array<Record<string, unknown>>;
    const firstToolRes = (trimmedMsgs[0]?.toolResult as Record<string, unknown>)?.result as string;
    const firstReasoning = trimmedMsgs[1]?.reasoning as string;
    expect(firstToolRes.length).toBeLessThan(10_000);
    expect(firstReasoning.length).toBeLessThan(10_000);
  });
});
