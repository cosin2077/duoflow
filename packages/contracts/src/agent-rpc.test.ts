import { describe, expect, it } from "vitest";
import {
  AGENT_RPC_PARAM_SCHEMAS,
  AgentHistorySearchHitSchema,
  AgentStatusSummarySchema,
  AgentTaskTitleEntrySchema,
} from "./agent-rpc";
import { createId } from "./ids";

describe("agent-rpc contracts", () => {
  it("validates AgentStatusSummarySchema and rejects unknown fields", () => {
    const runId = createId("run");
    const parsed = AgentStatusSummarySchema.parse({
      activeCount: 1,
      approvalCount: 1,
      uncertainCount: 0,
      attentionRunId: runId,
      tabActiveCount: 1,
      tabStatus: "paused",
    });
    expect(parsed.attentionRunId).toBe(runId);
    expect(() =>
      AgentStatusSummarySchema.parse({
        activeCount: 0,
        approvalCount: 0,
        uncertainCount: 0,
        tabActiveCount: 0,
        extra: true,
      }),
    ).toThrow();
  });

  it("validates shared RPC param schemas and search/title results", () => {
    const runId = createId("run");
    const messageId = createId("message");
    expect(AGENT_RPC_PARAM_SCHEMAS["agent.get"].parse({ runId })).toEqual({ runId });
    expect(
      AGENT_RPC_PARAM_SCHEMAS["agent.recovery.resolve"].parse({ runId, decision: "discard" }),
    ).toEqual({ runId, decision: "discard" });
    expect(AgentHistorySearchHitSchema.parse({ runId, messageId, snippet: "hello" })).toEqual({
      runId,
      messageId,
      snippet: "hello",
    });
    expect(AgentTaskTitleEntrySchema.parse({ runId, title: "Task A" })).toEqual({
      runId,
      title: "Task A",
    });
  });
});
