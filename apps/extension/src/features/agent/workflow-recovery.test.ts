import "fake-indexeddb/auto";

import type { ModelProvider } from "@web-assist/agent-core";
import {
  AgentRunSchema,
  type ConversationId,
  ConversationSchema,
  createId,
  type ProviderProfile,
  ProviderProfileSchema,
  type RunId,
  type SessionId,
  type ToolCallId,
  ToolCallSchema,
} from "@web-assist/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { WebAssistDatabase } from "../../platform/storage/database";
import { AgentSupervisor } from "../supervisor/supervisor";
import { AgentWorkflow } from "./workflow";

const databases: WebAssistDatabase[] = [];

afterEach(async () => {
  await Promise.all(databases.splice(0).map((db) => db.delete()));
});

function createNoopProvider(profile: ProviderProfile): ModelProvider {
  return {
    profile,
    async *stream() {
      yield { type: "finish", reason: "stop" } as const;
    },
  };
}

function createWorkflow(database: WebAssistDatabase, supervisor: AgentSupervisor) {
  return new AgentWorkflow({
    database,
    supervisor,
    tools: [],
    loadProviderProfile: async () =>
      ProviderProfileSchema.parse({
        id: "profile_test",
        name: "Test",
        baseUrl: "https://api.example.test/v1",
        apiKey: "sk-test",
        model: "gpt-4o-mini",
      }),
    createProvider: (profile) => createNoopProvider(profile),
    dispatchTool: async () => {
      throw new Error("dispatchTool should not be called during recovery test");
    },
  });
}

describe("MV3 Service Worker restart recovery & canonical currentRunId", () => {
  it("preserves paused approval across SW restart, resolves stale runId in O(1), and stops canonical run via stale runId", async () => {
    const database = new WebAssistDatabase(`web-assist-sw-recovery-${crypto.randomUUID()}`);
    databases.push(database);

    const convId = createId("conversation") as ConversationId;
    const oldRunId = createId("run") as RunId;
    const pausedRunId = createId("run") as RunId;
    const toolCallId = createId("tool") as ToolCallId;

    // Seed a conversation that went through an interrupt + continue cycle:
    // Run 1 was aborted; Run 2 is paused waiting for user approval; conversation.currentRunId points to Run 2.
    await database.conversations.put(
      ConversationSchema.parse({
        id: convId,
        currentRunId: pausedRunId,
        title: "Approval recovery test",
        titleSource: "manual",
        messageIds: [],
        createdAt: 1_000,
        updatedAt: 2_000,
        revision: 2,
      }),
    );
    await database.runs.bulkPut([
      AgentRunSchema.parse({
        id: oldRunId,
        sessionId: createId("session") as SessionId,
        conversationId: convId,
        contextScope: "unbound",
        mode: "guarded",
        status: "aborted",
        providerProfileId: "profile_test",
        providerModel: "gpt-4o-mini",
        revision: 4,
        eventSequence: 4,
        createdAt: 1_000,
        updatedAt: 1_500,
      }),
      AgentRunSchema.parse({
        id: pausedRunId,
        sessionId: createId("session") as SessionId,
        conversationId: convId,
        contextScope: "unbound",
        mode: "guarded",
        status: "paused",
        activeToolCallId: toolCallId,
        providerProfileId: "profile_test",
        providerModel: "gpt-4o-mini",
        revision: 2,
        eventSequence: 2,
        createdAt: 2_000,
        updatedAt: 2_000,
      }),
    ]);
    await database.toolCalls.put(
      ToolCallSchema.parse({
        id: toolCallId,
        runId: pausedRunId,
        idempotencyKey: `idem_${toolCallId}`,
        name: "save_memory",
        arguments: { content: "remember this" },
        definitionDigest: "a".repeat(64),
        capability: {
          effect: "reversible-write",
          scope: "local",
          risk: "medium",
          executor: "background",
          replay: "never",
          permissions: [],
        },
        status: "planned",
        artifactIds: [],
        createdAt: 2_000,
        updatedAt: 2_000,
      }),
    );

    // Simulate MV3 Service Worker cold restart: brand-new supervisor + workflow instance against the same DB.
    const supervisor = await AgentSupervisor.open(database);
    const workflow = createWorkflow(database, supervisor);

    await workflow.recover();

    // 1. Pending approval on Run 2 survives SW restart intact.
    const pending = await workflow.getPendingApproval(pausedRunId);
    expect(pending?.id).toBe(toolCallId);

    // 2. Reading with stale oldRunId resolves canonically to pausedRunId via Conversation.currentRunId.
    const canonical = await workflow.getCanonicalSnapshot(oldRunId);
    expect(canonical?.run.id).toBe(pausedRunId);
    expect(canonical?.run.status).toBe("paused");

    // 3. Status summary reports the single paused approval run cleanly.
    const summary = await workflow.getStatusSummary();
    expect(summary.approvalCount).toBe(1);
    expect(summary.attentionRunId).toBe(pausedRunId);

    // 4. Stopping via the stale oldRunId durably aborts the canonical pausedRunId!
    await workflow.stop(oldRunId, { kind: "user", code: "user_stop" });
    const afterStop = await workflow.getSnapshot(pausedRunId);
    expect(afterStop?.run.status).toBe("aborted");
    expect(await workflow.getPendingApproval(pausedRunId)).toBeUndefined();
  });
});
