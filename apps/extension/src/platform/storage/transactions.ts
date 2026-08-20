import {
  type AgentRun,
  AgentRunSchema,
  type RunEvent,
  RunEventSchema,
} from "@web-assist/contracts";

import type { WebAssistDatabase } from "./database";

export async function commitRunTransition(
  database: WebAssistDatabase,
  runInput: AgentRun,
  eventInput: RunEvent,
): Promise<void> {
  const run = AgentRunSchema.parse(runInput);
  const event = RunEventSchema.parse(eventInput);

  if (event.runId !== run.id || event.sequence !== run.eventSequence) {
    throw new Error("Run event does not match its snapshot");
  }

  await database.transaction("rw", database.runs, database.runEvents, async () => {
    const previous = await database.runs.get(run.id);
    const expectedSequence = (previous?.eventSequence ?? 0) + 1;
    const expectedRevision = (previous?.revision ?? 0) + 1;

    if (event.sequence !== expectedSequence || run.revision !== expectedRevision) {
      throw new Error("Run transition is stale");
    }

    await database.runEvents.add(event);
    await database.runs.put(run);
  });
}
