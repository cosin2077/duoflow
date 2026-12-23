import "fake-indexeddb/auto";
import { type AgentRun, createId } from "@duoflow/contracts";
import { expect, it } from "vitest";
import {
  type BackgroundTabTaskEnvelope,
  DuoFlowDatabase,
  type SubAgentRunRecord,
} from "../../platform/storage/database";
import { taskRelations } from "./relations";

it("joins only live child runs by bound tab and excludes raw research transcripts", async () => {
  const db = new DuoFlowDatabase(crypto.randomUUID());
  try {
    const parentRunId = createId("run"),
      childRunId = createId("run");
    await db.runs.put({ id: childRunId, status: "paused", target: { tabId: 8 } } as AgentRun);
    await db.backgroundTabTasks.put({
      id: "active",
      sourceRunId: parentRunId,
      childRunId,
      tabId: 8,
      status: "active",
    } as BackgroundTabTaskEnvelope);
    await db.subAgentRuns.put({
      id: "research",
      ownerConversationId: createId("conversation"),
      parentRunId,
      task: "read",
      updatedAt: 2,
      status: "running",
      summary: "private",
    } as SubAgentRunRecord);
    const result = await taskRelations(db);
    expect(result.children).toMatchObject([
      { parentRunId, run: { id: childRunId, status: "paused" } },
    ]);
    expect(result.research[0]).toMatchObject({ title: "read", parentRunId });
    expect(result.research[0]).not.toHaveProperty("summary");
    await db.backgroundTabTasks.update("active", { tabId: 9 });
    expect((await taskRelations(db)).children).toEqual([]);
  } finally {
    await db.delete();
  }
});
