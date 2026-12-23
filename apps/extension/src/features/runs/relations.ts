import type { DuoFlowDatabase } from "../../platform/storage/database";

// Keep execution and approval authority in the original run. Research transcripts
// and tool arguments must not be copied to the task index.
export async function taskRelations(database: DuoFlowDatabase) {
  const [active, records] = await Promise.all([
    database.backgroundTabTasks.where("status").anyOf("active", "preparing").toArray(),
    database.subAgentRuns.orderBy("updatedAt").reverse().limit(100).toArray(),
  ]);
  const children = (
    await Promise.all(
      active.map(async (item) => {
        if (!item.childRunId) return;
        const run = await database.runs.get(item.childRunId);
        if (
          !run ||
          run.target?.tabId !== item.tabId ||
          ["aborted", "failed", "completed"].includes(run.status)
        )
          return;
        return { run, parentRunId: item.sourceRunId };
      }),
    )
  ).filter((item) => item !== undefined);
  return {
    children,
    research: records.map(({ id, parentRunId, ownerConversationId, task, status }) => ({
      id,
      parentRunId,
      conversationId: ownerConversationId,
      title: task.slice(0, 120),
      status,
    })),
  };
}
export type TaskRelations = Awaited<ReturnType<typeof taskRelations>>;
