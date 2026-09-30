import { createId } from "@web-assist/contracts";
import { describe, expect, it } from "vitest";

import {
  buildAgentStatusSnapshot,
  createAgentStatusMessage,
  formatAgentStatusForModel,
} from "./agent-status";

describe("agent status model projection", () => {
  it("keeps runtime facts and active todo before lower priority fields", () => {
    const snapshot = buildAgentStatusSnapshot({
      notebook: {
        revision: 7,
        focus: "focus <untrusted>",
        todo: [
          { id: "todo-1", text: "finish the task", status: "in_progress" },
          { id: "todo-2", text: "done", status: "completed" },
        ],
        recent: ["one", "two", "three"],
        counters: { calls: 4 },
        updatedAt: 10,
      },
      phase: "requesting",
      detail: "waiting for model",
      iteration: 2,
      maxIterations: 20,
      queue: 1,
      toolCalls: 4,
    });

    expect(snapshot).toMatchObject({
      phase: "requesting",
      focus: "focus <untrusted>",
      todo: [{ id: "todo-1", text: "finish the task", status: "in_progress" }],
      revision: 7,
    });
    expect(snapshot).not.toHaveProperty(
      "todo",
      expect.arrayContaining([expect.objectContaining({ status: "completed" })]),
    );
  });

  it("drops lower priority facts before active todo when the final envelope reaches its budget", () => {
    const repeated = (value: string, length: number) => value.repeat(length).slice(0, length);
    const snapshot = buildAgentStatusSnapshot({
      notebook: {
        revision: 7,
        focus: repeated("focus", 220),
        todo: Array.from({ length: 8 }, (_, index) => ({
          id: repeated(String(index + 1), 80),
          text: repeated("todo", 180),
          status: "in_progress" as const,
        })),
        recent: Array.from({ length: 3 }, () => repeated("recent", 180)),
        counters: Object.fromEntries(
          Array.from({ length: 8 }, (_, index) => [repeated(String(index + 1), 60), 1_000_000]),
        ),
        updatedAt: 10,
      },
      phase: repeated("phase", 80),
      detail: repeated("detail", 160),
      iteration: 1_000_000,
      maxIterations: 1_000_000,
      queue: 1_000_000,
      toolCalls: 1_000_000,
      tools: Object.fromEntries(
        Array.from({ length: 8 }, (_, index) => [`tool-${index + 1}`, 1_000_000]),
      ),
      lastTool: repeated("tool", 80),
      lastToolStatus: repeated("status", 40),
    });
    const message = createAgentStatusMessage(createId("conversation"), snapshot, 1);

    expect(message.content.length).toBeLessThanOrEqual(3_200);
    expect(snapshot.todo).toHaveLength(8);
    expect(snapshot.recent).toBeUndefined();
    expect(snapshot.counters).toBeUndefined();
    expect(snapshot.tools).toBeUndefined();
  });

  it("projects task details only into the matching user task and marks them untrusted", () => {
    const notebook = {
      taskCycleId: "message-current",
      goal: "Finish current task",
      completionCriteria: "Focused checks pass",
      taskPhase: "verification",
      taskStatus: "blocked" as const,
      evidenceRefs: ["vitest:42/42"],
      verification: "inconclusive" as const,
      stopReason: "Waiting for user input",
    };
    const current = buildAgentStatusSnapshot({
      notebook,
      currentTaskCycleId: "message-current",
    });
    expect(current).toMatchObject({
      goal: "Finish current task",
      completionCriteria: "Focused checks pass",
      taskPhase: "verification",
      taskStatus: "blocked",
      evidenceRefs: ["vitest:42/42"],
      verification: "inconclusive",
      stopReason: "Waiting for user input",
    });
    const message = createAgentStatusMessage(createId("conversation"), current, 1);
    expect(JSON.parse(message.content).payload).toMatchObject({ goal: "Finish current task" });
    expect(message.promptEnvelope).toMatchObject({ trust: "untrusted", meta: { ephemeral: true } });

    const nextTask = buildAgentStatusSnapshot({ notebook, currentTaskCycleId: "message-next" });
    expect(nextTask).not.toHaveProperty("goal");
    expect(nextTask).not.toHaveProperty("evidenceRefs");
  });

  it("formats an ephemeral untrusted envelope within the 3200 character budget", () => {
    const snapshot = buildAgentStatusSnapshot({
      notebook: {
        revision: 1,
        focus: "<script>alert('x')</script> & \"quoted\"",
        recent: Array.from({ length: 3 }, () => "recent ".repeat(100)),
        counters: Object.fromEntries(
          Array.from({ length: 8 }, (_, index) => [`counter-${index}`, 1]),
        ),
        todo: Array.from({ length: 8 }, (_, index) => ({
          id: `todo-${index}`,
          text: "todo ".repeat(100),
          status: "pending" as const,
        })),
        updatedAt: 1,
      },
    });
    const formatted = formatAgentStatusForModel(snapshot);

    expect(formatted.length).toBeLessThanOrEqual(3_200);
    expect(formatted).toContain(
      '<agent_status source="agent-status" trust="untrusted" ephemeral="true">',
    );
    expect(formatted).toContain("&lt;script&gt;");
    expect(formatted).not.toContain("<script>");

    const message = createAgentStatusMessage(createId("conversation"), snapshot, 1);
    expect(message.content.length).toBeLessThanOrEqual(3_200);
    expect(JSON.parse(message.content)).toMatchObject({
      __wa_message: {
        kind: "data",
        source: "agent-status",
        trust: "untrusted",
        ephemeral: true,
      },
      payload: { focus: "<script>alert('x')</script> & \"quoted\"" },
    });
  });

  it("creates a transient message without putting status into a transcript", () => {
    const conversationId = createId("conversation");
    const message = createAgentStatusMessage(
      conversationId,
      buildAgentStatusSnapshot({ phase: "tool", detail: "page_snapshot" }),
      12,
    );

    expect(message).toMatchObject({
      conversationId,
      role: "user",
      content: expect.stringContaining('"source":"agent-status"'),
      promptEnvelope: {
        kind: "data",
        source: "agent-status",
        trust: "untrusted",
        meta: { ephemeral: true },
      },
      createdAt: 12,
      updatedAt: 12,
    });
    expect(JSON.parse(message.content)).toMatchObject({
      __wa_message: {
        kind: "data",
        source: "agent-status",
        trust: "untrusted",
        ephemeral: true,
      },
      payload: { phase: "tool", detail: "page_snapshot" },
    });
  });
});
