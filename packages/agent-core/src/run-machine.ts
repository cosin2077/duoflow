import type { AgentRun, RunEvent, RunEventType, RunStatus } from "@web-assist/contracts";
import { AgentRunSchema, PageTargetSchema, RunEventSchema } from "@web-assist/contracts";

const allowedEvents: Record<RunStatus, ReadonlySet<RunEventType>> = {
  created: new Set(["created", "started", "document_rebound", "aborted", "failed"]),
  running: new Set([
    "model_requested",
    "auto_steered",
    "compaction_requested",
    "steering_applied",
    "tool_planned",
    "tool_committed",
    "document_waiting",
    "document_rebound",
    "runtime_recovered",
    "paused",
    "completed",
    "failed",
    "aborted",
    "uncertain",
  ]),
  waiting_model: new Set([
    "model_completed",
    "compaction_requested",
    "tool_planned",
    "document_rebound",
    "runtime_recovered",
    "paused",
    "failed",
    "aborted",
  ]),
  waiting_tool: new Set([
    "tool_dispatched",
    "compaction_requested",
    "tool_committed",
    "document_waiting",
    "document_rebound",
    "runtime_recovered",
    "paused",
    "failed",
    "aborted",
    "uncertain",
  ]),
  waiting_document: new Set([
    "document_bound",
    "tab_opened",
    "paused",
    "failed",
    "aborted",
    "uncertain",
  ]),
  paused: new Set(["document_rebound", "resumed", "aborted"]),
  uncertain: new Set(["document_rebound", "resumed", "paused", "aborted", "failed"]),
  completed: new Set(),
  failed: new Set(),
  aborted: new Set(),
};

export class RunTransitionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RunTransitionError";
  }
}

function statusForEvent(type: RunEventType): RunStatus {
  switch (type) {
    case "created":
      return "created";
    case "started":
    case "model_completed":
    case "auto_steered":
    case "steering_applied":
    case "tool_committed":
    case "document_bound":
    case "resumed":
      return "running";
    case "compaction_requested":
      return "waiting_tool";
    case "document_rebound":
    case "runtime_recovered":
      return "running";
    case "model_requested":
      return "waiting_model";
    case "tool_planned":
    case "tool_dispatched":
      return "waiting_tool";
    case "document_waiting":
    case "tab_opened":
      return "waiting_document";
    case "paused":
      return "paused";
    case "completed":
      return "completed";
    case "failed":
      return "failed";
    case "aborted":
      return "aborted";
    case "uncertain":
      return "uncertain";
  }
}

export function transitionRun(runInput: AgentRun, eventInput: RunEvent): AgentRun {
  const run = AgentRunSchema.parse(runInput);
  const event = RunEventSchema.parse(eventInput);

  if (event.runId !== run.id) {
    throw new RunTransitionError("Run event belongs to another run");
  }
  if (event.sequence !== run.eventSequence + 1) {
    throw new RunTransitionError("Run event sequence is not contiguous");
  }
  if (!allowedEvents[run.status].has(event.type)) {
    throw new RunTransitionError(`Cannot apply ${event.type} while run is ${run.status}`);
  }

  const target =
    event.type === "document_bound" || event.type === "document_rebound"
      ? PageTargetSchema.parse(event.payload.target)
      : run.target;

  return AgentRunSchema.parse({
    ...run,
    ...(target ? { target } : {}),
    status:
      event.type === "document_rebound" || event.type === "compaction_requested"
        ? run.status
        : statusForEvent(event.type),
    revision: run.revision + 1,
    eventSequence: event.sequence,
    updatedAt: event.createdAt,
  });
}
