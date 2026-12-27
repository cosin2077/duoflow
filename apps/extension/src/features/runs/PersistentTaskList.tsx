import type { AgentRun, RuntimeTask } from "@duoflow/contracts";
import { useEffect, useState } from "react";
import { useI18n } from "../../platform/i18n/I18nContext";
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
  const { locale, t } = useI18n();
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
          if (active) setError(t("runs.persistent.loadError"));
        });
    };
    refresh();
    const timer = setInterval(refresh, 15000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [source, suppliedTasks, setTasks, t]);
  const selected = tasks.find((task) => task.id === selectedId);
  const command = async (operation: () => Promise<unknown>) => {
    try {
      await operation();
      setTasks(await source.list());
      setError(undefined);
    } catch {
      setError(t("runs.persistent.actionError"));
    }
  };
  return (
    <section
      className={`wa-r11-persistent ${embedded ? "is-embedded" : ""}`}
      aria-label={t("runs.persistent.title")}
    >
      {error ? <p role="alert">{error}</p> : null}
      {tasks.length ? (
        <>
          {!embedded ? <h2 className="wa-r11-group">{t("runs.persistent.title")}</h2> : null}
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
                      {task.monitor?.title ??
                        (task.action.type === "agent"
                          ? task.action.instruction
                          : task.action.event)}
                    </strong>
                    <small>
                      {task.enabled
                        ? t("runs.persistent.scheduled")
                        : t("runs.persistent.disabled")}
                      {task.nextRunAt
                        ? t("runs.persistent.nextRun", {
                            time: new Date(task.nextRunAt).toLocaleString(locale),
                          })
                        : ""}
                    </small>
                  </span>
                  <span className="wa-r11-status">
                    {task.monitor ? t("runs.persistent.monitorBadge") : t("runs.persistent.badge")}
                  </span>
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
          <p>{t("runs.persistent.mode", { type: selected.schedule.type })}</p>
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
                {t("runs.persistent.openChat")}
              </button>
            ) : null}
            {selected.monitor ? (
              <div className="wa-run-actions">
                {(["matched", "expired", "cancelled"].includes(selected.monitor.state)
                  ? (["remove"] as const)
                  : ([selected.enabled ? "pause" : "resume", "cancel"] as const)
                ).map((action) => (
                  <button
                    type="button"
                    key={action}
                    disabled={!source.manageMonitor}
                    onClick={() =>
                      void command(async () => {
                        if (selected.monitor)
                          await source.manageMonitor?.(
                            selected.id,
                            action,
                            selected.monitor.revision,
                          );
                      })
                    }
                  >
                    {t(
                      (
                        {
                          remove: "runs.persistent.monitorAction.remove",
                          pause: "runs.persistent.monitorAction.pause",
                          resume: "runs.persistent.monitorAction.resume",
                          cancel: "runs.persistent.monitorAction.cancel",
                        } as const
                      )[action],
                    )}
                  </button>
                ))}
              </div>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() =>
                    void command(() => source.setEnabled(selected.id, !selected.enabled))
                  }
                >
                  {selected.enabled ? t("runs.persistent.pause") : t("runs.persistent.enable")}
                </button>
                <button
                  type="button"
                  onClick={() =>
                    void command(async () => {
                      if (!(await source.cancel(selected.id)))
                        throw new Error(t("runs.persistent.actionError"));
                      setSelectedId(undefined);
                    })
                  }
                >
                  {t("runs.persistent.stop")}
                </button>
              </>
            )}
          </div>
        </div>
      ) : null}
    </section>
  );
}
