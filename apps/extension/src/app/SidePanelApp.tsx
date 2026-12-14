import { PRODUCT_NAME } from "@duoflow/brand";
import type {
  AgentRun,
  AgentSessionSnapshot,
  CanonicalMessage,
  RuntimeTask,
  ToolCall,
} from "@duoflow/contracts";
import { ExternalLink, MoreHorizontal, PanelLeft, Plus } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { type AgentSource, createChromeAgentSource } from "../features/agent/source";
import { ApprovalPrompt } from "../features/chat/ApprovalPrompt";
import { displayConversationTitle } from "../features/chat/display-title";
import { useConversationApprovalView } from "../features/chat/use-conversation-approval-view";
import {
  dismissToast,
  SidePanelToastContext,
  SidePanelToastDismissContext,
  type Toast,
  ToastViewport,
  upsertToast,
} from "../features/notifications/page-toasts";
import { subscribeSidePanelNotifications } from "../features/notifications/sidepanel-notifications";
import { PageSourceView } from "../features/page-source/PageSourceView";
import { PersistentTaskList } from "../features/runs/PersistentTaskList";
import { RunList, runStatusLabel } from "../features/runs/RunList";
import {
  type BrowserRunSource,
  chromeBrowserRunSource,
  mergeRunSnapshot,
} from "../features/runs/source";
import type { RuntimeTaskSource } from "../features/runtime/RuntimeTasksView";
import { chromeRuntimeTaskSource } from "../features/runtime/source";
import { chromeSettingsSource, type SettingsSource } from "../features/settings/source";
import { chromeExtensionSource, type ExtensionSource } from "../features/shell/source";
import {
  SidePanelChat,
  type SidePanelChatProps,
  type SidePanelChatRequest,
} from "../features/sidepanel/SidePanelChat";
import { SidePanelClipsView } from "../features/sidepanel/SidePanelClipsView";
import { WideTabReadOnlyView } from "../features/sidepanel/WideTabReadOnlyView";
import type { ApprovalScope } from "../features/tools/approval-scope";
import { ChromeI18nProvider } from "../platform/i18n/I18nContext";
import {
  chromeSidePanelBrowserActions,
  type SidePanelBrowserActions,
} from "../platform/side-panel-actions";
import {
  chromeSidePanelIntentSource,
  type SidePanelIntent,
  type SidePanelIntentSource,
} from "../platform/side-panel-intent";
import { SETTINGS_STORAGE_KEY } from "../platform/storage/settings";
import { Select } from "../platform/ui/Select";
import { ExtensionShell, type ExtensionView } from "./ExtensionShell";
import { OptionsApp } from "./OptionsApp";

function runHost(run: AgentRun): string {
  try {
    return run.target?.url ? new URL(run.target.url).hostname : "";
  } catch {
    return "";
  }
}

const RUNNING_STATUSES = ["running", "waiting_model", "waiting_tool", "waiting_document"];

/** Keep explicit titles and task goals, then summarize the user's first instruction. */
export function snapshotTaskTitle(
  snapshot: Pick<AgentSessionSnapshot, "conversation" | "messages">,
): string | undefined {
  const { conversation } = snapshot;
  if (
    (conversation.titleSource === "manual" || conversation.titleSource === "auto") &&
    conversation.title.trim()
  ) {
    return conversation.title;
  }
  const goal = conversation.agentStatus?.goal.trim();
  if (goal) return goal;
  const first = snapshot.messages.find(
    (message) => message.role === "user" && message.content.trim(),
  );
  const text = first?.content.replace(/\s+/g, " ").trim();
  if (!text)
    return conversation.titleSource && conversation.titleSource !== "default"
      ? conversation.title
      : undefined;
  const characters = Array.from(text);
  return characters.length > 20 ? `${characters.slice(0, 20).join("")}…` : text;
}

/** One row per conversation (latest run) and no empty never-started drafts. */
export function visibleTaskRuns(
  runs: AgentRun[],
  titles: ReadonlyMap<string, string>,
  selectedId?: string,
): AgentRun[] {
  const latest = new Map<string, AgentRun>();
  for (const run of runs) {
    const current = latest.get(run.conversationId);
    if (!current || run.updatedAt >= current.updatedAt) latest.set(run.conversationId, run);
  }
  return [...latest.values()]
    .filter((run) => run.status !== "created" || titles.has(run.id) || run.id === selectedId)
    .sort((a, b) => {
      if (a.status === "uncertain" && b.status !== "uncertain") return -1;
      if (b.status === "uncertain" && a.status !== "uncertain") return 1;
      return b.updatedAt - a.updatedAt;
    });
}

function runElapsedLabel(run: AgentRun, messages: readonly CanonicalMessage[]): string {
  const ended = ["completed", "failed", "aborted"].includes(run.status);
  const recorded = ended
    ? messages.findLast(
        (message) => message.role === "assistant" && message.runDurationMs !== undefined,
      )?.runDurationMs
    : undefined;
  const startedAt =
    messages.findLast((message) => message.role === "user")?.createdAt ?? run.createdAt;
  const ms = Math.max(0, recorded ?? (ended ? run.updatedAt : Date.now()) - startedAt);
  const elapsed = Math.floor(ms / 1000);
  if (elapsed < 1) return "不到 1 秒";
  if (elapsed < 60) return `${elapsed} 秒`;
  return `${Math.floor(elapsed / 60)} 分 ${elapsed % 60} 秒`;
}

function statusFilterLabel(filter: string): string {
  if (filter === "uncertain") return "需确认";
  if (filter === "running") return "运行中";
  if (filter === "persistent") return "持久";
  if (filter === "paused") return "已暂停";
  if (filter === "done") return "已结束";
  return "全部";
}

export function RunsView({
  initialRuns = [],
  runSource,
  agentSource,
  requestedRunId,
  runtimeTaskSource = chromeRuntimeTaskSource,
  onNewTask,
  onFocusTarget,
  onOpenConversation,
  onStop,
}: {
  initialRuns?: AgentRun[];
  runSource?: BrowserRunSource;
  agentSource?: Pick<AgentSource, "get"> &
    Partial<
      Pick<AgentSource, "getPendingApproval" | "resolveApproval" | "reportApprovalView" | "stop">
    >;
  requestedRunId?: AgentRun["id"];
  runtimeTaskSource?: RuntimeTaskSource;
  onNewTask?: () => void | Promise<void>;
  onFocusTarget?: (run: AgentRun) => void | Promise<void>;
  onOpenConversation?: (run: AgentRun) => void | Promise<void>;
  onStop?: (run: AgentRun) => void | Promise<void>;
}) {
  const [runtimeTasks, setRuntimeTasks] = useState<RuntimeTask[]>([]);
  const [runtimeError, setRuntimeError] = useState<string>();
  useEffect(() => {
    let active = true;
    const refresh = () => {
      void runtimeTaskSource
        .list()
        .then((tasks) => {
          if (active) {
            setRuntimeTasks(tasks);
            setRuntimeError(undefined);
          }
        })
        .catch(() => {
          if (active) setRuntimeError("无法读取持久任务");
        });
    };
    refresh();
    const timer = setInterval(refresh, 15000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [runtimeTaskSource]);
  const [runs, setRuns] = useState(initialRuns);
  const [selectedId, setSelectedId] = useState(initialRuns[0]?.id);
  const [messages, setMessages] = useState<CanonicalMessage[]>([]);
  const [pendingApproval, setPendingApproval] = useState<ToolCall>();
  const [approvalError, setApprovalError] = useState<string>();
  const [actionError, setActionError] = useState<string>();
  const [titles, setTitles] = useState<ReadonlyMap<string, string>>(new Map());
  const [siteFilter, setSiteFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState<
    "uncertain" | "running" | "persistent" | "paused" | "done" | ""
  >("");
  const [detailOpen, setDetailOpen] = useState(false);
  const [summaryExpanded, setSummaryExpanded] = useState(false);
  const [summaryLong, setSummaryLong] = useState(false);
  const summaryText = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (requestedRunId) {
      setSelectedId(requestedRunId);
      setDetailOpen(true);
    }
  }, [requestedRunId]);

  useEffect(() => {
    if (selectedId !== undefined) setSummaryExpanded(false);
  }, [selectedId]);

  useEffect(() => {
    const source = runSource ?? (initialRuns.length === 0 ? chromeBrowserRunSource : undefined);
    if (!source) return;
    let active = true;
    const pendingSnapshots = new Map<AgentRun["id"], AgentRun>();
    let flushTimer: ReturnType<typeof setTimeout> | undefined;
    const flushPending = () => {
      flushTimer = undefined;
      if (!active || pendingSnapshots.size === 0) return;
      const batch = [...pendingSnapshots.values()];
      pendingSnapshots.clear();
      setRuns((current) => batch.reduce(mergeRunSnapshot, current));
      setSelectedId((current) => current ?? batch[0]?.id);
    };
    const applySnapshot = (snapshot: AgentRun) => {
      if (!active) return;
      if (flushTimer === undefined) {
        setRuns((current) => mergeRunSnapshot(current, snapshot));
        setSelectedId((current) => current ?? snapshot.id);
        flushTimer = setTimeout(flushPending, 250);
        return;
      }
      const existing = pendingSnapshots.get(snapshot.id);
      if (!existing || snapshot.revision >= existing.revision) {
        pendingSnapshots.set(snapshot.id, snapshot);
      }
    };
    const unsubscribe = source.subscribe(applySnapshot);
    void source
      .list()
      .then((loaded) => {
        if (!active) return;
        setRuns((current) => loaded.reduce(mergeRunSnapshot, current));
        setSelectedId((current) => current ?? loaded[0]?.id);
      })
      .catch(() => undefined);
    return () => {
      active = false;
      if (flushTimer !== undefined) clearTimeout(flushTimer);
      unsubscribe();
    };
  }, [initialRuns.length, runSource]);

  const allVisibleRuns = useMemo(
    () => visibleTaskRuns(runs, titles, selectedId),
    [runs, titles, selectedId],
  );

  // Round 2: one list across all sites, with a site filter (trusted extension page only).
  const sites = useMemo(
    () => [...new Set(allVisibleRuns.map((run) => runHost(run)).filter(Boolean))].sort(),
    [allVisibleRuns],
  );

  const runsMatchingSite = useMemo(
    () =>
      siteFilter ? allVisibleRuns.filter((run) => runHost(run) === siteFilter) : allVisibleRuns,
    [allVisibleRuns, siteFilter],
  );

  const counts = useMemo(
    () => ({
      uncertain: runsMatchingSite.filter((run) => run.status === "uncertain").length,
      running: runsMatchingSite.filter((run) => RUNNING_STATUSES.includes(run.status)).length,
      paused: runsMatchingSite.filter((run) => run.status === "paused").length,
      done: runsMatchingSite.filter((run) =>
        ["completed", "failed", "aborted"].includes(run.status),
      ).length,
      total: runsMatchingSite.length,
    }),
    [runsMatchingSite],
  );

  const visibleRuns = useMemo(() => {
    if (statusFilter === "persistent") return [];
    if (!statusFilter) return runsMatchingSite;
    if (statusFilter === "uncertain") {
      return runsMatchingSite.filter((run) => run.status === "uncertain");
    }
    if (statusFilter === "running") {
      return runsMatchingSite.filter((run) => RUNNING_STATUSES.includes(run.status));
    }
    if (statusFilter === "paused") {
      return runsMatchingSite.filter((run) => run.status === "paused");
    }
    if (statusFilter === "done") {
      return runsMatchingSite.filter((run) =>
        ["completed", "failed", "aborted"].includes(run.status),
      );
    }
    return runsMatchingSite;
  }, [runsMatchingSite, statusFilter]);

  const selected = visibleRuns.find((run) => run.id === selectedId) ?? visibleRuns[0];
  const selectedRunId = useRef(selected?.id);
  selectedRunId.current = selected?.id;

  const lastAssistantMessage = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i--) {
      const msg = messages[i];
      if (msg && msg.role === "assistant" && msg.content?.trim()) {
        return msg;
      }
    }
    return undefined;
  }, [messages]);

  useEffect(() => {
    const node = summaryText.current;
    if (!node || !lastAssistantMessage) return;
    const measure = () => {
      const lineHeight = Number.parseFloat(getComputedStyle(node).lineHeight) || 18;
      setSummaryLong(node.scrollHeight > lineHeight * 6 + 1);
    };
    measure();
    const observer =
      typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(measure);
    observer?.observe(node);
    return () => observer?.disconnect();
  }, [lastAssistantMessage]);

  useEffect(() => {
    if (selected?.target?.tabId === undefined) return;
    const report = () => {
      const conversationIds = document.hidden ? [] : [selected.conversationId];
      void chromeExtensionSource
        .reportVisibleConversations?.(conversationIds, selected.target?.tabId)
        ?.catch(() => undefined);
    };
    document.addEventListener("visibilitychange", report);
    report();
    const heartbeat = window.setInterval(report, 20_000);
    return () => {
      window.clearInterval(heartbeat);
      document.removeEventListener("visibilitychange", report);
      void chromeExtensionSource
        .reportVisibleConversations?.([], selected.target?.tabId)
        ?.catch(() => undefined);
    };
  }, [selected?.conversationId, selected?.target?.tabId]);

  const conversationSource = useMemo(
    () =>
      agentSource ??
      (typeof chrome === "undefined"
        ? undefined
        : createChromeAgentSource(selected?.target?.tabId)),
    [agentSource, selected?.target?.tabId],
  );

  const activeSelectedRunId = selected?.id;
  const activeSelectedRevision = selected?.revision;
  const activeSelectedStatus = selected?.status;
  const activeSelectedActivityPhase = selected?.activity?.phase;

  useEffect(() => {
    if (!activeSelectedRunId || !conversationSource) {
      setMessages([]);
      return;
    }
    void activeSelectedRevision;
    let active = true;
    void conversationSource
      .get(activeSelectedRunId)
      .then((snapshot) => {
        if (active) setMessages(snapshot?.messages ?? []);
      })
      .catch(() => {
        if (active) setMessages([]);
      });
    return () => {
      active = false;
    };
  }, [conversationSource, activeSelectedRunId, activeSelectedRevision]);

  useEffect(() => {
    if (!activeSelectedRunId || !conversationSource?.getPendingApproval) {
      setPendingApproval(undefined);
      return;
    }
    void activeSelectedStatus;
    void activeSelectedActivityPhase;
    let active = true;
    void conversationSource
      .getPendingApproval(activeSelectedRunId)
      .then((call) => {
        if (active) setPendingApproval(call);
      })
      .catch(() => {
        if (active) setPendingApproval(undefined);
      });
    return () => {
      active = false;
    };
  }, [conversationSource, activeSelectedRunId, activeSelectedStatus, activeSelectedActivityPhase]);

  const titleKey = runs.map((run) => `${run.id}:${run.status}:${run.target?.url ?? ""}`).join(",");
  const [pageTitles, setPageTitles] = useState<ReadonlyMap<string, { url: string; title: string }>>(
    new Map(),
  );

  useEffect(() => {
    void titleKey;
    if (typeof chrome === "undefined" || !chrome.tabs?.get) return;
    let active = true;
    void Promise.all(
      runs.map(async (run) => {
        if (!run.target?.url) return undefined;
        try {
          const tab = await chrome.tabs.get(run.target.tabId);
          // A tab may have navigated since the task was created; don't use its new title.
          if (tab.url !== run.target.url || !tab.title?.trim()) return undefined;
          return [run.id, { url: run.target.url, title: tab.title.trim() }] as const;
        } catch {
          return undefined;
        }
      }),
    ).then((entries) => {
      if (active) setPageTitles(new Map(entries.filter((entry) => entry !== undefined)));
    });
    return () => {
      active = false;
    };
  }, [runs, titleKey]);

  const displayTitles = useMemo(() => {
    const result = new Map([...titles].map(([id, title]) => [id, displayConversationTitle(title)]));
    // Page titles only fill the task that belongs to the page currently shown.
    // A cross-site row keeps its own title, or "未命名任务" when it has none.
    for (const run of runs) {
      const page = pageTitles.get(run.id);
      if (!result.has(run.id) && page && page.url === run.target?.url)
        result.set(run.id, displayConversationTitle(page.title));
    }
    return result;
  }, [pageTitles, runs, titles]);

  useEffect(() => {
    void titleKey; // Refresh generated titles when the visible run revisions advance.
    const listTitles = (
      conversationSource as Partial<Pick<AgentSource, "listTaskTitles" | "list">> | undefined
    )?.listTaskTitles;
    const list = (conversationSource as Partial<Pick<AgentSource, "list">> | undefined)?.list;
    if (!listTitles && !list) return;
    let active = true;
    const apply = (entries: Array<{ runId: string; title?: string }>) => {
      if (!active) return;
      const next = new Map<string, string>();
      for (const entry of entries) {
        if (entry.title) next.set(entry.runId, entry.title);
      }
      setTitles(next);
    };
    if (listTitles) {
      void listTitles()
        .then(apply)
        .catch(() => undefined);
    } else if (list) {
      void list()
        .then((snapshots) =>
          apply(
            snapshots.flatMap((snapshot) => {
              const title = snapshotTaskTitle(snapshot);
              return title ? [{ runId: snapshot.run.id, title }] : [];
            }),
          ),
        )
        .catch(() => undefined);
    }
    return () => {
      active = false;
    };
  }, [conversationSource, titleKey]);

  const conversationApprovalView = useConversationApprovalView(
    conversationSource,
    (selected?.source ?? "user") === "user" ? selected?.conversationId : undefined,
  );

  const resolveApproval = (decision: "approve" | "reject", scope?: ApprovalScope) => {
    if (!selected || !conversationSource?.resolveApproval) return;
    const runId = selected.id,
      callId = pendingApproval?.id;
    setApprovalError(undefined);
    void conversationSource
      .resolveApproval(
        selected.id,
        decision,
        pendingApproval
          ? {
              callId: pendingApproval.id,
              ...(scope === "conversation" && conversationApprovalView !== undefined
                ? { conversationViewId: conversationApprovalView }
                : {}),
            }
          : undefined,
      )
      .then(() => setPendingApproval((current) => (current?.id === callId ? undefined : current)))
      .catch((error: unknown) =>
        selectedRunId.current === runId
          ? setApprovalError(error instanceof Error ? error.message : "无法处理此操作")
          : undefined,
      );
  };

  const runCommand = (
    command: (() => void | Promise<void>) | undefined,
    fallbackMessage: string,
  ) => {
    if (!command) return;
    setActionError(undefined);
    void Promise.resolve()
      .then(command)
      .catch((error: unknown) =>
        setActionError(error instanceof Error ? error.message : fallbackMessage),
      );
  };

  return (
    <main className="wa-surface wa-side-panel wa-r11-tasks">
      <h1 className="wa-sr-only">浏览器任务</h1>
      <div className="wa-run-summary" role="toolbar" aria-label="按状态筛选">
        {(
          [
            ["", "全部"],
            ["running", "运行中"],
            ["persistent", "持久"],
            ["done", "已结束"],
          ] as const
        ).map(([value, label]) => (
          <button
            key={value}
            type="button"
            className={`wa-run-chip ${statusFilter === value ? "is-active" : ""}`}
            aria-pressed={statusFilter === value}
            onClick={() => setStatusFilter(value)}
          >
            {label}
            {value === "running"
              ? ` ${counts.running}`
              : value === "persistent"
                ? ` ${runtimeTasks.length}`
                : ""}
          </button>
        ))}
      </div>
      {statusFilter === "persistent" ||
      (statusFilter === "" &&
        !visibleRuns.some((run) => !["completed", "failed", "aborted"].includes(run.status))) ? (
        <PersistentTaskList
          tasks={runtimeTasks}
          onTasksChange={setRuntimeTasks}
          {...(runtimeTaskSource ? { source: runtimeTaskSource } : {})}
          runs={runs}
          {...(onOpenConversation ? { onOpenConversation } : {})}
        />
      ) : null}
      {runtimeError || actionError ? (
        <div className="wa-supervisor-error" role="alert">
          {runtimeError ? <p>{runtimeError}</p> : null}
          {actionError ? <p>{actionError}</p> : null}
        </div>
      ) : null}
      {statusFilter === "persistent" ? null : allVisibleRuns.length === 0 ? (
        <div className="wa-run-placeholder">
          <PanelLeft aria-hidden="true" />
          <p>还没有浏览器任务</p>
          <p>在任意网页的对话中让 Agent 动手（填表、抓取、监控），进度和结果会出现在这里。</p>
          <button
            type="button"
            className="wa-run-primary"
            onClick={() => runCommand(onNewTask, "无法在当前网页打开 Agent")}
          >
            在当前网页开始
          </button>
        </div>
      ) : visibleRuns.length === 0 ? (
        <div className="wa-run-placeholder">
          <PanelLeft aria-hidden="true" />
          <p>
            {statusFilter
              ? `没有『${statusFilterLabel(statusFilter)}』的任务`
              : siteFilter
                ? "当前站点暂无任务"
                : "没有符合条件的任务"}
          </p>
          <button
            type="button"
            className="wa-run-secondary"
            onClick={() => {
              setStatusFilter("");
              setSiteFilter("");
            }}
          >
            查看全部
          </button>
        </div>
      ) : (
        <div className={`wa-task-layout ${detailOpen && selected ? "is-detail-view" : ""}`}>
          <nav aria-label="运行列表">
            {([false, true] as const).map((ended) => {
              const group = visibleRuns.filter(
                (run) => ["completed", "failed", "aborted"].includes(run.status) === ended,
              );
              return group.length ? (
                <section key={String(ended)}>
                  <h2 className="wa-r11-group">{ended ? "已结束" : "进行中"}</h2>
                  <RunList
                    {...(!ended && !statusFilter
                      ? {
                          afterFirst: (
                            <PersistentTaskList
                              tasks={runtimeTasks}
                              onTasksChange={setRuntimeTasks}
                              embedded
                              {...(runtimeTaskSource ? { source: runtimeTaskSource } : {})}
                              runs={runs}
                              {...(onOpenConversation ? { onOpenConversation } : {})}
                            />
                          ),
                        }
                      : {})}
                    runs={group}
                    titles={displayTitles}
                    {...(selected ? { selectedId: selected.id } : {})}
                    onSelect={(run) => {
                      setSelectedId(run.id);
                      setDetailOpen(true);
                    }}
                  />
                </section>
              ) : null;
            })}
          </nav>
          <section className="wa-run-detail">
            {selected ? (
              <>
                <button
                  type="button"
                  className="wa-run-back-button"
                  onClick={() => setDetailOpen(false)}
                >
                  ‹ 全部任务
                </button>
                <header>
                  <h2 aria-label={displayTitles.get(selected.id) ?? "未命名任务"}>
                    {runStatusLabel(selected.status)} ·{" "}
                    <span>{displayTitles.get(selected.id) ?? "未命名任务"}</span>
                  </h2>
                </header>
                <div className="wa-r11-detail-card">
                  {" "}
                  <dl>
                    <div className="wa-run-fact">
                      <dt>目标</dt>
                      <dd title={selected.target?.url ?? ""}>
                        {selected.target?.url ??
                          (["completed", "failed", "aborted", "uncertain"].includes(selected.status)
                            ? "未绑定网页"
                            : "等待用户选择网页")}
                      </dd>
                    </div>
                    <div className="wa-run-fact">
                      <dt>模式</dt>
                      <dd>
                        {selected.mode === "autonomous"
                          ? "自动执行"
                          : selected.mode === "read_only"
                            ? "只读"
                            : "按需确认"}
                        {` · 已运行 ${runElapsedLabel(selected, messages)}`}
                      </dd>
                    </div>
                  </dl>{" "}
                  <div className="wa-run-actions">
                    {onOpenConversation ? (
                      <button
                        type="button"
                        className="wa-run-primary"
                        aria-label="在对话中打开"
                        onClick={() =>
                          runCommand(() => onOpenConversation(selected), "无法打开会话")
                        }
                      >
                        <ExternalLink aria-hidden="true" size={14} /> 打开会话
                      </button>
                    ) : null}

                    {RUNNING_STATUSES.includes(selected.status) ? (
                      <button
                        type="button"
                        className="wa-run-secondary is-danger"
                        aria-label="停止"
                        onClick={() =>
                          runCommand(
                            () =>
                              onStop ? onStop(selected) : conversationSource?.stop?.(selected.id),
                            "无法停止任务",
                          )
                        }
                      >
                        停止任务
                      </button>
                    ) : null}
                  </div>
                </div>
                {pendingApproval ? (
                  <ApprovalPrompt
                    call={pendingApproval}
                    allowConversation={conversationApprovalView !== undefined}
                    messages={messages}
                    error={approvalError}
                    onResolve={resolveApproval}
                  />
                ) : null}
                <details className="wa-r11-task-more">
                  <summary aria-label="更多任务操作与筛选" data-tip="更多任务操作与筛选">
                    <MoreHorizontal aria-hidden="true" size={16} />
                  </summary>
                  <button
                    type="button"
                    className="wa-run-secondary"
                    aria-label="聚焦目标网页"
                    onClick={() => runCommand(() => onFocusTarget?.(selected), "无法聚焦目标网页")}
                  >
                    <ExternalLink aria-hidden="true" size={14} />
                    <span>聚焦网页</span>
                  </button>
                  <header className="wa-surface-bar">
                    <span>浏览器任务</span>
                    <button
                      type="button"
                      className="wa-run-icon-button"
                      aria-label="新建浏览器任务"
                      data-tip="新建任务"
                      onClick={() => runCommand(onNewTask, "无法在当前网页打开 Agent")}
                    >
                      <Plus aria-hidden="true" />
                    </button>
                  </header>{" "}
                  <details className="wa-run-extra-filters">
                    <summary>更多筛选</summary>
                    <button
                      type="button"
                      className={`${counts.uncertain > 0 ? "is-highlight" : ""} ${statusFilter === "uncertain" ? "is-active" : ""}`}
                      aria-pressed={statusFilter === "uncertain"}
                      onClick={() => setStatusFilter("uncertain")}
                    >
                      需确认 {counts.uncertain}
                    </button>
                    <button
                      type="button"
                      aria-pressed={statusFilter === "paused"}
                      onClick={() => setStatusFilter("paused")}
                    >
                      已暂停 {counts.paused}
                    </button>
                  </details>
                  {sites.length > 1 ? (
                    <label className="wa-run-site-filter" htmlFor="wa-run-site-filter">
                      <span>站点</span>
                      <Select
                        id="wa-run-site-filter"
                        aria-label="按站点筛选任务"
                        value={siteFilter}
                        onChange={(value) => setSiteFilter(value)}
                      >
                        <option value="">全部站点（{allVisibleRuns.length}）</option>
                        {sites.map((site) => (
                          <option key={site} value={site}>
                            {site}（{allVisibleRuns.filter((run) => runHost(run) === site).length}）
                          </option>
                        ))}
                      </Select>
                    </label>
                  ) : null}
                  <details className="wa-run-result-summary">
                    <summary>结果摘要</summary>
                    {lastAssistantMessage ? (
                      <>
                        <div
                          ref={summaryText}
                          className={`wa-run-summary-text ${summaryExpanded ? "is-expanded" : ""}`}
                        >
                          {lastAssistantMessage.content}
                        </div>
                        {summaryLong ? (
                          <button
                            type="button"
                            className="wa-run-text-toggle"
                            onClick={() => setSummaryExpanded((c) => !c)}
                          >
                            {summaryExpanded ? "收起" : "展开全文"}
                          </button>
                        ) : null}
                      </>
                    ) : (
                      <div className="wa-run-empty-summary">
                        <p>这个任务还没有输出。</p>
                      </div>
                    )}
                  </details>
                </details>
              </>
            ) : (
              <div className="wa-run-placeholder">
                <PanelLeft aria-hidden="true" />
                <p>暂无运行记录。</p>
              </div>
            )}
          </section>
        </div>
      )}
    </main>
  );
}

export interface SidePanelAppProps {
  intentSource?: SidePanelIntentSource;
  browserActions?: SidePanelBrowserActions;
  chatProps?: SidePanelChatProps;
  extensionSource?: ExtensionSource;
  settingsSource?: SettingsSource;
}

export function SidePanelApp(props: SidePanelAppProps) {
  const searchParams =
    typeof window !== "undefined" ? new URLSearchParams(window.location.search) : undefined;
  if (searchParams?.get("mode") === "tab") {
    const requestedRunId = searchParams.get("runId") as AgentRun["id"] | null;
    return (
      <ChromeI18nProvider syncDocumentLang>
        <WideTabReadOnlyView
          initialRunId={requestedRunId ?? undefined}
          agentSource={props.chatProps?.agentSource}
        />
      </ChromeI18nProvider>
    );
  }
  return <SidePanelAppInner {...props} />;
}

function SidePanelAppInner({
  intentSource,
  browserActions = chromeSidePanelBrowserActions,
  chatProps,
  extensionSource = typeof chrome === "undefined" ? undefined : chromeExtensionSource,
  settingsSource = chromeSettingsSource,
}: SidePanelAppProps) {
  const [intent, setIntent] = useState<SidePanelIntent>();
  const [requestedView, setRequestedView] = useState<ExtensionView>();
  const [chatRequest, setChatRequest] = useState<SidePanelChatRequest>();
  const [readinessRevision, setReadinessRevision] = useState(0);
  const [extensionEnabled, setExtensionEnabled] = useState(true);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const pushToast = useCallback((toast: Omit<Toast, "id"> & { id?: string }) => {
    setToasts((current) =>
      toast.id && current.some((item) => item.id === toast.id)
        ? current
        : upsertToast(current, toast),
    );
  }, []);
  useEffect(() => subscribeSidePanelNotifications(pushToast), [pushToast]);
  const extensionChangeInProgress = useRef(false);
  const nextChatRequest = useRef(0);

  useEffect(() => {
    if (!extensionSource) return;
    if (readinessRevision < 0) return;
    let active = true;
    const refresh = () => {
      extensionSource
        .readiness()
        .then((r) => {
          if (active && typeof r.extensionEnabled === "boolean") {
            setExtensionEnabled(r.extensionEnabled);
          }
        })
        .catch(() => {});
    };
    refresh();
    if (typeof chrome !== "undefined" && chrome.storage?.onChanged) {
      const listener = (changes: Record<string, unknown>, area: string) => {
        if (area === "local" && (SETTINGS_STORAGE_KEY in changes || "settings.v1" in changes)) {
          refresh();
        }
      };
      chrome.storage.onChanged.addListener(listener);
      return () => {
        active = false;
        chrome.storage.onChanged.removeListener(listener);
      };
    }
    return () => {
      active = false;
    };
  }, [extensionSource, readinessRevision]);

  useEffect(() => {
    const source =
      intentSource ?? (typeof chrome === "undefined" ? undefined : chromeSidePanelIntentSource);
    if (!source) return;
    let active = true;
    const applyIntent = (nextIntent: SidePanelIntent) => {
      if (!active) return;
      if (nextIntent.view === "chat") {
        setIntent(undefined);
        if (nextIntent.action === "compose_context") {
          setChatRequest({
            kind: "compose_context",
            requestId: ++nextChatRequest.current,
            intent: nextIntent,
          });
        } else {
          setChatRequest({
            kind: "focus_run",
            requestId: ++nextChatRequest.current,
            runId: nextIntent.runId,
          });
        }
        setRequestedView("chat");
        return;
      }
      setRequestedView(undefined);
      setIntent(nextIntent);
    };
    const unsubscribe = source.subscribe(applyIntent);
    void source.consume().then((pendingIntent) => {
      if (pendingIntent) applyIntent(pendingIntent);
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, [intentSource]);

  const pushExtensionToast = (toast: Omit<Toast, "id">) => {
    pushToast({ ...toast, key: "extension-state" });
  };

  const setExtensionEnabledFromHeader = async (enabled: boolean) => {
    if (extensionChangeInProgress.current) return false;
    extensionChangeInProgress.current = true;
    try {
      const settings = await settingsSource.load();
      await settingsSource.saveAgent({ ...settings.agent, extensionEnabled: enabled });
      setExtensionEnabled(enabled);
      pushExtensionToast(
        enabled
          ? {
              kind: "success",
              title: `${PRODUCT_NAME} 已开启`,
            }
          : { kind: "info", title: "已暂停" },
      );
      return true;
    } catch {
      pushExtensionToast({
        kind: "error",
        title: enabled ? "无法开启，请重试" : "无法暂停，请重试",
      });
      return false;
    } finally {
      extensionChangeInProgress.current = false;
    }
  };

  return (
    <ChromeI18nProvider syncDocumentLang>
      <SidePanelToastContext.Provider value={pushToast}>
        <SidePanelToastDismissContext.Provider
          value={(idOrKey) => setToasts((current) => dismissToast(current, idOrKey))}
        >
          <ExtensionShell
            defaultView="chat"
            notificationSlot={
              <ToastViewport
                toasts={toasts}
                onDismiss={(id) => setToasts((current) => dismissToast(current, id))}
                onClear={() => setToasts([])}
                placement="sidepanel"
              />
            }
            {...((requestedView ?? intent?.view) === undefined
              ? {}
              : { requestedView: (requestedView ?? intent?.view) as ExtensionView })}
            onViewChange={(view) => {
              setRequestedView(undefined);
              if (view === "chat") setReadinessRevision((current) => current + 1);
            }}
            extensionPaused={!extensionEnabled}
            onResumeExtension={() => void setExtensionEnabledFromHeader(true)}
            renderSettings={(close) => (
              <OptionsApp
                surface="sidepanel"
                settingsSource={settingsSource}
                onClose={close}
                onAskAgentConfig={(instruction) => {
                  close();
                  setChatRequest({
                    kind: "send_prompt",
                    requestId: ++nextChatRequest.current,
                    prompt: `请使用 agent_config 工具帮我处理以下 DuoFlow 配置需求（完成后简洁列出变更内容，并提示我可随时撤销）：\n${instruction}`,
                  });
                  setRequestedView("chat");
                }}
              />
            )}
            chat={
              typeof chrome === "undefined" && !chatProps ? undefined : (
                <div className="wa-sidepanel-chat-container">
                  <SidePanelChat
                    {...chatProps}
                    {...(chatRequest ? { request: chatRequest } : {})}
                    readinessRevision={readinessRevision}
                    onActivateChat={() => setRequestedView("chat")}
                    onOpenSettings={() => setRequestedView("settings")}
                    onOpenTasks={() => setRequestedView("runs")}
                    onOpenClips={() => setRequestedView("clips")}
                    onOpenPageSource={() => setRequestedView("source")}
                    extensionPaused={!extensionEnabled}
                    onResumeExtension={() => void setExtensionEnabledFromHeader(true)}
                  />
                </div>
              )
            }
            runs={
              <RunsView
                {...(intent && intent.view !== "chat" && intent.runId !== undefined
                  ? { requestedRunId: intent.runId }
                  : {})}
                onNewTask={() => {
                  setChatRequest({ kind: "new", requestId: ++nextChatRequest.current });
                  setRequestedView("chat");
                }}
                onOpenConversation={(run) => {
                  setChatRequest({ kind: "open", requestId: ++nextChatRequest.current, run });
                  setRequestedView("chat");
                }}
                onFocusTarget={(run) => browserActions.focusRunTarget(run)}
                onStop={(run) => createChromeAgentSource().stop(run.id)}
              />
            }
            clips={
              <SidePanelClipsView
                tabSource={chatProps?.tabSource}
                onAskInChat={(entry) => {
                  setChatRequest({
                    kind: "compose_context",
                    requestId: ++nextChatRequest.current,
                    intent: {
                      view: "chat",
                      action: "compose_context",
                      intentId: `clip-${entry.id}-${Date.now()}`,
                      createdAt: Date.now(),
                      sourceUrl: entry.pageKey,
                      context: { kind: "selection", text: entry.text },
                    },
                  });
                  setRequestedView("chat");
                }}
              />
            }
            source={
              <PageSourceView
                onOpenSettings={() => {
                  const operation = extensionSource?.openSettings({
                    focus: "page-source",
                    siteScope: true,
                  });
                  const reportError = () =>
                    pushToast({ kind: "error", title: "无法打开页面源码设置，请重试" });
                  if (operation) void operation.catch(reportError);
                  else reportError();
                }}
              />
            }
          />
        </SidePanelToastDismissContext.Provider>
      </SidePanelToastContext.Provider>
    </ChromeI18nProvider>
  );
}
