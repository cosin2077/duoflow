import type { AgentRun, RuntimeTask } from "@web-assist/contracts";
import { useEffect, useState } from "react";
import type { RuntimeTaskSource } from "../runtime/RuntimeTasksView";
import { chromeRuntimeTaskSource } from "../runtime/source";

export function PersistentTaskList({
  runs,
  embedded = false,
  tasks: suppliedTasks,
  onTasksChange,
  onOpenConversation,
  source = chromeRuntimeTaskSource,
}: {
  runs: AgentRun[];
  embedded?: boolean;
  tasks?: RuntimeTask[];
  onTasksChange?: (tasks: RuntimeTask[]) => void;
  onOpenConversation?: (run: AgentRun) => void | Promise<void>;
  source?: RuntimeTaskSource;
}) {
  const [storedTasks, setStoredTasks] = useState<RuntimeTask[]>([]);
  const tasks = suppliedTasks ?? storedTasks;
  const setTasks = onTasksChange ?? setStoredTasks;
  const [selectedId, setSelectedId] = useState<string>();
  const [error, setError] = useState<string>();
  useEffect(() => {
    if (suppliedTasks !== undefined) return;
    let active = true;
    const refresh = () => {
      void source
        .list()
        .then((items) => {
          if (active) {
            setTasks(items);
            setError(undefined);
          }
        })
        .catch(() => {
          if (active) setError("无法读取持久任务");
        });
    };
    refresh();
    const timer = setInterval(refresh, 15000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [source, suppliedTasks, setTasks]);
  const selected = tasks.find((task) => task.id === selectedId);
  const command = async (operation: () => Promise<unknown>) => {
    try {
      await operation();
      setTasks(await source.list());
      setError(undefined);
    } catch {
      setError("持久任务操作失败");
    }
  };
  return (
    <section className={`wa-r11-persistent ${embedded ? "is-embedded" : ""}`} aria-label="持久任务">
      {error ? <p role="alert">{error}</p> : null}
      {tasks.length ? (
        <>
          {!embedded ? <h2 className="wa-r11-group">持久任务</h2> : null}
          <ol className="wa-run-list">
            {tasks.map((task) => (
              <li key={task.id}>
                <button
                  type="button"
                  className={selectedId === task.id ? "is-selected" : ""}
                  onClick={() => setSelectedId(task.id)}
                >
                  <span className="wa-run-copy">
                    <strong>
                      {task.action.type === "agent" ? task.action.instruction : task.action.event}
                    </strong>
                    <small>
                      {task.enabled ? "定时" : "已停用"}
                      {task.nextRunAt
                        ? ` · 下次 ${new Date(task.nextRunAt).toLocaleString("zh-CN")}`
                        : ""}
                    </small>
                  </span>
                  <span className="wa-r11-status">持久</span>
                </button>
              </li>
            ))}
          </ol>
        </>
      ) : null}
      {selected ? (
        <div className="wa-r11-persistent-detail">
          <h3>
            {selected.action.type === "agent" ? selected.action.instruction : selected.action.event}
          </h3>
          <p>模式 · 持久任务 · {selected.schedule.type}</p>
          <div className="wa-run-actions">
            {onOpenConversation &&
            runs.find((run) => run.conversationId === selected.conversationId) ? (
              <button
                type="button"
                onClick={() => {
                  const run = runs.find((item) => item.conversationId === selected.conversationId);
                  if (run) void command(() => Promise.resolve(onOpenConversation(run)));
                }}
              >
                打开会话
              </button>
            ) : null}
            <button
              type="button"
              onClick={() => void command(() => source.setEnabled(selected.id, !selected.enabled))}
            >
              {selected.enabled ? "暂停任务" : "启用任务"}
            </button>
            <button
              type="button"
              onClick={() =>
                void command(async () => {
                  if (!(await source.cancel(selected.id))) throw new Error("取消失败");
                  setSelectedId(undefined);
                })
              }
            >
              停止任务
            </button>
          </div>
        </div>
      ) : null}
    </section>
  );
}
