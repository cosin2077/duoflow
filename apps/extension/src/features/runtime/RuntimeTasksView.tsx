import type { RuntimeTask } from "@web-assist/contracts";
import { CalendarClock, CircleX, RefreshCw } from "lucide-react";
import { useEffect, useState } from "react";

export interface RuntimeTaskSource {
  list(): Promise<RuntimeTask[]>;
  cancel(id: string): Promise<boolean>;
}

const statusLabel: Record<RuntimeTask["lastStatus"], string> = {
  pending: "等待中",
  running: "运行中",
  queued: "已交付到会话队列",
  deferred: "已延期",
  skipped: "已跳过",
  completed: "已完成",
  failed: "失败",
  cancelled: "已取消",
};

export function RuntimeTasksView({ source }: { source: RuntimeTaskSource }) {
  const [tasks, setTasks] = useState<RuntimeTask[]>([]);
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const load = () => {
    setError(undefined);
    void source
      .list()
      .then(setTasks)
      .catch(() => setError("无法读取后台任务"));
  };
  useEffect(load, [source]);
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
  return (
    <section className="wa-service-block wa-runtime-tasks" aria-labelledby="runtime-tasks-title">
      <header>
        <CalendarClock aria-hidden="true" />
        <div>
          <h2 id="runtime-tasks-title">浏览器后台任务</h2>
          <p>任务由 Service Worker 与 Chrome Alarms 持久调度，页面刷新后仍会恢复。</p>
        </div>
        <button
          type="button"
          className="wa-icon-button"
          title="刷新任务"
          aria-label="刷新任务"
          onClick={load}
        >
          <RefreshCw aria-hidden="true" />
        </button>
      </header>
      {tasks.length === 0 ? <p className="wa-empty-state">当前没有持久任务</p> : null}
      <ul className="wa-runtime-task-list">
        {tasks.map((task) => (
          <li key={task.id}>
            <div>
              <strong>
                {task.action.type === "agent" ? task.action.instruction : task.action.event}
              </strong>
              <small>
                {task.pluginId} · {statusLabel[task.lastStatus]} ·{" "}
                {task.nextRunAt === null ? "已结束" : new Date(task.nextRunAt).toLocaleString()}
              </small>
              {task.lastError ? <small className="wa-agent-error">{task.lastError}</small> : null}
            </div>
            {task.lastStatus === "queued" ? null : (
              <button
                type="button"
                className="wa-icon-button"
                title="取消任务"
                aria-label="取消任务"
                onClick={() => cancel(task.id)}
              >
                <CircleX aria-hidden="true" />
              </button>
            )}
          </li>
        ))}
      </ul>
      {notice ? <p role="status">{notice}</p> : null}
      {error ? <p role="alert">{error}</p> : null}
    </section>
  );
}
