import { conversationActivityLabels, type deriveConversationActivity } from "@duoflow/agent-core";
import type { AgentRun, AgentTaskError, CanonicalMessage, RuntimeTask } from "@duoflow/contracts";
import { Eye, Play, RotateCcw, Square, Trash2, X } from "lucide-react";
import { runtimeTaskStatusLabel } from "../runtime/RuntimeTasksView";
import type { ConversationListItem } from "./ConversationMenu";
import { ACTIVE_CONVERSATION_STATUSES } from "./conversation-list-helpers";

export interface TaskConversationItem {
  conversation: ConversationListItem;
  recoveryPending: boolean;
  taskError?: AgentTaskError | undefined;
  activity?: ReturnType<typeof deriveConversationActivity> | undefined;
}

/**
 * Legacy `!sidepanel` workbench Tasks tab pane, isolated from `ConversationMenu` so the
 * sidepanel history drawer stays focused while existing workbench tests remain intact.
 */
export function WorkbenchTasksPane({
  hidden,
  activeRunId,
  taskConversations,
  visibleRuntimeTasks,
  onSelect,
  onClose,
  onStop,
  onRunQueued,
  onRetryTask,
  onRetrySave,
  onDismissTaskError,
  onResolveRecovery,
  onDisableRuntimeTask,
}: {
  hidden: boolean;
  activeRunId?: string | undefined;
  taskConversations: readonly TaskConversationItem[];
  visibleRuntimeTasks: readonly RuntimeTask[];
  onSelect?: ((runId: AgentRun["id"]) => void) | undefined;
  onClose(): void;
  onStop?: ((runId: AgentRun["id"]) => void) | undefined;
  onRunQueued?: ((runId: AgentRun["id"]) => void) | undefined;
  onRetryTask?: ((runId: AgentRun["id"], messageId: CanonicalMessage["id"]) => void) | undefined;
  onRetrySave?: ((runId: AgentRun["id"]) => void) | undefined;
  onDismissTaskError?: ((runId: AgentRun["id"]) => void) | undefined;
  onResolveRecovery?: ((runId: AgentRun["id"], decision: "resume" | "discard") => void) | undefined;
  onDisableRuntimeTask?: ((taskId: RuntimeTask["id"]) => void) | undefined;
}) {
  return (
    <div
      id="wa-task-library-panel"
      className="wa-task-pane"
      role="tabpanel"
      aria-label="任务"
      hidden={hidden}
    >
      <div className="wa-task-list" aria-live="polite">
        {taskConversations.length === 0 && visibleRuntimeTasks.length === 0 ? (
          <p className="wa-task-empty">当前没有运行、排队或待恢复任务</p>
        ) : (
          <>
            {taskConversations.map(({ conversation, activity, recoveryPending, taskError }) => (
              <article
                key={conversation.runId}
                className={`wa-task-item${conversation.runId === activeRunId ? " is-current" : ""}${taskError ? " is-error" : ""}`}
                aria-label={conversation.title}
              >
                <div className="wa-task-copy">
                  <strong>{conversation.title}</strong>
                  <span>
                    {recoveryPending
                      ? "等待恢复"
                      : taskError
                        ? "运行失败"
                        : activity
                          ? conversationActivityLabels[activity.phase]
                          : "等待运行"}
                  </span>
                  {recoveryPending ? (
                    <>
                      <button
                        type="button"
                        className="wa-task-action"
                        aria-label={`继续任务：${conversation.title}`}
                        data-tip="继续任务"
                        onClick={() => onResolveRecovery?.(conversation.runId, "resume")}
                      >
                        <RotateCcw aria-hidden="true" size={13} />
                      </button>
                      <button
                        type="button"
                        className="wa-task-action"
                        aria-label={`放弃任务：${conversation.title}`}
                        data-tip="放弃任务"
                        onClick={() => onResolveRecovery?.(conversation.runId, "discard")}
                      >
                        <Trash2 aria-hidden="true" size={13} />
                      </button>
                    </>
                  ) : taskError ? (
                    <small>{taskError.message}</small>
                  ) : activity?.detail ? (
                    <small>{activity.detail}</small>
                  ) : null}
                </div>
                <div className="wa-task-actions">
                  <button
                    type="button"
                    className="wa-task-action"
                    aria-label={`打开会话：${conversation.title}`}
                    data-tip="打开会话"
                    onClick={() => {
                      onSelect?.(conversation.runId);
                      onClose();
                    }}
                  >
                    <Eye aria-hidden="true" size={13} />
                  </button>
                  {taskError ? (
                    <>
                      {taskError.retry.kind === "rerun" && onRetryTask ? (
                        <button
                          type="button"
                          className="wa-task-action"
                          aria-label={`重试任务：${conversation.title}`}
                          data-tip="重试任务"
                          onClick={() => {
                            if (taskError.retry.kind !== "rerun") return;
                            onRetryTask(conversation.runId, taskError.retry.messageId);
                          }}
                        >
                          <RotateCcw aria-hidden="true" size={13} />
                        </button>
                      ) : taskError.retry.kind === "save" && onRetrySave ? (
                        <button
                          type="button"
                          className="wa-task-action"
                          aria-label={`重试保存：${conversation.title}`}
                          data-tip="重试保存"
                          onClick={() => onRetrySave(conversation.runId)}
                        >
                          <RotateCcw aria-hidden="true" size={13} />
                        </button>
                      ) : null}
                      {onDismissTaskError ? (
                        <button
                          type="button"
                          className="wa-task-action"
                          aria-label={`清除错误：${conversation.title}`}
                          data-tip="清除错误"
                          onClick={() => onDismissTaskError(conversation.runId)}
                        >
                          <X aria-hidden="true" size={13} />
                        </button>
                      ) : null}
                    </>
                  ) : ACTIVE_CONVERSATION_STATUSES.includes(conversation.status) && onStop ? (
                    <button
                      type="button"
                      className="wa-task-action"
                      aria-label={`停止任务：${conversation.title}`}
                      data-tip="停止任务"
                      onClick={() => onStop(conversation.runId)}
                    >
                      <Square aria-hidden="true" size={12} fill="currentColor" />
                    </button>
                  ) : (conversation.queueCount ?? 0) > 0 && onRunQueued ? (
                    <button
                      type="button"
                      className="wa-task-action"
                      aria-label={`运行队首消息：${conversation.title}`}
                      data-tip="运行队首消息"
                      onClick={() => onRunQueued(conversation.runId)}
                    >
                      <Play aria-hidden="true" size={13} />
                    </button>
                  ) : null}
                </div>
              </article>
            ))}
            {visibleRuntimeTasks.map((task) => {
              const title =
                task.action.type === "agent" ? task.action.instruction : task.action.event;
              return (
                <article
                  key={`runtime:${task.id}`}
                  className="wa-task-item wa-task-runtime"
                  aria-label={title}
                >
                  <div className="wa-task-copy">
                    <strong>{title}</strong>
                    <span>{runtimeTaskStatusLabel[task.lastStatus]}</span>
                    <small>
                      {task.nextRunAt === null
                        ? "已结束"
                        : `下次 ${new Date(task.nextRunAt).toLocaleString()}`}
                    </small>
                  </div>
                  <div className="wa-task-actions">
                    <button
                      type="button"
                      className="wa-task-action"
                      aria-label={`停用定时任务：${title}`}
                      data-tip="停用定时任务"
                      onClick={() => onDisableRuntimeTask?.(task.id)}
                    >
                      <X aria-hidden="true" size={13} />
                    </button>
                  </div>
                </article>
              );
            })}
          </>
        )}
      </div>
    </div>
  );
}
