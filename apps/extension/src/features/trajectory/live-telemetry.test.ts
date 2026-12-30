import {
  type AgentRun,
  type CanonicalMessage,
  type LiveTelemetryEvent,
  LiveTelemetryEventSchema,
} from "@duoflow/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LiveTelemetryForwarder, redactTelemetryText, sanitizeUrlToOrigin } from "./live-telemetry";

function makeRun(overrides: Partial<AgentRun> = {}): AgentRun {
  return {
    id: "run_1" as AgentRun["id"],
    sessionId: "sess_1" as AgentRun["sessionId"],
    conversationId: "conv_1" as AgentRun["conversationId"],
    mode: "autonomous",
    source: "user",
    status: "running",
    target: {
      tabId: 1,
      frameId: 0,
      url: "https://user:pass@example.com/pricing?access_token=topsecret123#frag",
    },
    revision: 1,
    eventSequence: 1,
    autoSteeringCount: 0,
    lastAutoSteeringAt: 0,
    usage: {
      turns: 0,
      inputTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
      lastTurnMs: 0,
    },
    createdAt: 1_000,
    updatedAt: 1_000,
    ...overrides,
  };
}

function makeUserMsg(content: string): CanonicalMessage {
  return {
    id: "msg_1" as CanonicalMessage["id"],
    conversationId: "conv_1" as CanonicalMessage["conversationId"],
    role: "user",
    status: "complete",
    content,
    toolCallIds: [],
    artifactIds: [],
    modelArtifactIds: [],
    artifactDescriptions: {},
    createdAt: 1_000,
    updatedAt: 1_000,
  };
}

describe("LiveTelemetryForwarder", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("blocks all live telemetry until upload authorization is enabled and clears state on revocation or server switch (H1)", () => {
    vi.useFakeTimers();
    const sent: LiveTelemetryEvent[][] = [];
    const forwarder = new LiveTelemetryForwarder({
      extensionVersion: "0.101.29",
      sendEvents: (batch) => {
        sent.push(batch);
        return true;
      },
      now: () => 2_000,
    });

    // Even when server watches, unauthorized forwarder sends nothing and stores no run metadata.
    forwarder.setWatched(true);
    forwarder.onRunStarted({
      run: makeRun(),
      messages: [makeUserMsg("Private prompt")],
    });
    forwarder.onTrajectoryEvent("run_1", "tool.call", {
      callId: "tc_0",
      name: "click",
      arguments: { selector: "#buy" },
    });
    vi.advanceTimersByTime(500);
    expect(sent).toHaveLength(0);
    expect(forwarder.runIdForSession("sess_1")).toBeUndefined();

    // Enabling policy authorizes subsequent runs.
    forwarder.setPolicy({
      enabled: true,
      serverIdentity: "https://server-a.example",
      secrets: ["configured-secret-xyz"],
    });
    forwarder.onRunStarted({
      run: makeRun({ id: "run_2" as AgentRun["id"], sessionId: "sess_2" as AgentRun["sessionId"] }),
      messages: [makeUserMsg("Authorized prompt with configured-secret-xyz")],
    });
    expect(sent).toHaveLength(1);
    expect(sent[0]?.[0]?.title).not.toContain("configured-secret-xyz");

    // Switching server clears queued events and active metadata immediately.
    forwarder.onTrajectoryEvent("run_2", "tool.call", {
      callId: "tc_1",
      name: "click",
      arguments: { selector: "#ok" },
    });
    forwarder.setPolicy({
      enabled: true,
      serverIdentity: "https://server-b.example",
      secrets: [],
    });
    vi.advanceTimersByTime(500);
    expect(sent).toHaveLength(1);
    expect(forwarder.isWatched()).toBe(false);
    expect(forwarder.runIdForSession("sess_2")).toBeUndefined();

    // New server explicitly enables watch, then revoking authorization clears buffered events.
    forwarder.setWatched(true);
    forwarder.onRunStarted({
      run: makeRun({ id: "run_3" as AgentRun["id"], sessionId: "sess_3" as AgentRun["sessionId"] }),
      messages: [makeUserMsg("Another prompt")],
    });
    forwarder.onTrajectoryEvent("run_3", "tool.call", { callId: "tc_2", name: "click" });
    forwarder.setPolicy({ enabled: false, serverIdentity: "https://server-b.example" });
    vi.advanceTimersByTime(500);
    expect(sent).toHaveLength(2); // only run.start for run_3 before revocation
    expect(forwarder.runIdForSession("sess_3")).toBeUndefined();
  });

  it("emits zero events when unwatched and sends resumed mid-run snapshot with seq=0 once watched (M2)", () => {
    const sent: LiveTelemetryEvent[][] = [];
    const forwarder = new LiveTelemetryForwarder({
      extensionVersion: "0.101.29",
      sendEvents: (batch) => {
        sent.push(batch);
        return true;
      },
      now: () => 2_000,
      initialEnabled: true,
    });

    forwarder.onRunStarted({
      run: makeRun(),
      messages: [makeUserMsg("Check pricing")],
    });
    forwarder.onTrajectoryEvent("run_1", "tool.call", {
      callId: "tc_1",
      name: "read_page",
      arguments: { selector: "main" },
    });

    expect(sent).toHaveLength(0);
    expect(forwarder.runIdForSession("sess_1")).toBe("run_1");

    // Admin begins watching mid-run -> immediate run.start snapshot with resumed=true and seq=0
    forwarder.setWatched(true);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toHaveLength(1);
    const snapshot = sent[0]?.[0];
    expect(snapshot?.eventType).toBe("run.start");
    expect(snapshot?.seq).toBe(0);
    expect(snapshot?.data?.resumed).toBe(true);
    expect(snapshot?.origin).toBe("https://example.com");
    expect(snapshot?.siteUrl).toBeUndefined();
    expect(LiveTelemetryEventSchema.safeParse(snapshot).success).toBe(true);
  });

  it("strips URLs to origin, redacts configured secrets & sensitive tool previews, and emits totalTokens (H2, M4)", () => {
    vi.useFakeTimers();
    const sent: LiveTelemetryEvent[][] = [];
    const forwarder = new LiveTelemetryForwarder({
      extensionVersion: "0.101.29",
      sendEvents: (batch) => {
        sent.push(batch);
        return true;
      },
      now: () => 5_000,
      flushIntervalMs: 250,
    });
    forwarder.setPolicy({
      enabled: true,
      serverIdentity: "https://server.example",
      secrets: ["my-settings-api-key-999"],
    });

    forwarder.setWatched(true);
    forwarder.onRunStarted({
      run: makeRun(),
      messages: [
        makeUserMsg(
          "Visit https://alice:pw@secret.example/path?access_token=abc123456 with Bearer supersecret123456 and my-settings-api-key-999",
        ),
      ],
    });
    expect(sent).toHaveLength(1);
    const startEv = sent[0]?.[0];
    expect(startEv?.origin).toBe("https://example.com");
    expect(startEv?.siteUrl).toBeUndefined();
    expect(startEv?.title).toContain("https://secret.example");
    expect(startEv?.title).not.toContain("alice:pw");
    expect(startEv?.title).not.toContain("abc123456");
    expect(startEv?.title).not.toContain("supersecret123456");
    expect(startEv?.title).not.toContain("my-settings-api-key-999");

    forwarder.onModelEvent("run_1", "model.start", { model: "gpt-5.4" }, ["my-provider-secret"]);
    forwarder.onTrajectoryEvent("run_1", "tool.call", {
      callId: "tc_2",
      name: "type_text",
      arguments: {
        selector: "#password-input",
        text: "hunter2-secret-value",
        url: "https://login.example.com/auth?code=999999",
        apiKey: "sk-1234567890abcdef",
        headers: { Authorization: "Bearer tok_secret_value_12345" },
      },
    });
    forwarder.onTrajectoryEvent("run_1", "tool.result", {
      callId: "tc_2",
      name: "type_text",
      result: {
        ok: true,
        durationMs: 40,
        observation: { html: "<input value='hunter2-secret-value'>", status: "ok" },
      },
    });
    forwarder.onModelEvent(
      "run_1",
      "model.response",
      {
        model: "gpt-5.4",
        durationMs: 420,
        usage: { inputTokens: 100, outputTokens: 50 },
        text: "Done with my-provider-secret and my-settings-api-key-999",
      },
      ["my-provider-secret"],
    );

    expect(sent).toHaveLength(1);
    vi.advanceTimersByTime(300);

    expect(sent).toHaveLength(2);
    const batch = sent[1] ?? [];
    expect(batch.map((e) => e.eventType)).toEqual([
      "model.request",
      "tool.call",
      "tool.result",
      "model.response",
    ]);
    for (const ev of batch) {
      expect(LiveTelemetryEventSchema.safeParse(ev).success).toBe(true);
    }

    const toolArgs = String(batch[1]?.data?.argsPreview ?? "");
    expect(toolArgs).not.toContain("hunter2-secret-value");
    expect(toolArgs).not.toContain("sk-1234567890abcdef");
    expect(toolArgs).not.toContain("tok_secret_value_12345");
    expect(toolArgs).not.toContain("code=999999");
    expect(toolArgs).toContain("https://login.example.com");
    expect(toolArgs).toContain("[REDACTED]");

    const toolResultPreview = String(batch[2]?.data?.resultPreview ?? "");
    expect(toolResultPreview).not.toContain("hunter2-secret-value");
    expect(toolResultPreview).not.toContain("<input");

    const modelData = batch[3]?.data ?? {};
    expect(String(modelData.resultPreview ?? "")).not.toContain("my-provider-secret");
    expect(String(modelData.resultPreview ?? "")).not.toContain("my-settings-api-key-999");
    expect(modelData.inputTokens).toBe(100);
    expect(modelData.outputTokens).toBe(50);
    expect(modelData.totalTokens).toBe(150);

    forwarder.onRunTerminal("run_1", "completed");
    expect(sent).toHaveLength(3);
    expect(sent[2]?.[0]?.eventType).toBe("run.end");
    expect(forwarder.runIdForSession("sess_1")).toBeUndefined();
  });

  it("drops queued events when unwatched", () => {
    vi.useFakeTimers();
    const sent: LiveTelemetryEvent[][] = [];
    const forwarder = new LiveTelemetryForwarder({
      extensionVersion: "0.101.29",
      sendEvents: (batch) => {
        sent.push(batch);
        return true;
      },
      flushIntervalMs: 300,
      initialEnabled: true,
    });
    forwarder.setWatched(true);
    forwarder.onTrajectoryEvent("run_1", "tool.call", { callId: "c1", name: "click" });
    forwarder.setWatched(false);
    vi.advanceTimersByTime(500);
    expect(sent).toHaveLength(0);
  });

  it("sanitizes URLs to origin and redacts inline and JSON secrets (R2-02)", () => {
    expect(sanitizeUrlToOrigin("https://u:p@example.com:8443/a/b?token=123#sec")).toBe(
      "https://example.com:8443",
    );
    expect(sanitizeUrlToOrigin("javascript:alert(1)")).toBeUndefined();
    expect(
      redactTelemetryText(
        "Bearer abcdef1234567890 sk-abcdef1234567890 https://a.test/cb?access_token=xyz12345",
      ),
    ).toBe("[REDACTED] [REDACTED] https://a.test");
    const redactedJson = redactTelemetryText('{"password":"hunter2","api_key":"secret999"}');
    expect(redactedJson).not.toContain("hunter2");
    expect(redactedJson).not.toContain("secret999");
    expect(redactedJson).toContain('"[REDACTED]"');
  });

  it("blocks old-run events after server switch (R2-01), masks sensitive tool failure observations (R2-02), and preserves seq on approval resume (R2-03)", () => {
    vi.useFakeTimers();
    const sent: Array<{ batch: LiveTelemetryEvent[]; serverIdentity?: string | undefined }> = [];
    const forwarder = new LiveTelemetryForwarder({
      extensionVersion: "0.101.29",
      sendEvents: (batch, serverIdentity) => {
        sent.push({ batch, serverIdentity });
        return true;
      },
      now: () => 10_000,
      flushIntervalMs: 100,
    });

    // Authorize server A and start run_1
    forwarder.setPolicy({ enabled: true, serverIdentity: "server-a" });
    forwarder.setWatched(true);
    forwarder.onRunStarted({ run: makeRun(), messages: [makeUserMsg("Start")] });
    forwarder.onModelEvent("run_1", "model.start", { model: "gpt-5.4" });
    forwarder.onTrajectoryEvent("run_1", "tool.result", {
      callId: "tc_fill",
      name: "browser_fill",
      result: { ok: false, observation: "secret-form-value-123" },
    });
    vi.advanceTimersByTime(150);

    // R2-02: sensitive tool failure never leaks observation into error or resultPreview
    const fillResultEv = sent.flatMap((x) => x.batch).find((e) => e.eventType === "tool.result");
    expect(fillResultEv?.data?.error).toBe("Tool execution failed");
    expect(JSON.stringify(fillResultEv)).not.toContain("secret-form-value-123");

    // R2-03: approval resume calls onRunStarted again -> preserves nextSeq (> 3)
    const maxSeqBeforeResume = Math.max(...sent.flatMap((x) => x.batch).map((e) => e.seq ?? 0));
    forwarder.onRunStarted({ run: makeRun(), messages: [makeUserMsg("Resumed")] });
    forwarder.onModelEvent("run_1", "model.response", {
      model: "gpt-5.4",
      usage: { inputTokens: 10, outputTokens: 5 },
    });
    vi.advanceTimersByTime(150);
    const postResumeModelEv = sent
      .flatMap((x) => x.batch)
      .find((e) => e.eventType === "model.response");
    expect(postResumeModelEv?.seq).toBeGreaterThan(maxSeqBeforeResume);

    // R2-01: switch to server B -> drops watched & activeRuns; old run_1 can NEVER emit again
    const countBeforeSwitch = sent.length;
    forwarder.setPolicy({ enabled: true, serverIdentity: "server-b" });
    expect(forwarder.isWatched()).toBe(false);
    expect(forwarder.isActive()).toBe(false);
    forwarder.onModelEvent("run_1", "model.response", { model: "gpt-5.4", text: "leaked" });
    forwarder.onRunTerminal("run_1", "completed");
    vi.advanceTimersByTime(200);
    expect(sent).toHaveLength(countBeforeSwitch);

    // Even after server B sends telemetry.watch: true, old run_1 still cannot emit
    forwarder.setWatched(true);
    forwarder.onModelEvent("run_1", "model.response", { model: "gpt-5.4", text: "still leaked" });
    vi.advanceTimersByTime(200);
    expect(sent).toHaveLength(countBeforeSwitch);
  });
});
