import "fake-indexeddb/auto";

import {
  AgentRunSchema,
  ConversationSchema,
  createId,
  ToolCallSchema,
} from "@web-assist/contracts";
import { afterEach, describe, expect, it } from "vitest";

import { WebAssistDatabase } from "../../platform/storage/database";
import { ToolRegistry } from "../tools/registry";
import { registerAgentStatusTools } from "./agent-status-tools";

const databases: WebAssistDatabase[] = [];

afterEach(async () => {
  await Promise.all(databases.splice(0).map((database) => database.delete()));
});

describe("update_agent_status tool", () => {
  it("registers the local status notebook tool and updates the Run conversation", async () => {
    const database = new WebAssistDatabase(`agent-status-tool-${crypto.randomUUID()}`);
    databases.push(database);
    const conversationId = createId("conversation");
    const run = AgentRunSchema.parse({
      id: createId("run"),
      sessionId: createId("session"),
      conversationId,
      mode: "guarded",
      status: "paused",
      revision: 1,
      eventSequence: 1,
      createdAt: 1,
      updatedAt: 1,
    });
    await database.runs.put(run);
    await database.conversations.put(
      ConversationSchema.parse({
        id: conversationId,
        title: "工具测试",
        messageIds: [],
        createdAt: 1,
        updatedAt: 1,
        revision: 0,
      }),
    );

    const registry = registerAgentStatusTools(new ToolRegistry(), database);
    const registered = registry.get("update_agent_status");
    expect(registered?.definition.parameters).toMatchObject({
      type: "object",
      properties: {
        action: { enum: ["merge", "replace", "clear"] },
        expected_revision: { type: "integer", minimum: 0 },
      },
      additionalProperties: false,
    });
    if (!registered) throw new Error("status tool was not registered");
    const call = ToolCallSchema.parse({
      id: createId("tool"),
      runId: run.id,
      name: "update_agent_status",
      arguments: { focus: "remember this" },
      capability: registered.definition.capability,
      definitionDigest: "0".repeat(64),
      status: "planned",
      idempotencyKey: crypto.randomUUID(),
      createdAt: 1,
      updatedAt: 1,
    });

    const result = await registered.execute(call, { site: "https://example.test" });
    expect(JSON.parse(result.observation)).toMatchObject({ ok: true, revision: 1 });
    expect(result.observation).not.toContain("remember this");
    await expect(database.conversations.get(conversationId)).resolves.toMatchObject({
      agentStatus: { focus: "remember this", revision: 1 },
    });
  });

  it("does not use a conversation id supplied in tool arguments", async () => {
    const database = new WebAssistDatabase(`agent-status-tool-${crypto.randomUUID()}`);
    databases.push(database);
    const runConversationId = createId("conversation");
    const suppliedConversationId = createId("conversation");
    const run = AgentRunSchema.parse({
      id: createId("run"),
      sessionId: createId("session"),
      conversationId: runConversationId,
      mode: "guarded",
      status: "paused",
      revision: 1,
      eventSequence: 1,
      createdAt: 1,
      updatedAt: 1,
    });
    await database.runs.put(run);
    await database.conversations.bulkPut([
      ConversationSchema.parse({
        id: runConversationId,
        title: "运行会话",
        messageIds: [],
        createdAt: 1,
        updatedAt: 1,
        revision: 0,
      }),
      ConversationSchema.parse({
        id: suppliedConversationId,
        title: "不可写入",
        messageIds: [],
        createdAt: 1,
        updatedAt: 1,
        revision: 0,
      }),
    ]);
    const registered = registerAgentStatusTools(new ToolRegistry(), database).get(
      "update_agent_status",
    );
    if (!registered) throw new Error("status tool was not registered");
    const call = ToolCallSchema.parse({
      id: createId("tool"),
      runId: run.id,
      name: "update_agent_status",
      arguments: { focus: "run only", conversationId: suppliedConversationId },
      capability: registered.definition.capability,
      definitionDigest: "0".repeat(64),
      status: "planned",
      idempotencyKey: crypto.randomUUID(),
      createdAt: 1,
      updatedAt: 1,
    });

    await expect(registered.execute(call, { site: "https://example.test" })).rejects.toThrow();
    await expect(database.conversations.get(runConversationId)).resolves.not.toHaveProperty(
      "agentStatus",
    );
    await expect(database.conversations.get(suppliedConversationId)).resolves.not.toHaveProperty(
      "agentStatus",
    );
  });
});
