import type {
  AgentRun,
  RunEvent,
  RuntimeEventEnvelope,
  RuntimeLifecycleEventType,
} from "@web-assist/contracts";

interface RunSnapshotSource {
  subscribeSnapshots(listener: (run: AgentRun, event: RunEvent) => void): () => void;
}

interface RuntimeEventSink {
  emit(
    type: RuntimeLifecycleEventType,
    payload: Record<string, unknown>,
    options: {
      source: string;
      scope: { conversationId: string; runId: string; tabId?: number };
      correlationId: string;
    },
  ): Promise<RuntimeEventEnvelope | undefined>;
}

const eventTypeMap: Partial<Record<RunEvent["type"], RuntimeLifecycleEventType>> = {
  started: "agent.run.started",
  completed: "agent.run.completed",
  failed: "agent.run.failed",
  aborted: "agent.run.cancelled",
  tool_dispatched: "tool.started",
  tool_committed: "tool.completed",
  document_waiting: "navigation.resume.requested",
  document_bound: "navigation.resume.completed",
  document_rebound: "navigation.resume.completed",
  compaction_requested: "conversation.compact.requested",
};

export function connectRunLifecycle(source: RunSnapshotSource, sink: RuntimeEventSink): () => void {
  return source.subscribeSnapshots((run, event) => {
    const type = eventTypeMap[event.type];
    if (type === undefined) return;
    void sink
      .emit(
        type,
        { ...event.payload, runId: run.id, conversationId: run.conversationId },
        {
          source: "supervisor",
          scope: {
            conversationId: run.conversationId,
            runId: run.id,
            ...(run.target?.tabId === undefined ? {} : { tabId: run.target.tabId }),
          },
          correlationId: event.id,
        },
      )
      .catch(() => undefined);
  });
}
