import type { AgentRun, RunEvent, RunEventType, RunStatus } from "@duoflow/contracts";
import {
  AgentRunSchema,
  AgentTaskErrorSchema,
  ConversationActivityChangeSchema,
  PageTargetSchema,
  RunEventSchema,
  ToolCallIdSchema,
} from "@duoflow/contracts";

import { setConversationActivity } from "./agent/conversation-activity";

const allowedEvents: Record<RunStatus, ReadonlySet<RunEventType>> = {
  created: new Set([
    "created",
    "started",
    "activity_changed",
    "document_rebound",
    "aborted",
    "failed",
  ]),
  running: new Set([
    "activity_changed",
    "transcript_updated",
    "model_requested",
    "auto_steered",
    "compaction_requested",
    "steering_applied",
    "tool_planned",
    "tool_dispatched",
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
    "activity_changed",
    "transcript_updated",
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
    "activity_changed",
    "transcript_updated",
    "tool_planned",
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
    "activity_changed",
    "transcript_updated",
    "tool_committed",
    "document_bound",
    "tab_opened",
    "paused",
    "failed",
    "aborted",
    "uncertain",
  ]),
  paused: new Set(["activity_changed", "document_rebound", "resumed", "aborted"]),
  uncertain: new Set([
    "activity_changed",
    "document_rebound",
    "resumed",
    "paused",
    "aborted",
    "failed",
  ]),
  completed: new Set(["activity_changed"]),
  failed: new Set(["activity_changed"]),
  aborted: new Set(["activity_changed"]),
};

export class RunTransitionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RunTransitionError";
  }
}

function statusForEvent(currentStatus: RunStatus, type: RunEventType): RunStatus {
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
    case "activity_changed":
    case "transcript_updated":
    case "task_error_recorded":
    case "task_error_cleared":
      return currentStatus;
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

type ToolCallIdList = NonNullable<AgentRun["activeToolCallIds"]>;

function activeToolIds(run: AgentRun): ToolCallIdList {
  if (run.activeToolCallIds !== undefined) return run.activeToolCallIds;
  return run.activeToolCallId === undefined ? [] : [run.activeToolCallId];
}

function eventToolCallId(event: RunEvent): ToolCallIdList[number] | undefined {
  const toolCallId = event.payload.toolCallId;
  return typeof toolCallId === "string" && toolCallId.length > 0
    ? ToolCallIdSchema.parse(toolCallId)
    : undefined;
}

/**
 * tool_planned/tool_dispatched 在状态机内登记、tool_committed 在状态机内注销，
 * 调用方无需（也无法漏掉）维护 activeToolCallIds。
 */
function transitionActiveToolIds(run: AgentRun, event: RunEvent): ToolCallIdList {
  const ids = activeToolIds(run);
  const toolCallId = eventToolCallId(event);
  if (toolCallId === undefined) return ids;
  if (event.type === "tool_planned" || event.type === "tool_dispatched") {
    return ids.includes(toolCallId) ? ids : [...ids, toolCallId];
  }
  if (event.type === "tool_committed") return ids.filter((id) => id !== toolCallId);
  return ids;
}

function hasActiveToolAfterCommit(activeIds: readonly string[], event: RunEvent): boolean {
  if (event.type !== "tool_committed") return false;
  return activeIds.length > 0;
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
  const taskErrorEvent =
    event.type === "task_error_recorded" || event.type === "task_error_cleared";
  if (!taskErrorEvent && !allowedEvents[run.status].has(event.type)) {
    throw new RunTransitionError(`Cannot apply ${event.type} while run is ${run.status}`);
  }

  const recoveringWaitingDocument =
    event.type === "tool_committed" &&
    run.status === "waiting_document" &&
    !run.target?.documentId &&
    Object.hasOwn(event.payload, "target");
  const target =
    event.type === "document_bound"
      ? PageTargetSchema.parse(event.payload.target)
      : event.type === "document_rebound" || recoveringWaitingDocument
        ? event.payload.target === undefined || event.payload.target === null
          ? undefined
          : PageTargetSchema.parse(event.payload.target)
        : run.target;
  const contextScope =
    event.type === "document_bound"
      ? undefined
      : event.type === "document_rebound" || recoveringWaitingDocument
        ? target === undefined
          ? ("unbound" as const)
          : undefined
        : run.contextScope;

  const activity =
    event.type === "activity_changed"
      ? (() => {
          const change = ConversationActivityChangeSchema.parse(event.payload);
          return setConversationActivity(
            run.activity,
            change.phase,
            change.detail,
            event.createdAt,
          );
        })()
      : run.activity;
  const terminal = ["completed", "failed", "aborted"].includes(event.type);
  const taskError =
    event.type === "task_error_recorded"
      ? AgentTaskErrorSchema.parse(event.payload.taskError)
      : event.type === "task_error_cleared"
        ? undefined
        : run.taskError;
  const {
    activity: _previousActivity,
    taskError: _previousTaskError,
    activeToolCallId: _activeToolCallId,
    activeToolCallIds: _activeToolCallIds,
    target: _previousTarget,
    contextScope: _previousContextScope,
    ...withoutTransientState
  } = run;

  const nextActiveToolIds = terminal ? [] : transitionActiveToolIds(run, event);

  return AgentRunSchema.parse({
    ...withoutTransientState,
    ...(activity !== undefined && !terminal ? { activity } : {}),
    ...(taskError === undefined ? {} : { taskError }),
    ...(nextActiveToolIds.length === 0
      ? {}
      : {
          activeToolCallId: nextActiveToolIds.at(-1),
          activeToolCallIds: nextActiveToolIds,
        }),
    ...(contextScope === undefined ? {} : { contextScope }),
    ...(target ? { target } : {}),
    status:
      event.type === "document_rebound" || event.type === "compaction_requested"
        ? run.status
        : !terminal && hasActiveToolAfterCommit(nextActiveToolIds, event)
          ? run.status === "waiting_document"
            ? "waiting_tool"
            : run.status
          : statusForEvent(run.status, event.type),
    revision: run.revision + 1,
    eventSequence: event.sequence,
    updatedAt: event.createdAt,
  });
}
