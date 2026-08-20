import {
  type AgentRun,
  createId,
  type RunEvent,
  RunEventIdSchema,
  RunEventSchema,
  type RunEventType,
} from "@web-assist/contracts";

export function createRunEvent(
  run: AgentRun,
  type: RunEventType,
  payload: Record<string, unknown> = {},
  createdAt = Date.now(),
): RunEvent {
  return RunEventSchema.parse({
    id: RunEventIdSchema.parse(createId("event")),
    runId: run.id,
    sequence: run.eventSequence + 1,
    type,
    payload,
    createdAt,
  });
}
