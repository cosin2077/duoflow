import type { RuntimeTask } from "@web-assist/contracts";
import { CirclePause, CirclePlay, CircleX } from "lucide-react";
import { useEffect, useState } from "react";

export interface RuntimeTaskSource {
  list(): Promise<RuntimeTask[]>;
  cancel(id: string): Promise<boolean>;
  setEnabled(id: string, enabled: boolean): Promise<RuntimeTask | undefined>;
}

export interface RuntimeTaskSummary {
  count: number;
  enabledCount: number;
  nextRunAt: number | null;
}

export const runtimeTaskStatusLabel: Record<RuntimeTask["lastStatus"], string> = {
  pending: "等待中",
  running: "运行中",
  queued: "已交付到会话队列",
  deferred: "已延期",
  skipped: "已跳过",
  completed: "已完成",
  failed: "失败",
  cancelled: "已取消",
};

export function RuntimeTasksView({
  source,
  onSummaryChange,
}: {
  source: RuntimeTaskSource;
  onSummaryChange?(summary: RuntimeTaskSummary): void;
}) {
  const [tasks, setTasks] = useState<RuntimeTask[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();
  useEffect(() => {
    let active = true;
    setLoaded(false);
    setError(undefined);
    void source
      .list()
      .then((listed) => {
        if (active) {
          setTasks(listed);
          setLoaded(true);
        }
      })
      .catch(() => {
        if (active) {
          setError("无法读取后台任务");
          setLoaded(true);
        }
      });
    return () => {
      active = false;
    };
  }, [source]);
  useEffect(() => {
    if (!loaded) return;
    const enabled = tasks.filter((task) => task.enabled);
    onSummaryChange?.({
      count: tasks.length,
      enabledCount: enabled.length,
      nextRunAt:
        enabled
          .map((task) => task.nextRunAt)
          .filter((value): value is number => value !== null)
          .sort((left, right) => left - right)[0] ?? null,
    });
  }, [loaded, onSummaryChange, tasks]);
  const cancel = (id: string) => {
    void source
      .cancel(id)
      .then((removed) => {
        if (!removed) return;
        setTasks((current) => current.filter((task) => task.id !== id));
        setNotice("任务已取消");
      })
      .catch(() => setError("取消任务失败"));
  };
  const setEnabled = (id: string, enabled: boolean) => {
    void source
      .setEnabled(id, enabled)
      .then((updated) => {
        if (updated === undefined) return;
        setTasks((current) => current.map((task) => (task.id === id ? updated : task)));
        setNotice(enabled ? "任务已启用" : "任务已停用");
      })
      .catch(() => setError(enabled ? "启用任务失败" : "停用任务失败"));
  };
  return (
    <div className="wa-runtime-tasks">
      <ul className="wa-runtime-task-list">
        {tasks.map((task) => (
          <li key={task.id}>
            <div>
              <strong>
                {task.action.type === "agent" ? task.action.instruction : task.action.event}
              </strong>
              <small>
                {task.pluginId} · {runtimeTaskStatusLabel[task.lastStatus]} ·{" "}
                {task.nextRunAt === null ? "已结束" : new Date(task.nextRunAt).toLocaleString()}
              </small>
              {task.lastError ? <small className="wa-agent-error">{task.lastError}</small> : null}
            </div>
            {task.lastStatus === "queued" || task.lastStatus === "running" ? null : (
              <div className="wa-runtime-task-actions">
                <button
                  type="button"
                  className="wa-icon-button"
                  title={task.enabled ? "停用任务" : "启用任务"}
                  aria-label={task.enabled ? "停用任务" : "启用任务"}
                  onClick={() => setEnabled(task.id, !task.enabled)}
                >
                  {task.enabled ? (
                    <CirclePause aria-hidden="true" />
                  ) : (
                    <CirclePlay aria-hidden="true" />
                  )}
                </button>
                <button
                  type="button"
                  className="wa-icon-button"
                  title="取消任务"
                  aria-label="取消任务"
                  onClick={() => cancel(task.id)}
                >
                  <CircleX aria-hidden="true" />
                </button>
              </div>
            )}
          </li>
        ))}
      </ul>
      {notice ? <p role="status">{notice}</p> : null}
      {error ? <p role="alert">{error}</p> : null}
    </div>
  );
}
