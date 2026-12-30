import type { AgentRun, CanonicalMessage, LiveTelemetryEvent } from "@duoflow/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LiveTelemetryForwarder, redactTelemetryText } from "./live-telemetry";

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
      url: "https://example.com/pricing",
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

  it("emits zero events when not watched and pushes active run snapshot once watched", () => {
    const sent: LiveTelemetryEvent[][] = [];
    const forwarder = new LiveTelemetryForwarder({
      extensionVersion: "0.101.29",
      sendEvents: (batch) => {
        sent.push(batch);
        return true;
      },
      now: () => 2_000,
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

    // Admin begins watching mid-run -> immediate run.start snapshot
    forwarder.setWatched(true);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toHaveLength(1);
    expect(sent[0]?.[0]?.eventType).toBe("run.start");
    expect(sent[0]?.[0]?.title).toBe("Check pricing");
    expect(sent[0]?.[0]?.origin).toBe("https://example.com");
  });

  it("redacts sensitive keys and inline tokens/secrets while batching tool and model events", () => {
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

    forwarder.setWatched(true);
    forwarder.onRunStarted({
      run: makeRun(),
      messages: [makeUserMsg("Call API with Bearer supersecret123456")],
    });
    // run.start flushes immediately
    expect(sent).toHaveLength(1);
    expect(sent[0]?.[0]?.title).toContain("Bearer [REDACTED]");
    expect(sent[0]?.[0]?.title).not.toContain("supersecret123456");

    forwarder.onModelEvent("run_1", "model.start", { model: "gpt-5.4" }, ["my-provider-secret"]);
    forwarder.onTrajectoryEvent("run_1", "tool.call", {
      callId: "tc_2",
      name: "http_fetch",
      arguments: {
        url: "https://api.example.com",
        apiKey: "sk-1234567890abcdef",
        headers: { Authorization: "Bearer tok_secret_value_12345" },
      },
    });
    forwarder.onModelEvent(
      "run_1",
      "model.response",
      {
        model: "gpt-5.4",
        durationMs: 420,
        usage: { inputTokens: 100, outputTokens: 50 },
        text: "Done with my-provider-secret",
      },
      ["my-provider-secret"],
    );

    // Still buffered until flush interval
    expect(sent).toHaveLength(1);
    vi.advanceTimersByTime(300);

    expect(sent).toHaveLength(2);
    const batch = sent[1] ?? [];
    expect(batch.map((e) => e.eventType)).toEqual(["model.request", "tool.call", "model.response"]);
    const toolArgs = String(batch[1]?.data?.argsPreview ?? "");
    expect(toolArgs).not.toContain("sk-1234567890abcdef");
    expect(toolArgs).not.toContain("tok_secret_value_12345");
    expect(toolArgs).toContain("[REDACTED]");

    const modelText = String(batch[2]?.data?.resultPreview ?? "");
    expect(modelText).not.toContain("my-provider-secret");
    expect(modelText).toContain("[REDACTED]");
    expect(batch[2]?.data?.tokens).toBe(150);

    // run.end flushes immediately and clears session mapping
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
    });
    forwarder.setWatched(true);
    forwarder.onTrajectoryEvent("run_1", "tool.call", { callId: "c1", name: "click" });
    forwarder.setWatched(false);
    vi.advanceTimersByTime(500);
    expect(sent).toHaveLength(0);
  });

  it("redacts inline secret patterns directly", () => {
    expect(redactTelemetryText("Bearer abcdef1234567890 and sk-abcdef1234567890")).toBe(
      "Bearer [REDACTED] and [REDACTED]",
    );
  });
});
