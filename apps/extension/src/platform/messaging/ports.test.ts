import {
  type AgentRun,
  AgentRunSchema,
  type ConversationId,
  createId,
  type RunEventType,
  type RunId,
  type SessionId,
} from "@web-assist/contracts";
import { describe, expect, it, vi } from "vitest";
import { type RuntimePort, registerRunSnapshotPort } from "./ports";

function makeRun(
  overrides: Partial<AgentRun> & { id?: RunId; conversationId: ConversationId },
): AgentRun {
  return AgentRunSchema.parse({
    id: overrides.id ?? (createId("run") as RunId),
    sessionId: overrides.sessionId ?? (createId("session") as SessionId),
    contextScope: "unbound",
    mode: "guarded",
    status: "completed",
    providerProfileId: "profile_1",
    providerModel: "gpt-4o",
    revision: 1,
    eventSequence: 1,
    createdAt: 1_000,
    updatedAt: 1_000,
    ...overrides,
  });
}

function createMockPort(): RuntimePort & { posted: unknown[]; disconnect: () => void } {
  const posted: unknown[] = [];
  const disconnectListeners = new Set<() => void>();
  return {
    name: "web-assist.run-snapshots",
    posted,
    postMessage(message: unknown) {
      posted.push(message);
    },
    onMessage: {
      addListener: vi.fn(),
      removeListener: vi.fn(),
    },
    onDisconnect: {
      addListener(listener: () => void) {
        disconnectListeners.add(listener);
      },
      removeListener(listener: () => void) {
        disconnectListeners.delete(listener);
      },
    },
    disconnect() {
      for (const listener of [...disconnectListeners]) listener();
    },
  };
}

describe("registerRunSnapshotPort", () => {
  it("replays only the canonical run per conversation and drops stale live events from superseded runs", async () => {
    const port = createMockPort();
    let emit: ((run: AgentRun, eventType: RunEventType) => void) | undefined;
    const conv1 = createId("conversation") as ConversationId;
    const pausedRun = makeRun({
      conversationId: conv1,
      status: "paused",
      createdAt: 2_000,
      updatedAt: 2_000,
      revision: 3,
    });
    const abortedRun = makeRun({
      conversationId: conv1,
      status: "aborted",
      createdAt: 1_000,
      updatedAt: 1_500,
      revision: 8,
    });

    const cleanup = registerRunSnapshotPort(port, {
      async listRuns() {
        return [pausedRun, abortedRun];
      },
      subscribeSnapshots(listener) {
        emit = listener;
        return () => {
          emit = undefined;
        };
      },
    });

    await Promise.resolve();
    await Promise.resolve();

    expect(port.posted).toHaveLength(1);
    expect((port.posted[0] as { run: AgentRun }).run.id).toBe(pausedRun.id);

    // Late event from the superseded aborted run must be dropped.
    emit?.({ ...abortedRun, revision: 9, updatedAt: 3_000 }, "aborted");
    expect(port.posted).toHaveLength(1);

    // Newer event for the active paused run is delivered.
    emit?.({ ...pausedRun, status: "running", revision: 4, updatedAt: 3_100 }, "resumed");
    expect(port.posted).toHaveLength(2);
    expect((port.posted[1] as { run: AgentRun }).run.status).toBe("running");

    cleanup();
  });
});
