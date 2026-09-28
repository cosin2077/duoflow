import {
  type AgentRun,
  createId,
  type RunEvent,
  type RuntimeLifecycleEventType,
} from "@web-assist/contracts";
import { describe, expect, it, vi } from "vitest";

import { connectRunLifecycle } from "./lifecycle";

function run(status: AgentRun["status"]): AgentRun {
  return {
    id: createId("run"),
    sessionId: createId("session"),
    conversationId: createId("conversation"),
    mode: "guarded",
    status,
    target: { tabId: 4, frameId: 0, documentId: "document-1" },
    autoSteeringCount: 0,
    lastAutoSteeringAt: 0,
    usage: { turns: 0, inputTokens: 0, outputTokens: 0, totalTokens: 0, lastTurnMs: 0 },
    revision: 1,
    eventSequence: 1,
    createdAt: 1,
    updatedAt: 1,
  };
}

function event(type: RunEvent["type"]): RunEvent {
  return {
    id: createId("event"),
    runId: createId("run"),
    sequence: 1,
    type,
    payload: {},
    createdAt: 1,
  };
}

type Emit = (
  type: RuntimeLifecycleEventType,
  payload: Record<string, unknown>,
  options: {
    source: string;
    scope: { conversationId: string; runId: string; tabId?: number };
    correlationId: string;
  },
) => Promise<undefined>;

describe("connectRunLifecycle", () => {
  it("maps committed run, tool, navigation, and compaction events", async () => {
    let listener: ((run: AgentRun, event: RunEvent) => void) | undefined;
    const emit = vi.fn<Emit>(async () => undefined);
    const disconnect = connectRunLifecycle(
      {
        subscribeSnapshots(current) {
          listener = current;
          return () => {
            listener = undefined;
          };
        },
      },
      { emit },
    );

    listener?.(run("running"), event("started"));
    listener?.(run("waiting_tool"), event("tool_dispatched"));
    listener?.(run("waiting_document"), event("document_waiting"));
    listener?.(run("running"), event("compaction_requested"));
    listener?.(run("completed"), event("completed"));
    await vi.waitFor(() => expect(emit).toHaveBeenCalledTimes(5));

    expect(emit.mock.calls.map(([type]) => type)).toEqual([
      "agent.run.started",
      "tool.started",
      "navigation.resume.requested",
      "conversation.compact.requested",
      "agent.run.completed",
    ]);
    expect(emit.mock.calls[0]?.[2]).toMatchObject({
      scope: expect.objectContaining({ tabId: 4 }),
    });
    disconnect();
    expect(listener).toBeUndefined();
  });

  it("maps failed and aborted terminal runs without throwing into the supervisor", async () => {
    let listener: ((run: AgentRun, event: RunEvent) => void) | undefined;
    const emit = vi
      .fn<Emit>()
      .mockRejectedValueOnce(new Error("storage unavailable"))
      .mockResolvedValue(undefined);
    const onError = vi.fn();
    connectRunLifecycle(
      {
        subscribeSnapshots(current) {
          listener = current;
          return () => undefined;
        },
      },
      { emit },
      { onError },
    );

    expect(() => listener?.(run("failed"), event("failed"))).not.toThrow();
    expect(() => listener?.(run("aborted"), event("aborted"))).not.toThrow();
    await vi.waitFor(() => expect(emit).toHaveBeenCalledTimes(2));
    expect(emit.mock.calls.map(([type]) => type)).toEqual([
      "agent.run.failed",
      "agent.run.cancelled",
    ]);
    expect(onError).toHaveBeenCalledWith(expect.any(Error), {
      eventType: "agent.run.failed",
      runId: expect.any(String),
      stage: "runtime-event-emit",
    });
  });
});
